import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync, sign} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createGitLabJournal} from '../scripts/ci/gitlab-journal.mjs';

const repo = 'example/journal';
const project = {path_with_namespace:repo, visibility:'private', default_branch:'main', builds_access_level:'disabled'};
const rules = [{name:'main', allow_force_push:false}];
const {privateKey, publicKey} = generateKeyPairSync('ed25519');

function journal(gitImpl, metadata = project, branches = rules) {
  return createGitLabJournal({
    repo, token:'-----BEGIN OPENSSH PRIVATE KEY-----', readToken:'fixture',
    knownHosts:'gitlab.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI' + 'A'.repeat(43),
    ownerKey:publicKey.export({format:'pem', type:'spki'}), gitImpl,
    fetchImpl:async url => Response.json(url.endsWith('/protected_branches?per_page=100') ? branches : metadata),
  });
}

test('14. Reject unsafe project, unprotected main, force pushes and unverified SSH before writing', async () => {
  const calls = [];
  function git([command]) {
    calls.push(command);
    if (command === 'fetch') throw Error('Host key verification failed');
  }
  for (const transport of [journal(git, {...project, visibility:'public'}), journal(git, project, []),
    journal(git, project, [{name:'main', allow_force_push:true}])]) {
    await assert.rejects(transport.write('a'.repeat(40), {}, 'reserved'), /journal-unverified/);
    assert.deepEqual(calls, []);
  }
  await assert.rejects(journal(git).write('a'.repeat(40), {}, 'reserved'), /journal-unverified/);
  assert.deepEqual(calls, ['init','fetch']);
});

// All remotes are local bare repositories, including the competing writer.
function fixture(t) {
  const remote = mkdtempSync(join(tmpdir(), 'journal-test-'));
  t.after(() => rmSync(remote, {recursive:true, force:true}));
  function git(args, input, cwd = remote) {
    return execFileSync('git', ['-c','user.name=Fixture','-c','user.email=test@invalid', ...args], {
      cwd, input, encoding:'utf8', stdio:'pipe', windowsHide:true,
      env:{PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, GIT_ALLOW_PROTOCOL:'file',
        GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null'},
    });
  }
  git(['init','--bare','--template=','.']);
  function commit(branch, path, data, parent) {
    const blob = git(['hash-object','-w','--stdin'], JSON.stringify(data)).trim();
    git(['update-index','--add','--cacheinfo','100644',blob,path]);
    const tree = git(['write-tree']).trim();
    const id = git(['commit-tree',tree,...(parent ? ['-p',parent] : []),'-m','fixture']).trim();
    git(['update-ref','refs/heads/' + branch,id]);
    return id;
  }
  const revision = commit('main', 'release.json', {pending:null});
  const local = (args, input, cwd) => git(args.map(arg =>
    arg === 'git@gitlab.com:' + repo + '.git' ? remote : arg), input, cwd);
  return {revision, commit, local};
}

test('15. A racing writer or a lost push acknowledgement stops the release without overwriting or retrying', async t => {
  for (const race of [true,false]) {
    const {revision, commit, local} = fixture(t);
    const pushes = [];
    let winner;
    const transport = journal((args, input, cwd) => {
      if (args[0] !== 'push') return local(args, input, cwd);
      pushes.push(args);
      if (race) winner = commit('main', 'release.json', {pending:'other'}, revision);
      local(args, input, cwd);
      throw Error('Lost acknowledgement');
    });
    await assert.rejects(transport.write(revision, {pending:'ours'}, 'reserved'), /journal-unverified/);
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].length, 3);
    assert.match(pushes[0][2], /^[0-9a-f]{40}:refs\/heads\/main$/);
    assert.deepEqual(await transport.read(), {
      revision:race ? winner : pushes[0][2].slice(0,40), data:{pending:race ? 'other' : 'ours'},
    });
  }
});

test('16. Only independently signed evidence for the requested SHA reaches rollback checks', async t => {
  const {revision, commit, local} = fixture(t);
  const transport = journal(local);
  const data = {sha:'a'.repeat(40), id:'dpl_ready', verifiedReleaseDefect:true};
  const path = 'defects/' + data.sha + '.json';
  const signature = sign(null, Buffer.from(JSON.stringify(data)), privateKey).toString('base64');
  let head = commit('evidence', 'release.json', {}, revision);
  assert.equal(await transport.read(path), null);
  for (const record of [{data:{...data, id:'dpl_other'}, signature},
    {data, signature:Buffer.alloc(64).toString('base64')}]) {
    head = commit('evidence', path, record, head);
    assert.equal(await transport.read(path), null);
  }
  head = commit('evidence', path, {data, signature}, head);
  assert.deepEqual(await transport.read(path), {revision:head, data});
});
