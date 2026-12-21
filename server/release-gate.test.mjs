import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

const {yaml} = createRequire(import.meta.url)('../node_modules/playwright-core/lib/utilsBundle.js');
const {jobs} = yaml.parse(readFileSync('.github/workflows/pr.yml', 'utf8'));

function proofUpload({steps}) {
  const checkout = steps.findIndex(step => step.id === 'checkout');
  const install = steps.findIndex(step => step.id === 'install');
  return steps.slice(checkout + 1, install).find(step =>
    step.uses?.startsWith('actions/upload-artifact@') && step.with.name.startsWith('proof-'));
}

test('Node job preserves checkout evidence before installing PR dependencies', () => {
  const upload = proofUpload(jobs.node);
  assert.equal(upload?.with['if-no-files-found'], 'error');
  assert.equal(upload.with.path, '${{ runner.temp }}/proof.json');
  assert.equal(upload.with.name, 'proof-${{ github.run_id }}-${{ github.run_attempt }}-${{ env.SUITE }}');
});

test('Playwright and Node require matching checkout evidence from one successful attempt', async () => {
  assert.deepEqual(proofUpload(jobs.playwright)?.with, proofUpload(jobs.node).with);
  const {verifyPair} = await import('../scripts/ci/release-gate.mjs');
  const snapshot = {merge:'a'.repeat(40), tree:'b'.repeat(40), base:'c'.repeat(40), head:'d'.repeat(40)};
  const run = {id:123, run_attempt:2, status:'completed', conclusion:'success', head_sha:snapshot.head};
  const success = {status:'completed', conclusion:'success'};
  const pair = {
    snapshot, run, pr:12,
    jobs:['Node.js', 'Playwright'].map((name, i) => ({
      name, id:10+i, ...success, run_id:123, run_attempt:2, head_sha:snapshot.head,
      steps:['Checkout PR merge', 'Capture checkout proof', 'Upload checkout proof',
        'Set up Node', 'Install locked dependencies', 'Run ' + name + ' tests', 'Prepare text diagnostics']
        .map(name => ({name, ...success})),
    })),
    proofs:['node','playwright'].map(suite => ({
      suite, run:123, attempt:2, pr:12, ...snapshot, merge:'e'.repeat(40),
    })),
  };
  assert.deepEqual(verifyPair(pair), {eligible:true, sha:snapshot.merge, tree:snapshot.tree, run:123, attempt:2});
  for (const change of [
    p => {p.proofs[1].tree = 'f'.repeat(40);},
    p => {p.proofs[0].base = 'f'.repeat(40);},
    p => {p.proofs[1].merge = 'a'.repeat(40);},
    p => {p.jobs[0].conclusion = 'failure';},
    p => {p.jobs[1].steps[5].conclusion = 'skipped';},
    p => {p.jobs[1].run_attempt = 1;},
    p => {p.proofs[1].attempt = 1;},
    p => {p.run.run_attempt++;},
    p => {p.proofs.pop();},
    p => {p.jobs.pop();},
  ]) {
    const changed = structuredClone(pair);
    change(changed);
    assert.throws(() => verifyPair(changed), /unverified/);
  }
});
