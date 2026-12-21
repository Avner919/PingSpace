import {isDeepStrictEqual} from 'node:util';

const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const label = value => typeof value === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(value);

function check(ok) {
  if (!ok) throw Error('journal-unverified');
}

// One private repository, one mutable record. Each successful Contents update
// creates a Git commit. Never retry a conflict or guess whether a timed-out PUT won.
export async function openJournal({repo, token, fetchImpl = fetch}) {
  check(token && /^Avner919\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(repo)
    && repo.toLowerCase() !== 'avner919/pingspace');
  const root = 'https://api.github.com/repos/' + repo;
  async function request(path, data) {
    const response = await fetchImpl(root + path, {
      method:data ? 'PUT' : 'GET', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(10000),
      headers:{Accept:'application/vnd.github+json', Authorization:'Bearer ' + token, 'Content-Type':'application/json'},
      body:data ? JSON.stringify(data) : undefined,
    });
    if (!data && path.startsWith('/contents/defects/') && response.status === 404) return null;
    check(response.status === 200);
    return response.json();
  }
  async function read(name = 'release.json') {
    const file = await request('/contents/' + name + '?ref=main');
    if (!file) return null;
    check(file.type === 'file' && file.encoding === 'base64' && sha(file.sha)
      && typeof file.content === 'string' && file.content.length <= 32768);
    return {revision:file.sha, data:JSON.parse(Buffer.from(file.content, 'base64'))};
  }
  const metadata = await request('');
  check(metadata.private === true && metadata.full_name === repo);
  let {revision, data} = await read();
  check(data.version === 1 && data.pending === null && label(data.configuration) && label(data.databases));
  check(data.last === null || (sha(data.last.sha) && ['confirmed','restored'].includes(data.last.stage)));
  if (data.confirmed === false) check(data.last === null);
  else check(data.confirmed === true && data.first === null && isDeepStrictEqual(data.last?.target, data.previous)
    && data.last.configuration === data.configuration && data.last.databases === data.databases);
  const {project, team, domain, configuration, databases, previous} = data;
  check(/^dpl_[a-zA-Z0-9]+$/.test(previous.id) && /^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(previous.url)
    && previous.url !== domain);
  const context = {project, team, domain, configuration, databases};

  async function write(next, stage) {
    const content = Buffer.from(JSON.stringify(next, null, 2) + '\n').toString('base64');
    const result = await request('/contents/release.json', {
      branch:'main', message:'release: ' + stage, content, sha:revision,
    });
    check(sha(result.content.sha) && result.content.sha !== revision);
    const fresh = await read();
    check(fresh.revision === result.content.sha && isDeepStrictEqual(fresh.data, next));
    revision = fresh.revision;
    data = fresh.data;
    return true;
  }
  const allowed = {
    reserved:['building'], building:['ready'], ready:data.confirmed ? ['promoting'] : ['consume'],
    consume:['promoting'], promoting:['verifying'], verifying:['confirmed','failed'],
    failed:['rolling-back','no-rollback'], 'rolling-back':['restored','rollback-failed'],
  };

  function transition(stage, key, target, extra = {}) {
    const row = data.pending;
    check(allowed[row.stage]?.includes(stage) && row.sha === key.sha
      && row.run === key.run && row.attempt === key.attempt);
    const pending = {...row, stage, target, ...extra};
    const next = {...data, pending};
    if (stage === 'consume') next.first = null;
    if (stage === 'confirmed' || stage === 'restored') {
      next.previous = target;
      next.confirmed = true;
      next.first = null;
      next.last = pending;
      next.pending = null;
    }
    return write(next, stage);
  }
  return {
    ...context, previous, confirmed:data.confirmed, first:structuredClone(data.first),
    async assertHeld() {
      const current = await read();
      return current.revision === revision && isDeepStrictEqual(current.data, data);
    },
    reserve(key) {
      check(!data.pending && data.last?.sha !== key.sha && sha(key.sha));
      return write({...data, pending:{...key, stage:'reserved'}}, 'reserved');
    },
    save(stage, {target, ...key}) {
      check(stage !== 'consume');
      return transition(stage, key, target);
    },
    consume(first, {target, ...key}) {
      check(data.confirmed === false && data.first?.consumed === false && isDeepStrictEqual(data.first, first)
        && isDeepStrictEqual(data.pending.target, target) && target.sha === key.sha && target.tree === key.tree);
      return transition('consume', key, target, {consumed:{sha:key.sha, id:target.id}});
    },
    async defect({sha:commit, run, attempt}, ready, result) {
      check(sha(commit) && data.pending.stage === 'failed' && data.pending.target.id === ready.id);
      // Independent, deployment-specific evidence is optional. Its absence
      // never authorizes recovery even when the previous health check passes.
      const evidence = await read('defects/' + commit + '.json');
      return isDeepStrictEqual(evidence?.data, {...context, sha:commit, id:ready.id, previous:previous.id,
        run, attempt, http:result.http, verifiedReleaseDefect:true});
    },
  };
}
