import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const REPORT_DIR = join(ROOT, '.artifacts', 'bombadil');
const REPORT = join(REPORT_DIR, 'report.txt');
const RESULT = 'PINGSPACE_BOMBADIL_RESULT ';
const RESULT_LIMIT = 180_000;
const LIMIT_SECONDS = 150;
const MIN_RUN_MS = 140_000;
const RUN_TIMEOUT_MS = 270_000;
const AREAS = ['chat', 'ai'];
const IMAGE_BASE = 'pingspace-bombadil-base:0.8.1';
const IMAGE_APP = `pingspace-bombadil:0.8.1-${process.pid}`;
const BOMBADIL = {
  version: '0.8.1',
  sha256: '5a776ff47bf7408dda3878abd13b8e7757bdf05ec3a7249fcb95b9764181023f',
  url: 'https://github.com/antithesishq/bombadil/releases/download/v0.8.1/bombadil-x86_64-linux',
};
const BASE_IMAGE = 'node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8';

class SafeError extends Error {}

function check(value, message) {
  if (!value) throw new SafeError(message);
}

function safeLine(value) {
  return String(value)
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

function failed(area, message) {
  return {area, status:'failed', ready:false, elapsedMs:0, findings:0, message};
}

function docker(args, inherit) {
  return spawnSync('docker', args, inherit ? {stdio:'inherit'} : {stdio:'ignore'});
}

async function downloadBombadil(context, facts) {
  let bytes;
  if (process.env.BOMBADIL_BIN) {
    try {
      bytes = readFileSync(process.env.BOMBADIL_BIN);
    } catch {
      throw new SafeError('Bombadil binary could not be read');
    }
  } else {
    try {
      const response = await fetch(BOMBADIL.url, {headers:{'user-agent':'pingspace-bombadil'}});
      check(response.ok, 'Bombadil binary could not be downloaded');
      bytes = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      throw error instanceof SafeError ? error : new SafeError('Bombadil binary could not be downloaded');
    }
  }
  check(createHash('sha256').update(bytes).digest('hex') === BOMBADIL.sha256, 'Bombadil binary checksum mismatch');
  facts.verified = true;
  writeFileSync(join(context, 'bombadil'), bytes, {mode:0o755});
}

function copySources(context) {
  for (const file of ['package.json', 'package-lock.json', 'index.html', 'tests/vite.config.mjs',
    'tests/bombadil/server.mjs', 'scripts/ci/bombadil.mjs']) {
    const destination = join(context, file);
    mkdirSync(dirname(destination), {recursive:true});
    copyFileSync(join(ROOT, file), destination);
  }
  for (const directory of ['src', 'public']) {
    cpSync(join(ROOT, directory), join(context, directory), {recursive:true});
  }
}

function writeDockerfiles(context) {
  writeFileSync(join(context, 'Dockerfile.base'), [
    `FROM ${BASE_IMAGE}`,
    'WORKDIR /app',
    'COPY package.json package-lock.json ./',
    'ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright',
    'RUN npm ci --no-audit --no-fund && node node_modules/@playwright/test/cli.js install --with-deps chromium --no-shell && ln -s "$(node -p \'require("playwright").chromium.executablePath()\')" /usr/local/bin/google-chrome',
    'COPY --chmod=755 bombadil /usr/local/bin/bombadil',
    'RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*',
    '',
  ].join('\n'));
  writeFileSync(join(context, 'Dockerfile.app'), [
    `FROM ${IMAGE_BASE}`,
    'WORKDIR /app',
    'COPY index.html ./',
    'COPY src ./src',
    'COPY public ./public',
    'COPY tests/vite.config.mjs ./tests/vite.config.mjs',
    'COPY tests/bombadil/server.mjs ./tests/bombadil/server.mjs',
    'COPY scripts/ci/bombadil.mjs ./scripts/ci/bombadil.mjs',
    'RUN node node_modules/vite/bin/vite.js build --config tests/vite.config.mjs --mode bombadil',
    '',
  ].join('\n'));
}

function build(context, file, tag, message) {
  const result = docker(['build', '--file', join(context, file), '--tag', tag, context], true);
  check(!result.error && result.status === 0, message);
}

function report(verdict, rows, failure, started, {verified = false, isolated = false} = {}) {
  const lines = ['# Bombadil report', '', `Status: ${verdict}`, ''];
  lines.push(`- Event: ${process.env.GITHUB_EVENT_NAME || 'local'}`);
  lines.push(`- Commit: ${process.env.GITHUB_SHA || 'local working tree'}`);
  if (process.env.GITHUB_RUN_ID) {
    lines.push(`- GitHub run: ${process.env.GITHUB_RUN_ID} attempt ${process.env.GITHUB_RUN_ATTEMPT || '1'}`);
  }
  lines.push(`- Started (UTC): ${started}`);
  lines.push(`- Tool: Bombadil ${BOMBADIL.version}, linux-x86_64, ` +
    (verified ? 'SHA-256 verified' : 'checksum not verified'));
  lines.push(isolated
    ? '- Isolation: Docker, --network none, loopback only'
    : '- Isolation: not established');
  lines.push('- Scope: 02-ui v1 (chat, AI request and standard Bombadil properties)');
  lines.push(`- Limit: ${LIMIT_SECONDS}s per area; ${AREAS.length} areas`);
  lines.push('- Reproduce locally: node scripts/ci/bombadil.mjs (Docker required)');
  lines.push('');
  if (failure) lines.push(`Failure: ${safeLine(failure)}`, '');
  for (const row of rows) {
    lines.push(`## ${row.area}`, '');
    lines.push(`- Status: ${row.status.toUpperCase()}`);
    if (row.ready) lines.push('- Readiness: confirmed');
    lines.push(`- Duration: ${row.elapsedMs ? (row.elapsedMs / 1000).toFixed(1) + 's' : 'not measured'}`);
    if (row.status === 'failed') lines.push(`- Failure: ${safeLine(row.message)}`);
    else {
      lines.push(`- Findings: ${row.findings}`);
      lines.push(`- Tool result: ${safeLine(row.message)}`);
    }
    lines.push('');
  }
  lines.push('Findings are warnings and keep the run successful. Infrastructure failures fail the run.');
  lines.push('Raw browser traces and screenshots are not uploaded.');
  return lines.join('\n') + '\n';
}

function summarize(verdict, rows, failure) {
  console.log(`Bombadil: ${verdict}`);
  for (const row of rows) {
    const suffix = row.status === 'findings' ? ` (${row.findings} finding(s))` : '';
    console.log(`  ${row.area}: ${row.status}${suffix}`);
    if (row.status === 'findings' && process.env.GITHUB_ACTIONS === 'true') {
      console.log(`::warning title=Bombadil findings::${row.area} found ${row.findings} violation(s); see the text report.`);
    }
  }
  if (failure) console.log(`  failure: ${safeLine(failure)}`);
  console.log('Report: .artifacts/bombadil/report.txt');
}

function parseResult(result) {
  const text = result.stdout ?? '';
  const line = text.split(/\r?\n/).filter(item => item.startsWith(RESULT)).at(-1);
  if (!line) return failed('', 'Container did not report a result');
  let value;
  try {
    value = JSON.parse(line.slice(RESULT.length));
  } catch {
    return failed('', 'Container reported an unreadable result');
  }
  if (!value || typeof value !== 'object' || !AREAS.includes(value.area) ||
    !['passed', 'findings', 'failed'].includes(value.status) ||
    typeof value.ready !== 'boolean' || !Number.isFinite(value.elapsedMs) || value.elapsedMs < 0 ||
    !Number.isInteger(value.findings) || value.findings < 0 || typeof value.message !== 'string') {
    return failed(value && typeof value === 'object' ? value.area : '', 'Container reported an invalid result');
  }
  if ((result.status === 1) !== (value.status === 'failed') ||
    (value.status === 'passed' && (value.findings !== 0 || !value.ready || !value.elapsedMs)) ||
    (value.status === 'findings' && (value.findings < 1 || !value.ready || !value.elapsedMs))) {
    return failed(value.area, 'Container result is inconsistent');
  }
  return value;
}

function runArea(area, facts) {
  const name = `pingspace-bombadil-${process.pid}-${area}`;
  const args = ['run', '--rm', '--name', name, '--network', 'none', '--init', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--user', 'node', '--shm-size', '1g', IMAGE_APP,
    'node', 'scripts/ci/bombadil.mjs', '--inside', area];
  let result;
  try {
    result = spawnSync('docker', args, {encoding:'utf8', timeout:RUN_TIMEOUT_MS, maxBuffer:16 * 1024 * 1024});
  } catch {
    return failed(area, 'Container could not start');
  } finally {
    docker(['rm', '-f', name], false);
  }
  if (result.error?.code === 'ETIMEDOUT') {
    facts.isolated = true;
    return failed(area, 'Container exceeded the time limit');
  }
  if (result.error) return failed(area, 'Container could not start');
  // Docker exit status 125 means `docker run` itself failed before the container started.
  if (result.status !== 125) facts.isolated = true;
  if (![0, 1].includes(result.status)) return failed(area, 'Container exited unexpectedly');
  const value = parseResult(result);
  if (!value.area) value.area = area;
  if (value.area !== area) return failed(area, 'Container reported the wrong area');
  return value;
}

async function host() {
  const started = new Date().toISOString();
  const context = mkdtempSync(join(tmpdir(), 'pingspace-bombadil-'));
  const rows = [];
  const facts = {verified:false, isolated:false};
  let failure = null;
  try {
    mkdirSync(REPORT_DIR, {recursive:true});
    check(docker(['version'], false).status === 0, 'Docker is unavailable');
    await downloadBombadil(context, facts);
    copySources(context);
    writeDockerfiles(context);
    build(context, 'Dockerfile.base', IMAGE_BASE, 'Docker base image build failed');
    build(context, 'Dockerfile.app', IMAGE_APP, 'Docker application image build failed');
    for (const area of AREAS) rows.push(runArea(area, facts));
    if (!failure && rows.length !== AREAS.length) failure = 'Not every area was run';
  } catch (error) {
    failure = error instanceof SafeError ? error.message : 'Unexpected runner error';
  } finally {
    docker(['image', 'rm', '-f', IMAGE_APP], false);
    rmSync(context, {recursive:true, force:true});
    const verdict = failure || rows.some(row => row.status === 'failed') ? 'FAIL'
      : rows.some(row => row.status === 'findings') ? 'FINDINGS' : 'PASS';
    const text = report(verdict, rows, failure, started, facts);
    writeFileSync(REPORT, text);
    summarize(verdict, rows, failure);
    if (verdict === 'FAIL') process.exitCode = 1;
  }
}

function stopGroup(child) {
  try {
    process.kill(-child.pid, 'SIGTERM');
    setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    }, 3000).unref();
  } catch {}
}

function runBombadil(url) {
  return new Promise(resolveRun => {
    let child;
    try {
      child = spawn('bombadil', ['browser', 'test', '--headless', '--no-sandbox', '--time-limit',
        `${LIMIT_SECONDS}s`, url], {detached:true, stdio:['ignore', 'pipe', 'ignore']});
    } catch (error) {
      resolveRun({code:null, error, stdout:'', timedOut:false});
      return;
    }
    let stdout = '';
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      stopGroup(child);
    }, RESULT_LIMIT);
    function finish(value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun(value);
    }
    child.stdout.on('data', data => { stdout = (stdout + data).slice(-2_000_000); });
    child.on('error', error => finish({code:null, error, stdout, timedOut}));
    child.on('close', (code, signal) => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      finish({code, signal, error:null, stdout, timedOut});
    });
  });
}

function parseRun(text) {
  const line = text.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).map(item => item.trim())
    .filter(item => /^Test finished after time limit(?:, finding \d+ violations?)?!$/.test(item)).at(-1);
  if (!line) return null;
  const count = line.match(/finding (\d+) violations?/);
  return {line, findings: count ? Number(count[1]) : 0};
}

async function probe(server) {
  let chromium;
  try {
    ({chromium} = await import('@playwright/test'));
  } catch {
    throw new SafeError('Readiness browser could not start');
  }
  let browser;
  try {
    try {
      browser = await chromium.launch({channel:'chromium', headless:true, args:['--no-sandbox']});
    } catch {
      throw new SafeError('Readiness browser could not start');
    }
    const page = await browser.newPage();
    const deadline = Date.now() + 60_000;
    try {
      await page.goto(server.url, {waitUntil:'domcontentloaded', timeout:60_000});
    } catch {
      throw new SafeError('Readiness page could not load');
    }
    while (!server.ready()) {
      if (Date.now() > deadline) throw new SafeError('Readiness check timed out');
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  } catch (error) {
    throw error instanceof SafeError ? error : new SafeError('Readiness check failed');
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

async function inside(area) {
  if (!AREAS.includes(area)) return failed(area, 'Unsupported area');
  let server;
  let ready = false;
  let elapsedMs = 0;
  try {
    try {
      const module = await import(new URL('../../tests/bombadil/server.mjs', import.meta.url));
      server = await module.startServer(area);
    } catch {
      return failed(area, 'Local server could not start');
    }
    try {
      await probe(server);
    } catch (error) {
      return failed(area, error instanceof SafeError ? error.message : 'Readiness check failed');
    }
    ready = true;
    const started = Date.now();
    const result = await runBombadil(server.url);
    elapsedMs = Date.now() - started;
    const base = {area, ready, elapsedMs};
    if (result.timedOut) return {...base, status:'failed', findings:0, message:'Bombadil did not stop at the time limit'};
    if (result.error) return {...base, status:'failed', findings:0, message:'Bombadil could not start'};
    const parsed = parseRun(result.stdout);
    if (!parsed) return {...base, status:'failed', findings:0, message:'Unknown Bombadil result'};
    if (elapsedMs < MIN_RUN_MS) return {...base, status:'failed', findings:0, message:'Bombadil stopped before the time limit'};
    if (result.code === 0 && parsed.findings === 0) {
      return {...base, status:'passed', findings:0, message:parsed.line};
    }
    if (result.code === 2 && parsed.findings > 0) {
      return {...base, status:'findings', findings:parsed.findings, message:parsed.line};
    }
    return {...base, status:'failed', findings:0,
      message:result.code === 1 ? 'Bombadil infrastructure failure' : 'Unknown Bombadil result'};
  } finally {
    if (server) await server.close().catch(() => {});
  }
}

async function inner(area) {
  try {
    const result = await inside(area);
    process.stdout.write(RESULT + JSON.stringify(result) + '\n');
    if (result.status === 'failed') process.exitCode = 1;
  } catch {
    const result = failed(area, 'Unexpected container error');
    process.stdout.write(RESULT + JSON.stringify(result) + '\n');
    process.exitCode = 1;
  }
}

if (process.argv[2] === '--inside') await inner(process.argv[3]);
else await host();
