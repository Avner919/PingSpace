import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const bash = process.platform === 'win32'
  ? process.env.GIT_BASH_PATH || join(process.env.ProgramFiles, 'Git/bin/bash.exe')
  : 'bash';

test('PR diagnostics identify the failed checkout proof step in both suites', t => {
  const workflow = readFileSync(new URL('../.github/workflows/pr.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const diagnostics = workflow.split('      - &diagnostics\n')[1].split('      - &upload\n')[0];
  const [config, script] = diagnostics.split('        run: |\n');
  assert.match(config, /if: always\(\)/);
  assert.match(workflow, /playwright:\n[^]*- \*capture\n +- \*proof\n[^]*- \*diagnostics\n/);

  // Execute the workflow's Bash with the outcome bindings declared by the step.
  for (const suite of ['node', 'playwright']) {
    for (const failed of ['capture', 'proof']) {
      const dir = mkdtempSync(join(tmpdir(), 'pr-diagnostics-'));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const expected = failed === 'capture' ? 'Capture checkout proof' : 'Upload checkout proof';
      const step = workflow.split('      - &' + failed + '\n')[1].split('      - &')[0];
      assert.ok(step.includes('name: ' + expected + '\n'));
      assert.ok(step.includes('id: ' + failed + '\n'));
      const outcomes = { checkout: 'success', capture: 'success', [failed]: 'failure' };
      const env = {
        SUITE: suite, JOB_STATUS: 'failure', RUNNER_TEMP: '.', GITHUB_OUTPUT: 'output',
        GITHUB_STEP_SUMMARY: 'summary', PR_HEAD: 'a'.repeat(40), GITHUB_SHA: 'b'.repeat(40),
      };
      for (const [, key, source] of config.matchAll(/(\w+): \$\{\{ steps\.(\w+)\.outcome \}\}/g)) {
        env[key] = outcomes[source] ?? 'skipped';
      }
      const result = spawnSync(bash, ['--noprofile', '--norc', '-c', script], {
        cwd: dir, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8', timeout: 10000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 1, result.stderr);
      const message = suite + ' failed during ' + expected + '\n';
      assert.equal(readFileSync(join(dir, 'report.txt'), 'utf8'), message);
      assert.ok(readFileSync(join(dir, 'summary'), 'utf8').endsWith(message));
      assert.equal(readFileSync(join(dir, 'output'), 'utf8'), 'upload=true\n');
    }
  }
});
