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
