import { createSparringRepository } from '../server/sparring-store.mjs';
import { createPlayersStore, playerConfig } from '../server/players-store.mjs';
import { createApi, serveHealth } from '../server/api.mjs';
import { createPostgresStore } from '../server/postgres-store.mjs';

let ready;

async function initialize() {
  const store = await createPostgresStore();
  try {
    const config = await playerConfig();
    return createApi({
      store, releaseSha: process.env.RELEASE_SHA,
      players: createPlayersStore(config),
      sparringRepository: createSparringRepository(config)
    });
  } catch (error) {
    await store.close();
    throw error;
  }
}

function getApi() {
  if (!ready) {
    const current = initialize();
    ready = current;
    current.catch(() => { if (ready === current) ready = undefined; });
  }
  return ready;
}

export default async function handler(req, res) {
  if (req.method === 'GET' && new URL(req.url, 'http://localhost').pathname === '/api/health') {
    // Include a cold start in the same deadline. A late initializer cannot send a reply.
    return serveHealth(res, process.env.RELEASE_SHA, async signal => {
      const api = await getApi();
      signal.throwIfAborted();
      return api.health(signal);
    });
  }
  try {
    const api = await getApi();
    await api.handle(req, res);
  } catch {
    console.error('API unavailable');
    if (res.headersSent) return res.end();
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: 'База данных временно недоступна. Попробуйте ещё раз.' }));
  }
}
