import test from 'node:test';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

const {yaml} = createRequire(import.meta.url)('../node_modules/playwright-core/lib/utilsBundle.js');
const {jobs} = yaml.parse(readFileSync('.github/workflows/deploy.yml', 'utf8'));
const sha = 'a'.repeat(40);
const oldSha = 'b'.repeat(40);
const domain = 'https://pingspace-tau.vercel.app';

test('Production verifies only the admitted SHA and fails after two minutes of mismatches', async () => {
  assert.equal(jobs.production?.env.RELEASE_SHA, '${{ needs.gate.outputs.sha }}');
  const {verify} = await import('../scripts/ci/release.mjs');
  let ms = 0;
  const times = [];
  const reports = [];
  const result = await verify(domain, sha, {
    now:() => ms, sleep:async delay => { ms += delay; }, report:row => reports.push(row),
    fetchImpl:async () => {
      times.push(ms);
      if (times.length % 3 === 1) return Response.json({ok:true, sha:oldSha});
      if (times.length % 3 === 2) return Response.json({ok:true, sha}, {status:503});
      return new Response('bad json');
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(times, [0,10000,20000,30000,40000,50000,60000,70000,80000,90000,100000,110000]);
  assert.equal(ms, 120000);
  assert.equal(reports[0].observed, oldSha);
  assert.equal(reports[1].http, 503);
  assert.equal(reports[2].observed, null);
});

const release = {sha, tree:'c'.repeat(40), base:'d'.repeat(40), head:'e'.repeat(40)};
const previous = {id:'dpl_previous', sha:oldSha, tree:release.base, url:'https://previous.vercel.app'};
const ready = {id:'dpl_ready', sha, tree:release.tree, url:'https://ready.vercel.app'};
const context = {project:'prj_example', team:'team_example', domain, configuration:'config1', databases:'db1'};
const approval = {...context, base:release.base, head:release.head, tree:release.tree, previous:previous.id,
  approvedByOwner:true, acceptsNoRollback:true, consumed:false};

async function fixture(first = false, cause = '') {
  const {openJournal} = await import('../scripts/ci/release-safety.mjs');
  const calls = [];
  let active = first ? {...previous, sha:null, tree:null} : previous;
  let revision = 1;
  let journal = {version:1, ...context, previous:active, confirmed:!first, first:first ? {...approval} : null,
    pending:null, last:first ? null : {...context, sha:oldSha, stage:'confirmed', target:active}};
  const hash = () => revision.toString(16).padStart(40, '0');
  const open = () => openJournal({}, () => ({
    async read(name = 'release.json') {
      if (name === 'release.json') return {revision:hash(), data:structuredClone(journal)};
      assert.equal(name, 'defects/' + sha + '.json');
      if (cause !== 'defect') return null;
      return {revision:hash(), data:{...context, sha, id:ready.id, previous:previous.id, run:'42', attempt:'1',
        http:503, verifiedReleaseDefect:true}};
    },
    async write(expected, next, stage) {
      assert.equal(expected, hash());
      journal = JSON.parse(JSON.stringify(next));
      assert.equal(stage, journal.pending?.stage ?? journal.last.stage);
      calls.push(stage);
      revision++;
      return hash();
    },
  }));
  const state = await open();
  const ops = {
    startedMs:Date.now(),
    provider:{
      project:context.project, team:context.team, active:async () => active,
      async build() { calls.push('build'); return ready; },
      async promote() { calls.push('promote'); active = ready; },
      async rollback() { calls.push('rollback'); active = previous; },
    },
    current:async () => true,
    probe:async (url, expected) => {
      calls.push(url + '/' + expected);
      return {ok:true, expected, observed:expected, http:200, parsed:true};
    },
    log:() => {},
    run:'42', attempt:'1',
  };
  return {state, ops, calls, open, read:() => journal};
}

test('Production reserves time for verification and recovery before consent and promotion', async () => {
  const {publish} = await import('../scripts/ci/release.mjs');
  assert.equal(jobs.production['timeout-minutes'], 240);
  assert.equal(jobs.production.env.RELEASE_STARTED_MS, '${{ needs.gate.outputs.started }}');
  for (const first of [true, false]) {
    const {state, ops, calls} = await fixture(first);
    // Time runs short during the last guard, after the candidate is ready.
    ops.now = () => ops.startedMs + (calls.includes(first ? 'ready' : 'promoting') ? 77 : 0) * 60000;
    await assert.rejects(publish(release, ops, state), /insufficient-time/);
    assert.ok(calls.includes(first ? 'ready' : 'promoting'));
    assert.ok(!calls.includes('consume') && !calls.includes('promote') && !calls.includes('rollback'));
  }
  await verifyFirstRelease(publish);
  await verifyRollback(publish);
});

test('Local verify reports safe attempts and failure without exposing responses or exceptions', () => {
  const stub = `
    import timers from 'node:timers/promises';
    import {syncBuiltinESMExports} from 'node:module';
    let ms = 0;
    globalThis.performance = {now:() => ms};
    timers.setTimeout = async wait => { ms += wait; };
    syncBuiltinESMExports();
    globalThis.fetch = async () => {
      if (ms > 0) throw Error('private-error');
      return Response.json({ok:false, sha:'${oldSha}', token:'private-body'}, {status:503});
    };
  `;
  const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(stub),
    'scripts/ci/release.mjs', 'verify', '--commit', sha], {
    env:{PRODUCTION_URL:domain, VERCEL_TOKEN:'private-token'}, encoding:'utf8', timeout:10000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout.trim().split(/\r?\n/).length, 12);
  assert.ok(result.stdout.includes('domain 1 HTTP 503 ok false expected ' + sha + ' observed ' + oldSha));
  assert.ok(result.stdout.includes('domain 12 HTTP - ok - expected ' + sha + ' observed -'));
  assert.equal(result.stderr.trim(), 'Verification failed. Domain health did not confirm the expected revision.');
  assert.doesNotMatch(result.stdout + result.stderr, /private-|token/);
});

test('A changed main or alias and interrupted retries cannot publish stale or duplicate revisions', async () => {
  assert.equal(jobs.production.concurrency?.['cancel-in-progress'], false);
  assert.equal(jobs.production.concurrency.queue, 'max');
  assert.equal(jobs.production.steps.find(step => step.id === 'publish').env.RELEASE_JOURNAL_TOKEN,
    '${{ secrets.RELEASE_JOURNAL_TOKEN }}');
  const {publish} = await import('../scripts/ci/release.mjs');
  await verifyRollback(publish);
  await verifyFirstRelease(publish);
  for (const change of ['main','alias','interrupt']) {
    const {state, ops, calls, open} = await fixture();
    ops.provider.build = async () => {
      calls.push('build');
      if (change === 'main') ops.current = async () => false;
      if (change === 'alias') ops.provider.active = async () => ready;
      if (change === 'interrupt') throw Error('interrupted');
      return ready;
    };
    await assert.rejects(publish(release, ops, state));
    if (change === 'interrupt') await assert.rejects(async () => publish(release, ops, await open()));
    assert.equal(calls.filter(s => s === 'build').length, 1);
    assert.ok(!calls.includes('promote') && !calls.includes('rollback'));
  }
  const {state, ops, calls, open} = await fixture();
  await publish(release, ops, state);
  await publish(release, ops, await open());
  assert.equal(calls.filter(s => s === 'build').length, 1);
  assert.equal(calls.filter(s => s === 'promote').length, 1);
  assert.equal(calls.filter(s => s === domain + '/' + sha).length, 2);
});

// Only a reproduced release defect with a healthy predecessor permits a verified rollback.
async function verifyRollback(publish) {
  for (const cause of ['defect','database','unknown']) {
    const {state, ops, calls} = await fixture(false, cause);
    ops.probe = async (url, expected) => {
      calls.push(url + '/' + expected);
      if (expected === oldSha && (cause !== 'database' || !calls.includes('promote'))) return {ok:true};
      return {ok:false, http:503, parsed:false, expected, observed:expected};
    };
    await assert.rejects(publish(release, ops, state));
    assert.equal(calls.includes('rollback'), cause === 'defect');
    assert.equal(calls.includes(domain + '/' + oldSha), cause === 'defect');
    assert.ok(calls.includes('failed'));
    if (cause === 'defect') assert.ok(calls.indexOf('failed') < calls.indexOf('rollback'));
  }
}

// First promotion consumes the exact approval and never restores a SHA-less version.
async function verifyFirstRelease(publish) {
  for (const mode of ['missing','used','different','failed','success']) {
    const {state, ops, calls, read} = await fixture(true);
    if (mode === 'missing') state.first = null;
    if (mode === 'used') state.first.consumed = true;
    if (mode === 'different') state.first.head = oldSha;
    if (mode === 'failed') ops.probe = async () => ({ok:false});
    if (mode === 'success') await publish(release, ops, state);
    else await assert.rejects(publish(release, ops, state));
    const valid = mode === 'failed' || mode === 'success';
    assert.equal(calls.includes('promote'), valid);
    if (valid) assert.ok(calls.indexOf('consume') >= 0 && calls.indexOf('consume') < calls.indexOf('promote'));
    assert.equal(calls.includes('confirmed'), mode === 'success');
    if (valid) {
      const row = read().pending ?? read().last;
      assert.deepEqual(row.consumed, {sha, id:ready.id});
      assert.equal(read().first, null);
    }
    assert.ok(!calls.includes('rollback'));
  }
}

for (const action of ['promote','rollback']) {
  test('An unconfirmed ' + action + ' still probes the domain and blocks retries', async () => {
    const {publish} = await import('../scripts/ci/release.mjs');
    for (const loss of ['cli','github','alias','journal']) {
      const {state, ops, calls, open, read} = await fixture(false, 'defect');
      const change = ops.provider[action];
      const fail = () => { throw Error('unconfirmed'); };
      ops.provider[action] = async id => {
        await change(id);
        if (loss === 'cli') fail();
        if (loss === 'github') ops.current = fail;
        if (loss === 'alias') ops.provider.active = fail;
        if (loss === 'journal') state.save = fail;
      };
      if (action === 'rollback') {
        const healthy = ops.probe;
        ops.probe = async (url, expected) => {
          if (expected === oldSha) return healthy(url, expected);
          calls.push(url + '/' + expected);
          return {ok:false, http:503, parsed:false, expected, observed:expected};
        };
      }
      await assert.rejects(publish(release, ops, state), /unconfirmed/);
      const expected = action === 'promote' ? sha : oldSha;
      assert.equal(calls[calls.indexOf(action) + 1], domain + '/' + expected, loss);
      assert.equal(read().pending.stage, action === 'promote' ? 'promoting' : 'rolling-back');
      await assert.rejects(async () => publish(release, ops, await open()));
      assert.equal(calls.filter(s => s === 'promote').length, 1);
      assert.equal(calls.filter(s => s === 'rollback').length, action === 'rollback' ? 1 : 0);
    }
  });
}

test('Vercel commands exclude journal credentials and discard sensitive diagnostics', async () => {
  const {vercel} = await import('../scripts/ci/release.mjs');
  const {createHash} = await import('node:crypto');
  const env = {
    PATH:'offline', VERCEL_PROJECT_ID:context.project, VERCEL_ORG_ID:context.team, VERCEL_TOKEN:'provider',
    RELEASE_CLI_SHA256:createHash('sha256').update('cli').digest('hex'),
    RELEASE_JOURNAL_TOKEN:'fixture-private-key', RELEASE_JOURNAL_READ_TOKEN:'fixture-read-token',
    RELEASE_JOURNAL_KNOWN_HOSTS:'fixture-host', RELEASE_JOURNAL_OWNER_KEY:'fixture-owner',
  };
  const secrets = Object.keys(env).filter(key => key.startsWith('RELEASE_JOURNAL_')).map(key => env[key]);
  const calls = [];
  const provider = vercel(release, context, {
    env, readCli:() => 'cli', exportFiles:() => {},
    execute(cli, args, options) {
      calls.push({cli, args, options});
      throw Error(secrets.join(' '));
    },
  });
  await assert.rejects(provider.build(), {message:'vercel-command-failed'});
  assert.throws(() => provider.promote(ready.id), {message:'vercel-command-failed'});
  assert.throws(() => provider.rollback(previous.id), {message:'vercel-command-failed'});
  assert.deepEqual(calls.map(call => call.args[0]), ['deploy','promote','rollback']);
  for (const {options} of calls) {
    assert.deepEqual(options.stdio, ['ignore','pipe','pipe']);
    assert.deepEqual(options.env, {PATH:env.PATH, CI:'true', VERCEL_TELEMETRY_DISABLED:'1',
      VERCEL_ORG_ID:context.team, VERCEL_PROJECT_ID:context.project, VERCEL_TOKEN:env.VERCEL_TOKEN});
  }
  for (const secret of secrets) assert.equal(JSON.stringify(calls).includes(secret), false);
});

test('Protected health sends the bypass only to the inspected deployment without redirects or secret diagnostics', async () => {
  const {vercel} = await import('../scripts/ci/release.mjs');
  const {createHash} = await import('node:crypto');
  const bypass = 'fixture-bypass';
  const calls = [], reports = [];
  const provider = vercel(release, context, {
    bypass, readCli:() => 'cli',
    env:{VERCEL_PROJECT_ID:context.project, VERCEL_ORG_ID:context.team, VERCEL_TOKEN:'provider',
      RELEASE_CLI_SHA256:createHash('sha256').update('cli').digest('hex')},
    async fetchImpl(url, init) {
      calls.push([url, init.headers['x-vercel-protection-bypass'], init.redirect, init.method ?? 'GET']);
      if (url.includes('/v4/aliases/')) return Response.json({
        alias:new URL(domain).hostname, projectId:context.project, deploymentId:previous.id,
      });
      if (url.includes('/v13/deployments/')) return Response.json({
        id:previous.id, projectId:context.project, team:{id:context.team}, url:new URL(previous.url).hostname,
        target:'production', readyState:'READY', meta:{releaseSha:oldSha,
          releaseConfiguration:context.configuration, releaseDatabases:context.databases},
      });
      if (url.startsWith(domain)) return Response.json({ok:true, sha});
      return new Response(bypass, {status:302, headers:{Location:'https://other.vercel.app/'}});
    },
  });
  const options = {once:true, report:row => reports.push(row)};
  await provider.active();
  await assert.rejects(provider.probe('https://other.vercel.app', oldSha, options), /unverified/);
  assert.equal((await provider.probe(domain, sha, options)).ok, true);
  assert.equal((await provider.probe(previous.url, oldSha, options)).ok, false);
  assert.deepEqual(calls.map(call => call[1]), [undefined, undefined, undefined, bypass]);
  assert.deepEqual(calls.at(-1), [previous.url + '/api/health', bypass, 'error', 'GET']);
  assert.equal(JSON.stringify(reports).includes(bypass), false);
});
