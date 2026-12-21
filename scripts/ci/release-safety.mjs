import {createGitLabJournal} from './gitlab-journal.mjs';
import {isDeepStrictEqual} from 'node:util';

const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const label = value => typeof value === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(value);

function check(ok) {
  if (!ok) throw Error('journal-unverified');
}

export async function openJournal(options, createTransport = createGitLabJournal) {
  const transport = createTransport(options);
  let {revision, data} = await transport.read();
  check(sha(revision));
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
    const updated = await transport.write(revision, next, stage);
    check(sha(updated) && updated !== revision);
    const fresh = await transport.read();
    check(fresh.revision === updated && isDeepStrictEqual(fresh.data, next));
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
      const current = await transport.read();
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
      const evidence = await transport.read('defects/' + commit + '.json');
      return isDeepStrictEqual(evidence?.data, {...context, sha:commit, id:ready.id, previous:previous.id,
        run, attempt, http:result.http, verifiedReleaseDefect:true});
    },
  };
}
