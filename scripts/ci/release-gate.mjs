import {createHash} from 'node:crypto';
import {crc32, inflateRawSync} from 'node:zlib';
import {appendFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const id = value => Number.isSafeInteger(value) && value > 0;

function requireProof(condition) {
  if (!condition) throw Error('unverified');
}

// Read headers rather than dereferencing parents, which may be absent on a shallow runner.
function capture(commit) {
  requireProof(sha(commit));
  const raw = execFileSync('git', [
    '--no-replace-objects', '-c', 'safe.directory=', '-c', 'safe.directory=' + process.cwd(), 'cat-file', 'commit', commit,
  ], {encoding:'utf8', stdio:['ignore','pipe','pipe'], env:{PATH:process.env.PATH}});
  const headers = raw.split('\n\n', 1)[0].split('\n');
  const [base, head, ...more] = headers.filter(line => line.startsWith('parent ')).map(line => line.slice(7));
  const tree = headers[0].slice(5);
  requireProof(headers[0].startsWith('tree ') && sha(tree) && sha(base) && sha(head) && !more.length);
  return {merge:commit, tree, base, head};
}

function compare(proof, expected) {
  requireProof(proof && Object.keys(expected).every(key => proof[key] === expected[key]));
}

const repo = 'Avner919/PingSpace';
const api = 'https://api.github.com/repos/' + repo;
const workflow = 456945972;
const app = 15368;
const suites = {node:'Node.js', playwright:'Playwright'};
const succeeded = item => item.status === 'completed' && item.conclusion === 'success';

function unique(items, predicate) {
  const found = items.filter(predicate);
  requireProof(found.length === 1);
  return found[0];
}

export function verifyPair({snapshot, run, pr, jobs, proofs}) {
  const {merge:shaM, tree, base, head} = snapshot;
  const {id:runId, run_attempt:attempt} = run;
  requireProof([shaM, tree, base, head].every(sha) && [runId, attempt, pr].every(id));
  requireProof(succeeded(run) && run.head_sha === head);
  requireProof(jobs.length === 2 && proofs.length === 2 && jobs[0].id !== jobs[1].id);
  const merge = proofs[0].merge;
  requireProof(sha(merge));
  for (const [suite, name] of Object.entries(suites)) {
    const job = unique(jobs, j => j.name === name);
    requireProof(succeeded(job) && id(job.id) && job.head_sha === head
      && job.run_id === runId && job.run_attempt === attempt);
    let last = -1;
    for (const step of ['Checkout PR merge', 'Capture checkout proof', 'Upload checkout proof',
      'Set up Node', 'Install locked dependencies', 'Run ' + name + ' tests', 'Prepare text diagnostics']) {
      const match = unique(job.steps, s => s.name === step);
      const index = job.steps.indexOf(match);
      requireProof(succeeded(match) && index > last);
      last = index;
    }
    const proof = unique(proofs, p => p.suite === suite);
    const expected = {suite, pr, head, base, merge, tree, run:runId, attempt};
    requireProof(Object.keys(proof).length === Object.keys(expected).length);
    compare(proof, expected);
  }
  return {eligible:true, sha:shaM, tree, run:runId, attempt};
}

async function bytes(response, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    requireProof(size <= limit);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function request(path) {
  const headers = {Accept:'application/vnd.github+json'};
  if (process.env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + process.env.GITHUB_TOKEN;
  return fetch(api + '/' + path, {headers, redirect:'error', signal:AbortSignal.timeout(15000)});
}

async function get(path) {
  const response = await request(path);
  requireProof(response.status === 200);
  return JSON.parse(await bytes(response, 8 * 1024 * 1024));
}

async function list(path, key) {
  const items = [];
  let total;
  for (let page = 1; page <= 10; page++) {
    const data = await get(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
    const batch = key ? data[key] : data;
    requireProof(Array.isArray(batch) && batch.length <= 100);
    items.push(...batch);
    if (key) {
      total ??= data.total_count;
      requireProof(Number.isSafeInteger(total) && total === data.total_count && items.length <= total);
      if (items.length === total) return items;
      requireProof(batch.length === 100);
    } else if (batch.length < 100) return items;
  }
  throw Error('pagination-limit');
}

// One bounded proof.json only. Never extract paths or run code from the archive.
function readProof(zip) {
  const short = offset => zip.readUInt16LE(offset);
  const long = offset => zip.readUInt32LE(offset);
  const end = zip.length - 22;
  requireProof(long(end) === 0x06054b50 && long(end + 4) === 0 && short(end + 20) === 0);
  requireProof(short(end + 8) === 1 && short(end + 10) === 1);
  const central = long(end + 16);
  requireProof(central + long(end + 12) === end && long(central) === 0x02014b50);
  requireProof(long(central + 42) === 0 && short(central + 34) === 0 && long(0) === 0x04034b50);
  const name = Buffer.from('proof.json');
  requireProof(short(26) === name.length && short(central + 28) === name.length);
  requireProof(zip.subarray(30, 30 + name.length).equals(name)
    && zip.subarray(central + 46, central + 46 + name.length).equals(name));
  requireProof(central + 46 + name.length + short(central + 30) + short(central + 32) === end);
  const method = short(8);
  requireProof((short(6) & 1) === 0 && short(6) === short(central + 8)
    && [0, 8].includes(method) && method === short(central + 10));
  const start = 30 + name.length + short(28);
  const stop = start + long(central + 20);
  requireProof(stop <= central && long(central + 24) <= 1024);
  const data = zip.subarray(start, stop);
  const raw = method === 8 ? inflateRawSync(data, {maxOutputLength:1024}) : data;
  requireProof(raw.length === long(central + 24) && crc32(raw) === long(central + 16));
  const proof = JSON.parse(raw);
  // Only accept the canonical ASCII representation produced by the inline PR step.
  requireProof(raw.equals(Buffer.from(JSON.stringify(proof) + '\n')));
  return proof;
}

async function download(artifact, run) {
  requireProof(id(artifact.id) && artifact.expired === false && id(artifact.size_in_bytes)
    && artifact.size_in_bytes <= 16384 && artifact.workflow_run.id === run.id
    && artifact.workflow_run.head_sha === run.head_sha);
  const headers = process.env.GITHUB_TOKEN ? {Authorization:'Bearer ' + process.env.GITHUB_TOKEN} : {};
  const response = await fetch(api + '/actions/artifacts/' + artifact.id + '/zip',
    {headers, redirect:'manual', signal:AbortSignal.timeout(15000)});
  requireProof(response.status === 302);
  const url = new URL(response.headers.get('location'));
  requireProof(url.protocol === 'https:' && !url.username && !url.password && !url.port
    && (url.hostname.endsWith('.blob.core.windows.net') || url.hostname.endsWith('.actions.githubusercontent.com')));
  const archive = await fetch(url, {redirect:'error', signal:AbortSignal.timeout(15000)});
  requireProof(archive.status === 200);
  const zip = await bytes(archive, 16384);
  requireProof(zip.length === artifact.size_in_bytes
    && artifact.digest === 'sha256:' + createHash('sha256').update(zip).digest('hex'));
  return readProof(zip);
}

function checkRun(run, head) {
  requireProof(id(run.id) && id(run.run_attempt) && run.workflow_id === workflow
    && run.path === '.github/workflows/pr.yml' && run.event === 'pull_request'
    && run.repository.full_name === repo && run.head_repository.full_name === repo
    && run.head_sha === head && succeeded(run));
}

async function historical(snapshot, runId) {
  requireProof(id(runId));
  const run = await get('actions/runs/' + runId);
  checkRun(run, snapshot.head);
  requireProof(run.id === runId);
  const artifacts = await list('actions/runs/' + runId + '/artifacts', 'artifacts');
  if (artifacts.every(item => typeof item.name === 'string' && !item.name.startsWith('proof-'))) {
    console.log('proof-missing');
    process.exitCode = 3;
  } else {
    console.log('read-only');
    process.exitCode = 2;
  }
}

async function validateMerge(merge, {tree, base, head}) {
  const commit = await get('git/commits/' + merge);
  requireProof(commit.sha === merge && commit.tree.sha === tree && commit.parents.length === 2
    && commit.parents[0].sha === base && commit.parents[1].sha === head);
}

async function reviewedPull(snapshot) {
  const {merge, head, base} = snapshot;
  const pulls = await list('commits/' + merge + '/pulls');
  const match = unique(pulls, p => p.merged_at && p.base.ref === 'main' && p.merge_commit_sha === merge);
  requireProof(id(match.number));
  const pr = await get('pulls/' + match.number);
  requireProof(pr.merged === true && pr.number === match.number && pr.merge_commit_sha === merge
    && pr.base.repo.full_name === repo && pr.head.repo.full_name === repo && pr.base.ref === 'main'
    && pr.base.sha === base && pr.head.sha === head && pr.base.repo.owner.type === 'User');
  const reviews = await list('pulls/' + pr.number + '/reviews');
  const owner = pr.base.repo.owner.id;
  requireProof(id(owner) && pr.user.id !== owner);
  const decision = reviews.filter(r => r.user?.id === owner && r.user.type === 'User'
    && ['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(r.state)).at(-1);
  requireProof(decision?.state === 'APPROVED' && decision.commit_id === head
    && Date.parse(decision.submitted_at) <= Date.parse(pr.merged_at));
  const rules = await list('rules/branches/main');
  const checks = rules.filter(rule => rule.type === 'required_status_checks')
    .flatMap(rule => rule.parameters.required_status_checks);
  for (const name of Object.values(suites)) {
    requireProof(checks.some(check => check.context === name && check.integration_id === app));
  }
  return pr.number;
}

async function latest(head, base, pr) {
  const runs = await list('actions/workflows/' + workflow + '/runs?event=pull_request&head_sha=' + head, 'workflow_runs');
  requireProof(runs.length && runs.every(r => id(r.run_number)));
  const number = Math.max(...runs.map(r => r.run_number));
  const run = unique(runs, r => r.run_number === number);
  checkRun(run, head);
  // GitHub may omit the association after the PR branch disappears. Both proofs
  // must still identify the same reviewed PR, parents and tree.
  if (run.pull_requests.length) {
    requireProof(run.pull_requests.length === 1 && run.pull_requests[0].number === pr
      && run.pull_requests[0].base.sha === base && run.pull_requests[0].head.sha === head);
  }
  return run;
}

export async function admit(commit) {
  const snapshot = capture(commit);
  const {head, base} = snapshot;
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  requireProof(process.env.GITHUB_TOKEN && process.env.GITHUB_REPOSITORY === repo
    && process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_REF === 'refs/heads/main'
    && process.env.GITHUB_SHA === commit && event.after === commit && event.before === base
    && event.ref === 'refs/heads/main' && event.repository.full_name === repo && event.forced === false);
  await validateMerge(commit, snapshot);
  const pr = await reviewedPull(snapshot);
  const run = await latest(head, base, pr);
  const path = 'actions/runs/' + run.id;
  const jobs = await list(path + '/attempts/' + run.run_attempt + '/jobs', 'jobs');
  requireProof(jobs.length === 2 && id(run.check_suite_id));
  for (const job of jobs) {
    requireProof(id(job.id) && job.check_run_url === api + '/check-runs/' + job.id);
    const check = await get('check-runs/' + job.id);
    requireProof(check.id === job.id && check.name === job.name && check.app.id === app
      && check.check_suite.id === run.check_suite_id && check.head_sha === head && succeeded(check));
  }
  const artifacts = await list(path + '/artifacts', 'artifacts');
  const prefix = 'proof-' + run.id + '-' + run.run_attempt + '-';
  const selected = Object.keys(suites).map(suite => unique(artifacts, a => a.name === prefix + suite));
  requireProof(selected[0].id !== selected[1].id);
  const proofs = await Promise.all(selected.map(a => download(a, run)));
  const result = verifyPair({snapshot, run, pr, jobs, proofs});
  await validateMerge(proofs[0].merge, snapshot);
  const current = await latest(head, base, pr);
  requireProof(current.id === result.run && current.run_attempt === result.attempt);
  return result;
}

async function main([command, option, commit, ...args]) {
  requireProof(option === '--commit' && sha(commit));
  if (command === 'admit') {
    if (args.length === 3 && args[0] === '--run' && args[2] === '--read-only') {
      return historical(capture(commit), Number(args[1]));
    }
    requireProof(!args.length && process.env.GITHUB_OUTPUT);
    const result = await admit(commit);
    for (const [key, value] of Object.entries(result)) appendFileSync(process.env.GITHUB_OUTPUT, key + '=' + value + '\n');
    return;
  }
  requireProof(!args.length && ['capture', 'compare'].includes(command));
  const snapshot = capture(commit);
  if (command === 'compare') compare(JSON.parse(readFileSync(0, 'utf8')), snapshot);
  console.log(JSON.stringify(snapshot));
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch(() => {
    console.error('release-unverified');
    process.exitCode = 1;
  });
}
