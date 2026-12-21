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
