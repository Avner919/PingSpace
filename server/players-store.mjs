import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { ApiError } from './store.mjs';
export const CONSENT_VERSION = 'players-v1';
const fields = 'id,nickname,full_name,rating,birth_year,last_visit_at,created_at,updated_at';
export function validatePlayer(input, now = new Date()) {
  if (input.consent !== true) throw new ApiError(400, 'Для добавления профиля нужно ваше согласие.');
  const nickname = typeof input.nickname === 'string' ? input.nickname.trim() : '';
  const full_name = typeof input.fullName === 'string' ? input.fullName.trim() : '';
  if (nickname.length < 2 || nickname.length > 32) throw new ApiError(400, 'Никнейм должен содержать от 2 до 32 символов.');
  if (!full_name || full_name.length > 150) throw new ApiError(400, 'Укажите имя и фамилию, до 150 символов.');
  function optionalInteger(value, min, max, message) {
    if (value === '' || value === undefined || value === null) return null;
    if (!['string','number'].includes(typeof value) || (typeof value === 'string' && !/^\d+$/.test(value)) || !Number.isInteger(Number(value)) || Number(value) < min || Number(value) > max) throw new ApiError(400, message);
    return Number(value);
  }
  return { nickname, full_name,
    rating: optionalInteger(input.rating, 0, 1500, 'Рейтинг должен быть целым числом от 0 до 1500.'),
    birth_year: optionalInteger(input.birthYear, 1900, Number(new Intl.DateTimeFormat('en', {year:'numeric',timeZone:'Europe/Moscow'}).format(now)), 'Укажите корректный год рождения.') };
}
export async function playerConfig({env = process.env, cwd = process.cwd()} = {}) {
  const config = { ...env };
  for (const name of ['.env.local', '.env.vercel.local']) {
    try {
      const parsed = parseEnv(await readFile(resolve(cwd,name),'utf8'));
      for (const key of ['SUPABASE_URL','SUPABASE_SECRET_KEY','SUPABASE_SERVICE_ROLE_KEY']) if (!config[key] && parsed[key]) config[key] = parsed[key];
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return {url:config.SUPABASE_URL, key:config.SUPABASE_SECRET_KEY || config.SUPABASE_SERVICE_ROLE_KEY};
}
export function createPlayersStore({url, key, fetchImpl = fetch, now = () => new Date()} = {}) {
  async function request(path, options = {}) {
    if (!url || !key) throw new ApiError(503, 'База игроков пока не подключена. Бронирование доступно, профиль можно добавить позже.');
    let response;
    try {
      response = await fetchImpl(new URL('/rest/v1/players' + path, url), { ...options, signal:options.signal ?? AbortSignal.timeout(8000), headers:{apikey:key,...(key.startsWith('eyJ')?{Authorization:'Bearer '+key}:{}),'Content-Type':'application/json',...options.headers} });
    } catch { throw new ApiError(503, 'База игроков временно недоступна. Попробуйте позже.'); }
    let data; try { data = await response.json(); } catch { throw new ApiError(503, 'База игроков временно недоступна.'); }
    if (!response.ok) {
      if (response.status === 409 && data.code === '23505') throw new ApiError(409, 'Этот никнейм уже занят. Выберите другой.');
      throw new ApiError(503, 'Не удалось обратиться к базе игроков. Попробуйте позже.');
    }
    return data;
  }
  return {
    async health(signal) {
      const rows = await request('?select=id&limit=0', { signal, redirect: 'error', cache: 'no-store' });
      return Array.isArray(rows) && rows.length === 0;
    },
    async find(accountId) { const rows = await request('?account_id=eq.' + encodeURIComponent(accountId) + '&select=' + fields + '&limit=1'); return rows[0] || null; },
    async create(accountId, input) {
      const values = validatePlayer(input, now());
      // Check the authenticated account, never claim another player's nickname.
      const existing = await this.find(accountId);
      if (existing) return existing;
      const rows = await request('?on_conflict=account_id&select=' + fields, {method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=representation'},body:JSON.stringify({...values,account_id:accountId,consent_given_at:now().toISOString(),consent_version:CONSENT_VERSION})});
      const profile = rows[0] || await this.find(accountId);
      if (!profile) throw new ApiError(503, 'Не удалось сохранить профиль. Попробуйте позже.');
      return profile;
    }
  };
}
