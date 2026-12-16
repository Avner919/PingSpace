import {spawnSync} from 'node:child_process';
import {globSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join, relative, resolve} from 'node:path';
import {run} from 'node:test';

const suite = process.argv[2];
if (!['node', 'playwright'].includes(suite)) throw Error('Expected node or playwright');
const dir = join('.artifacts', 'ci', suite);
mkdirSync(dir, {recursive:true});
for (const file of ['report.txt', 'summary.md']) rmSync(join(dir, file), {force:true});

const attempts = new Map();
function check(ok, reason) {
  if (!ok) throw new RunnerError(reason);
}
class RunnerError extends Error {}

// Test names and paths are untrusted. Never print raw stacks, payloads or stdout.
function label(value) {
  return String(value)
    .replace(/\S+@\S+|[\w-]{30,}/gu, 'redacted')
    .replace(/[^\p{L}\p{N} ._/-]/gu, ' ').replace(/\s+/g,' ').slice(0,160);
}

function record(key, title, outcome, retry) {
  const row = attempts.get(key) ?? {title, results:[]};
  check(row.results.length === retry && row.results.at(-1) !== 'passed', 'Unexpected attempt');
  row.results.push(outcome);
  attempts.set(key, row);
}

async function nodePass(files, selected) {
  const options = {files};
  if (selected) {
    // All current tests are top-level. Never rerun an entire file on a failed selection.
    options.testNamePatterns = selected.map(({name}) => new RegExp('^' + RegExp.escape(name) + '$'));
  }
  const seen = new Set();
  const completedFiles = new Set();
  const failed = new Map();
  let summary;
  for await (const {type, data} of run(options)) {
    if (type === 'test:summary' && !data.file) summary = data;
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const {file, name, line, details} = data;
    check(file && line && data.nesting === 0 && !data.skip && !data.todo, 'Setup, nested or skipped Node test');
    const key = JSON.stringify([file, name]);
    check(!seen.has(key), 'Ambiguous Node test name');
    seen.add(key);
    completedFiles.add(resolve(file));
    if (selected) check(selected.some(item => item.key === key), 'Unexpected Node retry');
    let outcome = 'passed';
    if (type === 'test:fail') {
      const error = details.error;
      check(['testCodeFailure','testTimeoutFailure'].includes(error?.failureType), 'Node runner failure');
      outcome = error.failureType === 'testTimeoutFailure' ? 'timeout' :
        error.cause?.code === 'ERR_ASSERTION' ? 'assertion failed' : 'test error';
      if (!failed.has(file)) failed.set(file, []);
      failed.get(file).push({name, key});
    }
    record(key, label(relative('.', file)) + ':' + line + ' ' + label(name), outcome, selected ? 1 : 0);
  }
  check(files.every(file => completedFiles.has(file)), 'Missing Node file results');
  check(seen.size && summary?.counts.tests === seen.size && summary.success === !failed.size,
    'Incomplete Node results');
  if (selected) check(seen.size === selected.length, 'Missing Node retry');
  return failed;
}

async function nodeSuite() {
  const {scripts} = JSON.parse(readFileSync('package.json', 'utf8'));
  check(scripts.test === 'node --test src/booking.test.mjs server/*.test.mjs', 'Review changed npm test selection');
  const files = globSync(scripts.test.split(' ').slice(2)).map(file => resolve(file));
  check(files.includes(resolve('src/booking.test.mjs')) && files.length > 1, 'Missing Node files');
  const failed = await nodePass(files);
  for (const [file, tests] of failed) await nodePass([file], tests);
}

function playwright(list) {
  const args = ['node_modules/@playwright/test/cli.js', 'test', '--reporter=json'];
  if (list) args.push('--list');
  const env = {...process.env, CI:'true'};
  delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
  delete env.PLAYWRIGHT_JSON_OUTPUT_NAME;
  const result = spawnSync(process.execPath, args, {env, encoding:'utf8', maxBuffer:32*1024*1024});
  check(!result.error && !result.signal && (result.status === 0 || (!list && result.status === 1)),
    'Playwright process failure');
  const report = JSON.parse(result.stdout);
  check(!report.errors.length, 'Playwright setup or global error');
  const tests = new Map();
  function visit(group) {
    for (const spec of group.specs ?? []) {
      for (const test of spec.tests) {
        const key = JSON.stringify([spec.id, test.projectName]);
        check(!tests.has(key) && test.expectedStatus === 'passed', 'Ambiguous or skipped browser test');
        tests.set(key, {spec, test});
      }
    }
    for (const child of group.suites ?? []) visit(child);
  }
  visit(report);
  return {tests, status:result.status};
}

function browserSuite() {
  const expected = playwright(true).tests;
  for (const project of ['desktop','mobile']) {
    const specs = [...expected.values()].filter(x => x.test.projectName === project);
    check(specs.filter(x => x.spec.file === 'sparring-ai.spec.mjs').length >= 2 &&
      specs.filter(x => x.spec.file === 'sparring-chat.spec.mjs').length >= 3,
      'Missing browser scenarios');
  }
  const {tests, status} = playwright(false);
  check(tests.size === expected.size, 'Incomplete Playwright run');
  for (const [key, {spec, test}] of tests) {
    check(expected.has(key) && [1,2].includes(test.results.length), 'Missing or unexpected browser result');
    for (const [index, result] of test.results.entries()) {
      check(result.retry === index && ['passed','failed','timedOut'].includes(result.status),
        'Skipped or interrupted browser test');
      const title = label(test.projectName) + ' tests/e2e/' + label(spec.file) + ':' + spec.line + ' ' + label(spec.title);
      const reason = result.status !== 'failed' ? result.status :
        result.errors?.some(e => /expect\(/.test(e.message)) ? 'assertion failed' : 'browser test error';
      record(key, title, reason, index);
    }
  }
  check(status === 0 || [...attempts.values()].some(x => x.results.at(-1) !== 'passed'),
    'Playwright exited unsuccessfully');
}

let failure;
try {
  if (suite === 'node') await nodeSuite();
  else browserSuite();
} catch (error) {
  failure = error instanceof RunnerError ? error.message : 'Runner or report error';
}

const rows = [...attempts.values()];
const problems = rows.filter(row => row.results[0] !== 'passed');
const failed = problems.filter(row => row.results.at(-1) !== 'passed').length;
const verdict = failure || failed ? 'FAIL' : problems.length ? 'WARNING' : 'PASS';
const lines = [suite + ' ' + verdict + ' | results: ' + rows.length + ' | failed: ' + failed];
if (failure) lines.push(failure);
for (const {title, results} of problems) {
  lines.push(title + ' | ' + results.map((value,i) => (i+1) + ': ' + value).join(' | '));
}
const text = lines.join('\n') + '\n';
writeFileSync(join(dir,'summary.md'), '### CI run\n\n' + lines.map(line => '    ' + line).join('\n') + '\n');
if (verdict !== 'PASS') writeFileSync(join(dir,'report.txt'), text);
console.log(lines[0]);
if (verdict === 'FAIL') process.exitCode = 1;
