import test from 'node:test';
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

function fixture(first = false) {
  const calls = [];
  let active = first ? {...previous, sha:null} : previous;
  let reserved = false;
  const state = {
    ...context, previous:active, confirmed:!first, first:first ? {...approval} : null,
    async assertHeld() { return true; },
    async reserve() {
      if (reserved) return false;
      reserved = true;
      return true;
    },
    async save(stage) { calls.push(stage); return true; },
    async consume() { calls.push('consume'); return true; },
    async defect() { return false; },
  };
  const ops = {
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
  return {state, ops, calls};
}

test('A changed main or alias and interrupted retries cannot publish stale or duplicate revisions', async () => {
  assert.equal(jobs.production.concurrency?.['cancel-in-progress'], false);
  assert.equal(jobs.production.concurrency.queue, 'max');
  const {publish} = await import('../scripts/ci/release.mjs');
  await verifyRollback(publish);
  await verifyFirstRelease(publish);
  for (const change of ['main','alias','interrupt']) {
    const {state, ops, calls} = fixture();
    ops.provider.build = async () => {
      calls.push('build');
      if (change === 'main') ops.current = async () => false;
      if (change === 'alias') ops.provider.active = async () => ready;
      if (change === 'interrupt') throw Error('interrupted');
      return ready;
    };
    await assert.rejects(publish(release, ops, state));
    if (change === 'interrupt') await assert.rejects(publish(release, ops, state));
    assert.equal(calls.filter(s => s === 'build').length, 1);
    assert.ok(!calls.includes('promote') && !calls.includes('rollback'));
  }
  const {state, ops, calls} = fixture();
  await publish(release, ops, state);
  state.previous = ready;
  await publish(release, ops, state);
  assert.equal(calls.filter(s => s === 'build').length, 1);
  assert.equal(calls.filter(s => s === 'promote').length, 1);
  assert.equal(calls.filter(s => s === domain + '/' + sha).length, 2);
});

// Only a reproduced release defect with a healthy predecessor permits a verified rollback.
async function verifyRollback(publish) {
  for (const cause of ['defect','database','unknown']) {
    const {state, ops, calls} = fixture();
    state.defect = async () => cause === 'defect';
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
    const {state, ops, calls} = fixture(true);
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
    assert.ok(!calls.includes('rollback'));
  }
}
