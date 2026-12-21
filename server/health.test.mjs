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
