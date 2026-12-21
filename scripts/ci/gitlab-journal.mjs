import {execFile} from 'node:child_process';
import {createPublicKey, verify} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const execute = promisify(execFile);
const failure = () => Error('journal-unverified');
function check(ok) {
  if (!ok) throw failure();
}

// Git runs only in a fresh bare repository. No inherited config, agent or
// credential helpers. SSH resolves the two fixed filenames in this directory.
async function gitCommand(args, stdin, cwd) {
  const command = execute('git', args, {
    cwd, timeout:20000, maxBuffer:65536, windowsHide:true,
    env:{
      PATH:process.env.PATH, HOME:cwd, GIT_CONFIG_NOSYSTEM:'1',
      GIT_CONFIG_GLOBAL:'/dev/null', GIT_ALLOW_PROTOCOL:'ssh',
      GIT_AUTHOR_NAME:'Release', GIT_AUTHOR_EMAIL:'release@invalid',
      GIT_COMMITTER_NAME:'Release', GIT_COMMITTER_EMAIL:'release@invalid',
      GIT_SSH_COMMAND:'ssh -F /dev/null -i ./identity -o IdentitiesOnly=yes -o BatchMode=yes'
        + ' -o StrictHostKeyChecking=yes -o GlobalKnownHostsFile=/dev/null'
        + ' -o UserKnownHostsFile=./known_hosts -o HostKeyAlgorithms=ssh-ed25519'
        + ' -o UpdateHostKeys=no -o ConnectTimeout=8',
    },
  });
  command.child.stdin.on('error', () => command.child.kill());
  command.child.stdin.end(stdin);
  return (await command).stdout;
}

export function createGitLabJournal({repo, token, readToken, knownHosts, ownerKey,
  fetchImpl = fetch, gitImpl = gitCommand}) {
  check(typeof repo === 'string' && /^[a-zA-Z0-9][\w.-]*\/[a-zA-Z0-9][\w.-]*$/.test(repo)
    && !repo.endsWith('.git') && typeof readToken === 'string' && readToken.trim()
    && typeof knownHosts === 'string' && /^gitlab\.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}$/.test(knownHosts.trim())
    && token?.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----')
    && ownerKey?.startsWith('-----BEGIN PUBLIC KEY-----'));
  const key = createPublicKey(ownerKey);
  check(key.asymmetricKeyType === 'ed25519');
  const remote = 'git@gitlab.com:' + repo + '.git';
  const root = 'https://gitlab.com/api/v4/projects/' + encodeURIComponent(repo);

  async function get(path) {
    const response = await fetchImpl(root + path, {
      headers:{'PRIVATE-TOKEN':readToken}, signal:AbortSignal.timeout(10000),
      cache:'no-store', redirect:'error',
    });
    check(response.status === 200 && !response.headers.get('x-next-page'));
    return response.json();
  }

  async function authorize() {
    const project = await get('');
    check(project.path_with_namespace === repo && project.visibility === 'private'
      && project.default_branch === 'main' && project.builds_access_level === 'disabled');
    const rules = await get('/protected_branches?per_page=100');
    check(Array.isArray(rules) && rules.filter(rule => rule.name === 'main').length === 1
      && rules.every(rule => ['main','evidence'].includes(rule.name) && rule.allow_force_push === false));
  }

  async function operation(action) {
    try {
      await authorize();
      const cwd = await mkdtemp(join(tmpdir(), 'release-journal-'));
      try {
        const git = (args, stdin) => gitImpl(args, stdin, cwd);
        await git(['init','--bare','--template=','.']);
        await writeFile(join(cwd, 'known_hosts'), knownHosts.trim() + '\n', {mode:0o600, flag:'wx'});
        await writeFile(join(cwd, 'identity'), token.trim() + '\n', {mode:0o600, flag:'wx'});
        return await action(git);
      } finally {
        await rm(cwd, {force:true, recursive:true});
      }
    } catch {
      // Discard all subprocess, HTTP and JSON diagnostics.
      throw failure();
    }
  }

  async function oid(command) {
    const value = (await command).trim();
    check(/^[0-9a-f]{40}$/.test(value));
    return value;
  }

  async function head(git, branch) {
    await git(['fetch','--no-tags',remote,'refs/heads/' + branch]);
    return oid(git(['rev-parse','--verify','FETCH_HEAD^{commit}']));
  }

  async function content(git, revision, name) {
    const entry = await git(['ls-tree',revision,'--',name]);
    if (!entry && name.startsWith('defects/')) return null;
    check(/^100644 blob [0-9a-f]{40}\t/.test(entry) && entry.split('\t')[1] === name + '\n');
    const text = await git(['cat-file','blob',revision + ':' + name]);
    check(Buffer.byteLength(text) <= 32768);
    return text;
  }

  function read(name = 'release.json') {
    return operation(async git => {
      const evidence = /^defects\/[a-f0-9]{40}\.json$/.test(name);
      check(evidence || name === 'release.json');
      const revision = await head(git, evidence ? 'evidence' : 'main');
      const text = await content(git, revision, name);
      if (text === null) return null;
      const record = JSON.parse(text);
      if (!evidence) return {revision, data:record};
      const {data, signature} = record;
      if (data?.sha !== name.slice(8, 48) || typeof signature !== 'string'
        || !/^[a-zA-Z0-9+/]{86}==$/.test(signature)
        || !verify(null, Buffer.from(JSON.stringify(data)), key, Buffer.from(signature, 'base64'))) return null;
      return {revision, data};
    });
  }

  function write(revision, next, stage) {
    return operation(async git => {
      check(/^[a-z-]+$/.test(stage) && await head(git, 'main') === revision);
      const text = JSON.stringify(next, null, 2) + '\n';
      check(Buffer.byteLength(text) <= 32768);
      await git(['read-tree',revision]);
      const blob = await oid(git(['hash-object','-w','--stdin'], text));
      await git(['update-index','--cacheinfo','100644',blob,'release.json']);
      const tree = await oid(git(['write-tree']));
      const child = await oid(git(['commit-tree',tree,'-p',revision,'-m','release: ' + stage]));
      // Exactly one direct child, no retries. A competing update rejects
      // this normal fast-forward push even after the initial comparison.
      await git(['push',remote,child + ':refs/heads/main']);
      check(await head(git, 'main') === child && await content(git, child, 'release.json') === text);
      return child;
    });
  }
  return {read, write};
}
