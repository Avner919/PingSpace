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
  const raw = execFileSync('git', ['--no-replace-objects', 'cat-file', 'commit', commit], {encoding:'utf8', stdio:['ignore','pipe','pipe']});
  const headers = raw.split('\n\n', 1)[0].split('\n');
  const [base, head, ...more] = headers.filter(line => line.startsWith('parent ')).map(line => line.slice(7));
  const tree = headers[0].slice(5);
  requireProof(headers[0].startsWith('tree ') && sha(tree) && sha(base) && sha(head) && !more.length);
  return {merge:commit, tree, base, head};
}

function compare(proof, expected) {
  requireProof(proof && Object.keys(expected).every(key => proof[key] === expected[key]));
}

async function main([command, option, commit, ...args]) {
  requireProof(option === '--commit' && sha(commit));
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
