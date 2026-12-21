import { resolve } from 'node:path';
import { createStore, ApiError } from './store.mjs';
import { createPlayersStore } from './players-store.mjs';
import { createSparringService } from './sparring.mjs';
import {createDeepSeekParser} from './deepseek.mjs';
export const COOKIE_NAME = 'pingspace_session';
function json(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(data)); }

function healthResponse(releaseSha, ready) {
  const sha = typeof releaseSha === 'string' && /^[a-f0-9]{40}$/.test(releaseSha) ? releaseSha : null;
  return { ok: ready && sha !== null, sha };
}

let activeHealth = 0;

export async function serveHealth(res, releaseSha, probe) {
  const started = performance.now();
  let ready = false;
  if (activeHealth < 2) {
    activeHealth++;
    const controller = new AbortController();
    const deadline = Promise.withResolvers();
    const timer = setTimeout(() => deadline.resolve(false), 7500);
    try {
      ready = await Promise.race([probe(controller.signal), deadline.promise]) === true
        && performance.now() - started < 8000;
    } catch {
      // A probe error may contain a connection string or an upstream response.
    } finally {
      clearTimeout(timer);
      controller.abort();
      activeHealth--;
    }
  }
  const data = healthResponse(releaseSha, ready);
  if (!data.ok) console.error('Health unavailable', Math.round(performance.now() - started));
  json(res, data.ok ? 200 : 503, data);
}

export function createApi({ releaseSha = process.env.RELEASE_SHA, dbPath = resolve(process.env.PINGSPACE_DATA_DIR || '.data', 'pingspace.sqlite'), now, store: suppliedStore, publicOrigin = process.env.PINGSPACE_PUBLIC_ORIGIN, players = createPlayersStore(), sparringRepository, deepseek } = {}) {
  const store = suppliedStore || createStore({ dbPath, now });
  const limits = new Map();
  const sparring = createSparringService({repo:sparringRepository,players,now,parseDraft:createDeepSeekParser({...deepseek,now})});
  function cookie(req) {
    return (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE_NAME + '='))?.slice(COOKIE_NAME.length + 1);
  }
  function setCookie(req, res, token) {
    const secure = req.socket.encrypted || process.env.VERCEL === '1' || publicOrigin?.startsWith('https:');
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=${token || ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? 30 * 86400 : 0}${secure ? '; Secure' : ''}`);
  }
  async function body(req) {
    if (!req.headers['content-type']?.startsWith('application/json') || req.headers['x-pingspace-client'] !== '1') throw new ApiError(403, 'Запрос отклонён. Обновите страницу.');
    const expected = publicOrigin || `${(req.socket.encrypted || process.env.VERCEL === '1') ? 'https' : 'http'}://${req.headers.host}`;
    if (req.headers.origin && req.headers.origin !== expected) throw new ApiError(403, 'Источник запроса не разрешён.');
    if (req.body !== undefined) { const parsed = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || JSON.stringify(parsed).length > 16384) throw new ApiError(400, 'Некорректный запрос.'); return parsed; }
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 16384) throw new ApiError(413, 'Слишком большой запрос.'); chunks.push(chunk); }
    try { const data = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error(); return data; }
    catch { throw new ApiError(400, 'Некорректный запрос.'); }
  }
  function rateLimit(req, path) {
    const key = `${req.socket.remoteAddress}:${path}`;
    const time = Date.now(); const entry = limits.get(key);
    if (!entry || time >= entry.until) { if (limits.size > 1000) limits.clear(); limits.set(key, { attempts: 1, until: time + 15 * 60000 }); }
    else if (++entry.attempts > 20) throw new ApiError(429, 'Слишком много попыток. Попробуйте через 15 минут.');
  }
  async function health(signal) {
    const results = await Promise.all([store.health(signal), players.health(signal)]);
    return results.every(value => value === true);
  }
  async function handle(req, res) {
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'GET' && path === '/api/health') {
        return serveHealth(res, releaseSha, health);
      }
      const token = cookie(req);
      const user = await store.sessionUser(token);
      if (req.method === 'GET' && path === '/api/state') return json(res, 200, await store.state(user));
      if (req.method === 'GET' && path === '/api/player') {
        if (!user) throw new ApiError(401, 'Войдите в аккаунт.');
        return json(res, 200, { profile: await players.find(user.id), accountId: user.id });
      }
      if (path.startsWith('/api/sparring')) {
        if(!user)throw new ApiError(401,'Войдите в аккаунт.');
        if(req.method==='GET' && path==='/api/sparring')return json(res,200,await sparring.state(user));
        const messages=path.match(/^\/api\/sparring\/conversations\/([a-f0-9-]{36})\/messages$/i);
        if(req.method==='GET'&&messages)return json(res,200,await sparring.messages(user,messages[1]));
      }
      if (req.method !== 'POST') throw new ApiError(404, 'Маршрут не найден.');
      const input = await body(req);
      if(path.startsWith('/api/sparring')) {
        if(input.expectedUserId!==user.id)throw new ApiError(409,'Аккаунт изменился. Войдите снова.');
        if(path==='/api/sparring/draft'){rateLimit(req,'sparring-draft');return json(res,200,await sparring.draft(user,input.text));}
        if(path==='/api/sparring/requests')return json(res,201,{request:await sparring.create(user,input)});
        const request=path.match(/^\/api\/sparring\/requests\/([a-f0-9-]{36})(\/close)?$/i);
        if(request)return json(res,200,{request:request[2]?await sparring.close(user,request[1]):await sparring.update(user,request[1],input)});
        if(path==='/api/sparring/conversations')return json(res,201,{conversation:await sparring.open(user,input.requestId)});
        const messages=path.match(/^\/api\/sparring\/conversations\/([a-f0-9-]{36})\/messages$/i);
        if(messages)return json(res,201,{message:await sparring.send(user,messages[1],input.text)});
      }
      if (path === '/api/player') {
        if (!user) throw new ApiError(401, 'Войдите в аккаунт.');
        if (input.expectedUserId !== user.id) throw new ApiError(409, 'Аккаунт изменился. Войдите снова.');
        if (input.consent !== true) throw new ApiError(400, 'Для добавления профиля нужно ваше согласие.');
        return json(res, 200, { profile: await players.create(user.id, input), accountId: user.id });
      }
      if (path === '/api/register' || path === '/api/login') {
        rateLimit(req, path);
        const account = path === '/api/register' ? await store.register(input.email, input.password) : await store.login(input.email, input.password, input.admin === true);
        // Rotate this browser's old session after a successful login; other browsers remain signed in.
        await store.logout(token);
        setCookie(req, res, await store.createSession(account));
        return json(res, path === '/api/register' ? 201 : 200, await store.state(account));
      }
      if (path === '/api/logout') { await store.logout(token); setCookie(req, res, null); return json(res, 200, await store.state(null)); }
      if ((path === '/api/bookings' || path.endsWith('/cancel')) && user && input.expectedUserId && input.expectedUserId !== user.id) throw new ApiError(409, 'Аккаунт изменился. Обновите страницу и повторите действие.');
      if (path === '/api/bookings') {
        const booking = await store.book(user, input);
        return json(res, 201, { ...await store.state(user), booking });
      }
      const match = path.match(/^\/api\/bookings\/([a-z0-9-]+)\/cancel$/i);
      if (match) { const booking = await store.cancel(user, match[1]); return json(res, 200, { ...await store.state(user), booking }); }
      throw new ApiError(404, 'Маршрут не найден.');
    } catch (error) {
      if (!(error instanceof ApiError)) console.error('PingSpace API:', error.message);
      if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : 'Ошибка сервера. Попробуйте ещё раз.' });
      else res.end();
    }
  }
  return { handle, health, close: store.close, store };
}
