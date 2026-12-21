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
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const deployment = value => /^dpl_[A-Za-z0-9]+$/.test(value);
const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], {
  stdio:['ignore','pipe','pipe'], maxBuffer:32 * 1024 * 1024, env:{PATH:process.env.PATH},
});
function check(condition) {
  if (!condition) throw Error('unverified');
}
function summary(line) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n\n');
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

function vercel({sha:commit, tree}) {
  const {VERCEL_PROJECT_ID:project, VERCEL_ORG_ID:team, VERCEL_TOKEN:token,
    RELEASE_CLI_SHA256:digest} = process.env;
  const cli = '/opt/vercel/bin/vercel';
  check(/^prj_[A-Za-z0-9]+$/.test(project) && /^team_[A-Za-z0-9]+$/.test(team) && token);
  check(createHash('sha256').update(readFileSync(cli)).digest('hex') === digest);
  const hostname = new URL(domain).hostname;
  async function get(path) {
    const res = await fetch('https://api.vercel.com/' + path + '?teamId=' + team, {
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
    return {id:data.id, url:'https://' + data.url, sha:data.meta?.releaseSha, tree:data.meta?.releaseTree};
  }
  function invoke(args, source = false) {
    const cwd = mkdtempSync(join(tmpdir(), 'pingspace-'));
    try {
      if (source) exportSource(commit, cwd);
      return execFileSync(cli, args, {cwd, encoding:'utf8', timeout:900000, stdio:['ignore','pipe','pipe'],
        env:{PATH:process.env.PATH, CI:'true', VERCEL_TELEMETRY_DISABLED:'1',
          VERCEL_ORG_ID:team, VERCEL_PROJECT_ID:project, VERCEL_TOKEN:token}}).trim();
    } finally {
      rmSync(cwd, {force:true, recursive:true});
    }
  }
  return {
    project, team,
    async active() {
      const alias = await get('v4/aliases/' + hostname);
      check(alias.alias === hostname && alias.projectId === project && deployment(alias.deploymentId));
      return inspect(alias.deploymentId);
    },
    async build() {
      const url = invoke(['deploy','--yes','--prod','--skip-domain','--env','RELEASE_SHA=' + commit,
        '--meta','releaseSha=' + commit,'--meta','releaseTree=' + tree], true);
      check(/^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(url));
      const ready = await inspect(new URL(url).hostname);
      check(ready.sha === commit && ready.tree === tree);
      return ready;
    },
    promote(id) {
      check(deployment(id));
      invoke(['promote', id]);
    },
    rollback(id) {
      check(deployment(id));
      invoke(['rollback', id, '--yes']);
    },
  };
}

async function main([command, option, commit, ...args]) {
  check(option === '--commit' && sha(commit) && !args.length);
  if (command === 'plan') return console.log(JSON.stringify(plan(commit)));
  check(process.env.PRODUCTION_URL === domain);
  if (command === 'verify') return check((await verify(domain, commit)).ok);
  check(command === 'publish' && process.env.RELEASE_SHA === commit);
  const release = plan(commit);
  check(release.tree === process.env.RELEASE_TREE);
  vercel(release);
  throw Error('missing-release-lock');
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch(() => {
    summary('Release failed. Check admission, configuration and release safeguards.');
    process.exitCode = 1;
  });
}
