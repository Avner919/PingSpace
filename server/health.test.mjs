import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from './api.mjs';
import { createPlayersStore } from './players-store.mjs';

const sha = 'a'.repeat(40);
const get = { method: 'GET', url: '/api/health', headers: {} };

function response() {
  return {
    replies: [],
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(data) { this.replies.push(JSON.parse(data)); }
  };
}

function check(res, status, expectedSha = sha) {
  assert.equal(res.status, status);
  assert.deepEqual(res.replies, [{ ok: status === 200, sha: expectedSha }]);
  assert.equal(res.headers['Cache-Control'], 'no-store');
}

test('health reports the exact release after both checks without session or AI', async () => {
  const calls = [];
  const players = createPlayersStore({
    url: 'https://example.invalid', key: 'local',
    async fetchImpl(url, options) {
      calls.push('players');
      assert.equal(url.pathname + url.search, '/rest/v1/players?select=id&limit=0');
      assert.equal(options.method ?? 'GET', 'GET');
      assert.equal(options.redirect, 'error');
      assert.equal(options.cache, 'no-store');
      assert.equal(options.headers.apikey, 'local');
      return Response.json([]);
    }
  });
  const api = createApi({
    releaseSha: sha, players,
    store: {
      sessionUser() { calls.push('session'); },
      async health() { calls.push('postgres'); return true; }
    },
    deepseek: { fetchImpl() { calls.push('AI'); } }
  });
  const res = response();
  await api.handle(get, res);
  check(res, 200);
  assert.deepEqual(calls.sort(), ['players', 'postgres']);
});

for (const name of ['postgres', 'players']) {
  test(`health returns one safe 503 when ${name} fails`, async () => {
    const deps = { postgres: { health: async () => true }, players: { health: async () => true } };
    deps[name].health = async () => { throw new Error('private data'); };
    const api = createApi({ releaseSha: sha, store: deps.postgres, players: deps.players });
    const res = response();
    await api.handle(get, res);
    check(res, 503);
  });

  test(`health times out and ignores a late ${name} result`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const late = Promise.withResolvers();
    const deps = { postgres: { health: async () => true }, players: { health: async () => true } };
    let signal;
    deps[name].health = value => { signal = value; return late.promise; };
    const api = createApi({ releaseSha: sha, store: deps.postgres, players: deps.players });
    const res = response();
    const pending = api.handle(get, res);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(8000);
    await new Promise(resolve => setImmediate(resolve));
    check(res, 503);
    assert.equal(signal.aborted, true);
    late.resolve(true);
    await pending;
    await new Promise(resolve => setImmediate(resolve));
    check(res, 503);
  });
}

test('health rejects an invalid release SHA', async () => {
  const ready = { health: async () => true };
  const api = createApi({ releaseSha: 'invalid', store: ready, players: ready });
  const res = response();
  await api.handle(get, res);
  check(res, 503, null);
});

test('Vercel health reports the known SHA on cold start failure', async t => {
  const { DATABASE_URL, RELEASE_SHA } = process.env;
  t.after(() => {
    if (DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = DATABASE_URL;
    if (RELEASE_SHA === undefined) delete process.env.RELEASE_SHA;
    else process.env.RELEASE_SHA = RELEASE_SHA;
  });
  delete process.env.DATABASE_URL;
  process.env.RELEASE_SHA = sha;
  const { default: handler } = await import('../api/index.mjs');
  const res = response();
  await handler(get, res);
  check(res, 503);
});

test('Vercel discards a stalled PostgreSQL startup before the health deadline and retries', async t => {
  const { Pool } = await import('@neondatabase/serverless');
  const { EventEmitter } = await import('node:events');
  const { default: handler } = await import('../api/index.mjs?startup');
  const env = {
    DATABASE_URL: 'postgres://example.invalid/local', RELEASE_SHA: sha,
    SUPABASE_URL: 'https://example.invalid', SUPABASE_SECRET_KEY: 'local'
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    process.env[key] = value;
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json([]));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stalled = new Promise(() => {});
  const releases = [];
  let attempts = 0;
  let locked = false;
  t.mock.method(Pool.prototype, 'connect', async () => {
    const startup = ++attempts;
    return Object.assign(new EventEmitter(), {
      release(discard) { releases.push([startup, discard]); },
      async query(sql) {
        if (startup === 1 && sql.includes('pg_advisory_xact_lock')) {
          locked = true;
          return stalled;
        }
        if (sql.includes('ROLLBACK')) return stalled;
        if (sql.includes('SELECT 1 AS ok')) return [{}, {}, { rows: [{ ok: 1 }] }];
      }
    });
  });
  t.mock.method(Pool.prototype, 'end', () => stalled);
  const first = response();
  const pending = handler(get, first);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(locked, true);
  t.mock.timers.tick(7499);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(releases, [[1, true]]);
  check(first, 503);
  await pending;
  const retry = response();
  await handler(get, retry);
  check(retry, 200);
});
