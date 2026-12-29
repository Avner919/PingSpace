import {openJournal} from './release-safety.mjs';
import {admit} from './release-gate.mjs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';

const domain = 'https://pingspace-tau.vercel.app';
const health = '/api/health';
const intervalMs = 10_000;
const deadlineMs = 120_000;
const minute = 60_000;
const cliMs = 15 * minute;
const jobMs = 240 * minute;
// Four guards (paginated proof, ref, alias and journal), four journal
// transitions with readback, defect evidence, two probes and final reporting.
const guardMs = 23 * minute;
const transitionMs = 8 * minute;
const recoveryMs = 2 * cliMs + 2 * deadlineMs + 4 * (guardMs + transitionMs) + 6 * minute;
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const deployment = value => /^dpl_[A-Za-z0-9]+$/.test(value);
const git = (...args) => execFileSync('git', [
  '--no-replace-objects', '-c', 'safe.directory=', '-c', 'safe.directory=' + process.cwd(), ...args,
], {
  stdio:['ignore','pipe','pipe'], maxBuffer:32 * 1024 * 1024, env:{PATH:process.env.PATH},
});
function check(condition) {
  if (!condition) throw Error('unverified');
}
function summary(line, fallback = console.log) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n\n');
  else fallback(line);
}

function plan(commit) {
  check(sha(commit));
  const read = file => git('show', commit + ':' + file);
  const pkg = JSON.parse(read('package.json'));
  const config = JSON.parse(read('vercel.json'));
  const ignore = read('.vercelignore').toString().split(/\r?\n/).filter(s => s && !s.startsWith('#'));
  check(ignore.join(' ') === '.git node_modules .env* .artifacts .pingspace-backups .data .test-data tests playwright.config.mjs scripts supabase **/*.test.mjs *.md');
  check(config.framework === 'vite' && config.buildCommand === 'npm run build' && pkg.scripts.build === 'vite build'
    && config.outputDirectory === 'dist' && config.functions['api/index.mjs'].maxDuration === 30
    && config.rewrites.length === 1 && config.rewrites[0].source === '/api/:path*'
    && config.rewrites[0].destination === '/api/index' && read('api/index.mjs').length);
  const [tree, base, head, ...rest] = git('cat-file', 'commit', commit).toString().split('\n\n',1)[0]
    .split('\n').filter(line => /^(tree|parent) /.test(line)).map(line => line.split(' ')[1]);
  check([tree, base, head].every(sha) && !rest.length);
  return {sha:commit, tree, base, head, build:config.buildCommand, output:config.outputDirectory, health, intervalMs, deadlineMs};
}

// Export tracked regular blobs only. No local credentials, git metadata, installed modules or previous dist.
function exportSource(commit, dir) {
  const sources = ['api','public','server','src','.vercelignore','index.html','jsconfig.json',
    'package.json','package-lock.json','vercel.json','vite.config.js'];
  const files = git('ls-tree','-rz',commit,'--',...sources).toString().split('\0').filter(Boolean);
  for (const entry of files) {
    const [header, file] = entry.split('\t');
    const [mode, type, blob] = header.split(' ');
    if (file.endsWith('.test.mjs') || file.endsWith('.md')) continue;
    check(type === 'blob' && mode === '100644' && sha(blob) && (file === '.vercelignore'
      || file.split('/').every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part)
        && !['node_modules','tests','scripts','supabase'].includes(part))));
    const target = join(dir, file);
    mkdirSync(dirname(target), {recursive:true});
    writeFileSync(target, git('cat-file', 'blob', blob), {flag:'wx'});
  }
}

function report({stage, attempt, http, parsed, expected, observed}) {
  summary([stage, attempt, 'HTTP', http ?? '-', 'ok', parsed ?? '-', 'expected', expected, 'observed', observed ?? '-'].join(' '));
}

export async function verify(origin, expected, options = {}) {
  const {now = () => performance.now(), sleep = delay, fetchImpl = fetch, report:record = report,
    stage = 'domain', once = false} = options;
  check(sha(expected) && /^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(origin));
  const start = now();
  const end = start + deadlineMs;
  let last;
  for (let attempt = 1; attempt <= deadlineMs / intervalMs; attempt++) {
    const wait = start + (attempt - 1) * intervalMs - now();
    if (wait > 0) await sleep(wait);
    const timeout = Math.min(9000, Math.floor(end - now()) - 1);
    if (timeout <= 0) break;
    let http = null, parsed = null, observed = null, ok = false;
    try {
      const response = await fetchImpl(origin + health, {
        signal:AbortSignal.timeout(timeout), cache:'no-store', credentials:'omit', redirect:'error',
        headers:{'Cache-Control':'no-cache', Accept:'application/json'},
      });
      http = response.status;
      let body = '';
      for await (const chunk of response.body) {
        body += Buffer.from(chunk).toString();
        check(body.length <= 512);
      }
      const data = JSON.parse(body);
      parsed = typeof data?.ok === 'boolean' ? data.ok : null;
      observed = sha(data?.sha) ? data.sha : null;
      ok = http === 200 && !response.redirected && !Array.isArray(data) && parsed === true
        && observed === expected && Object.keys(data).length === 2 && now() < end;
    } catch { /* Never log response bodies, redirect locations or provider errors. */ }
    last = {stage, attempt, http, parsed, observed, expected, ok};
    record(last);
    if (ok || once) return last;
  }
  if (now() < end) await sleep(end - now());
  return last ?? {ok:false};
}

export function vercel({sha:commit, tree}, {configuration, databases}, {
  bypass, fetchImpl = fetch, execute = execFileSync, readCli = readFileSync, exportFiles = exportSource, env = process.env,
} = {}) {
  const {VERCEL_PROJECT_ID:project, VERCEL_ORG_ID:team, VERCEL_TOKEN:token,
    RELEASE_CLI_SHA256:digest} = env;
  const cli = '/opt/vercel/bin/vercel';
  check(/^prj_[A-Za-z0-9]+$/.test(project) && /^team_[A-Za-z0-9]+$/.test(team) && token);
  check(createHash('sha256').update(readCli(cli)).digest('hex') === digest);
  const hostname = new URL(domain).hostname;
  const inspected = new Map();
  async function get(path) {
    const res = await fetchImpl('https://api.vercel.com/' + path + '?teamId=' + team, {
      headers:{Authorization:'Bearer ' + token}, redirect:'error', signal:AbortSignal.timeout(10000),
    });
    check(res.status === 200);
    return res.json();
  }
  async function inspect(id) {
    check(deployment(id) || /^[a-z0-9-]+\.vercel\.app$/.test(id));
    const data = await get('v13/deployments/' + id);
    check(data.projectId === project && data.team?.id === team && deployment(data.id)
      && data.target === 'production' && data.readyState === 'READY'
      && /^[a-z0-9-]+\.vercel\.app$/.test(data.url) && data.url !== hostname
      && (id === data.id || id === data.url));
    if (data.meta?.releaseSha) {
      check(data.meta.releaseConfiguration === configuration && data.meta.releaseDatabases === databases);
    }
    if (sha(data.meta?.releaseSha)) inspected.set('https://' + data.url, data.meta.releaseSha);
    return {id:data.id, url:'https://' + data.url, sha:data.meta?.releaseSha ?? null, tree:data.meta?.releaseTree ?? null};
  }
  function invoke(args, source = false) {
    const cwd = mkdtempSync(join(tmpdir(), 'pingspace-'));
    try {
      if (source) exportFiles(commit, cwd);
      return execute(cli, args, {cwd, encoding:'utf8', timeout:cliMs, killSignal:'SIGKILL', stdio:['ignore','pipe','pipe'],
        env:{PATH:env.PATH, CI:'true', VERCEL_TELEMETRY_DISABLED:'1',
          VERCEL_ORG_ID:team, VERCEL_PROJECT_ID:project, VERCEL_TOKEN:token}}).trim();
    } catch {
      // Child process errors can contain the command, stdout and stderr.
      throw Error('vercel-command-failed');
    } finally {
      rmSync(cwd, {force:true, recursive:true});
    }
  }
  return {
    project, team,
    async probe(origin, expected, options = {}) {
      // Only a READY production URL returned by inspect for this project and SHA.
      const protectedUrl = origin !== domain;
      if (protectedUrl) check(bypass && inspected.get(origin) === expected && options.once === true);
      return verify(origin, expected, {...options, fetchImpl:(url, init) => {
        if (protectedUrl) init.headers['x-vercel-protection-bypass'] = bypass;
        return fetchImpl(url, init);
      }});
    },
    async active() {
      const alias = await get('v4/aliases/' + hostname);
      check(alias.alias === hostname && alias.projectId === project && deployment(alias.deploymentId));
      return inspect(alias.deploymentId);
    },
    async build() {
      const url = invoke(['deploy','--yes','--prod','--skip-domain','--env','RELEASE_SHA=' + commit,
        '--meta','releaseSha=' + commit,'--meta','releaseTree=' + tree,
        '--meta','releaseConfiguration=' + configuration,'--meta','releaseDatabases=' + databases], true);
      check(/^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(url));
      const ready = await inspect(new URL(url).hostname);
      check(ready.sha === commit && ready.tree === tree);
      return ready;
    },
    promote(id) {
      check(deployment(id));
      invoke(['promote', id, '--yes']);
    },
    rollback(id) {
      check(deployment(id));
      invoke(['rollback', id, '--yes']);
    },
  };
}


// Only the production queue may write. The owner pauses manual changes while
// releasing. GitHub and Vercel reads cannot make the cross-system switch atomic.
export async function publish(release, ops, state) {
  const {provider, probe, log, run, attempt, startedMs, now = Date.now} = ops;
  function requireBudget(extra = 0) {
    const elapsed = now() - startedMs;
    if (!Number.isSafeInteger(startedMs) || elapsed < 0 || !(elapsed + extra + recoveryMs <= jobMs)) {
      log('insufficient-time');
      throw Error('insufficient-time');
    }
  }
  const {project, team} = provider;
  const {previous, confirmed, first, configuration, databases} = state;
  const {sha:commit, tree, base, head} = release;
  const context = {project, team, domain, configuration, databases, base, head, tree, previous:previous.id};
  const key = {...context, sha:commit, run, attempt};
  check([commit, tree, base, head].every(sha) && deployment(previous.id)
    && state.domain === domain && state.project === project && state.team === team
    && configuration && databases && /^[1-9]\d*$/.test(run) && /^[1-9]\d*$/.test(attempt));

  async function guard(expected) {
    if (!await ops.current()) {
      log('superseded');
      throw Error('superseded');
    }
    const actual = await provider.active();
    check(actual.id === expected.id && actual.url === expected.url
      && actual.sha === expected.sha && actual.tree === expected.tree);
    check(await state.assertHeld(key, actual) === true);
  }
  async function save(stage, target) {
    check(await state.save(stage, {...key, target}) === true);
    log(stage);
  }
  // A CLI error can mean a lost acknowledgement. Probe before any other
  // external check and leave the reservation pending on uncertainty.
  async function switchAndProbe(change, target, stage) {
    let result;
    try {
      await change();
    } finally {
      result = await probe(domain, target.sha, {stage});
    }
    await guard(target);
    return result;
  }
  async function priorHealthy() {
    return (await probe(previous.url, previous.sha, {stage:'baseline', once:true})).ok === true;
  }
  await guard(previous);
  if (confirmed === true) {
    check(!first && sha(previous.sha) && sha(previous.tree));
    if (previous.sha === commit) {
      check(previous.tree === tree && (await probe(domain, commit)).ok);
      await guard(previous);
      return log('already-active');
    }
    check(await priorHealthy());
  } else {
    check(confirmed === false && !previous.sha && first?.approvedByOwner === true
      && first.acceptsNoRollback === true && first.consumed === false
      && Object.entries(context).every(([k,v]) => first[k] === v));
  }

  // The reservation is unique by project and merge across attempts. After a
  // crash an unresolved reservation forces reconciliation, never another build.
  requireBudget(cliMs);
  check(await state.reserve(key) === true);
  await save('building', previous);
  await guard(previous);
  const ready = await provider.build();
  await guard(previous);
  check(deployment(ready.id) && ready.id !== previous.id && ready.sha === commit && ready.tree === tree);
  await save('ready', ready);
  if (confirmed) {
    check(await priorHealthy());
  } else {
    await guard(previous);
    requireBudget(2 * transitionMs + guardMs);
    check(await state.consume(first, {...key, target:ready}) === true);
  }
  await save('promoting', ready);
  await guard(previous);
  requireBudget();
  const actual = await switchAndProbe(() => provider.promote(ready.id), ready, 'domain');
  await save('verifying', ready);
  if (actual.ok) {
    await guard(ready);
    return save('confirmed', ready);
  }

  // A rollback is recovery only. Leave the release red on every path.
  await save('failed', ready);
  if (confirmed && actual.http && actual.parsed === false && actual.observed === commit) {
    await guard(ready);
    const repeated = await probe(ready.url, commit, {stage:'candidate', once:true});
    const same = !repeated.ok && ['http','parsed','observed'].every(k => actual[k] === repeated[k]);
    if (same && await priorHealthy() && await state.defect(key, ready, repeated) === true) {
      await save('rolling-back', previous);
      await guard(ready);
      const restored = await switchAndProbe(() => provider.rollback(previous.id), previous, 'rollback');
      await save(restored.ok ? 'restored' : 'rollback-failed', previous);
      throw Error('release-failed');
    }
  }
  await save('no-rollback', ready);
  throw Error('release-failed');
}

async function current(release) {
  const {sha:commit, tree} = release;
  const result = await admit(commit);
  check(result.eligible && result.sha === commit && result.tree === tree
    && String(result.run) === process.env.PROOF_RUN && String(result.attempt) === process.env.PROOF_ATTEMPT);
  const res = await fetch('https://api.github.com/repos/Avner919/PingSpace/git/ref/heads/main', {
    headers:{Authorization:'Bearer ' + process.env.GITHUB_TOKEN}, redirect:'error', signal:AbortSignal.timeout(10000),
  });
  check(res.status === 200);
  const ref = await res.json();
  check(ref.ref === 'refs/heads/main' && ref.object.type === 'commit' && sha(ref.object.sha));
  return ref.object.sha === commit;
}

function notify(commit, stage) {
  const {GITHUB_RUN_ID:run, GITHUB_RUN_ATTEMPT:attempt} = process.env;
  check(/^\d+$/.test(run) && /^\d+$/.test(attempt) && sha(commit));
  summary('Release ' + commit + ' · [run ' + run + '/' + attempt +
    '](https://github.com/Avner919/PingSpace/actions/runs/' + run + '/attempts/' + attempt + ') · ' + stage);
}

async function production(release, bypass) {
  const {GITHUB_RUN_ID:run, GITHUB_RUN_ATTEMPT:attempt, RELEASE_JOURNAL_REPO:repo,
    RELEASE_JOURNAL_TOKEN:token, RELEASE_JOURNAL_READ_TOKEN:readToken,
    RELEASE_JOURNAL_KNOWN_HOSTS:knownHosts, RELEASE_JOURNAL_OWNER_KEY:ownerKey} = process.env;
  check(process.env.GITHUB_SHA === release.sha && process.env.RELEASE_TREE === release.tree
    && process.env.GITHUB_REF === 'refs/heads/main' && process.env.GITHUB_EVENT_NAME === 'push');
  const log = stage => {
    notify(release.sha, stage);
    if (['restored','rollback-failed','no-rollback','superseded'].includes(stage)) {
      appendFileSync(process.env.GITHUB_OUTPUT, 'final=true\n');
    }
  };
  // No journal or provider credentials in subsequent Git subprocesses.
  delete process.env.RELEASE_JOURNAL_TOKEN;
  delete process.env.RELEASE_JOURNAL_READ_TOKEN;
  const state = await openJournal({repo, token, readToken, knownHosts, ownerKey});
  const provider = vercel(release, state, {bypass});
  delete process.env.VERCEL_TOKEN;
  const ops = {provider, run, attempt, startedMs:Number(process.env.RELEASE_STARTED_MS),
    current:() => current(release), probe:provider.probe, log};
  await publish(release, ops, state);
}

async function main([command, option, commit, ...args]) {
  check(option === '--commit' && sha(commit) && !args.length);
  if (command === 'plan') return console.log(JSON.stringify(plan(commit)));
  if (command === 'notify') return notify(commit, 'incomplete · reconcile alias and journal before retry');
  check(process.env.PRODUCTION_URL === domain);
  if (command === 'verify') {
    if (!(await verify(domain, commit)).ok) {
      summary('Verification failed. Domain health did not confirm the expected revision.', console.error);
      process.exitCode = 1;
    }
    return;
  }
  check(command === 'publish' && process.env.RELEASE_SHA === commit);
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  delete process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  check(bypass && !/\s/.test(bypass));
  await production(plan(commit), bypass);
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch(() => {
    summary(process.argv[2] === 'verify'
      ? 'Verification failed. Check PRODUCTION_URL and --commit.'
      : 'Release failed. Check the last recorded stage, alias and protected journal before retrying.', console.error);
    process.exitCode = 1;
  });
}
