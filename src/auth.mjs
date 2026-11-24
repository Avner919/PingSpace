async function request(path, input) {
  let response;
  try {
    response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...(input === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-PingSpace-Client': '1' }, body: JSON.stringify(input) }) });
  } catch { throw new Error('Нет связи с сервером. Проверьте, что сервер PingSpace запущен.'); }
  let data;
  try { data = await response.json(); }
  catch { throw new Error('API недоступен. Перезапустите сервер командой npm run dev.'); }
  if (!response.ok) throw new Error(data.error || 'Не удалось выполнить запрос.');
  return data;
}
export const getState = () => request('/api/state');
export const register = (email, password) => request('/api/register', { email, password });
export const signIn = (email, password, admin = false) => request('/api/login', { email, password, admin });
export const signOut = () => request('/api/logout', {});
export const createBooking = input => request('/api/bookings', input);
export const removeBooking = (id, expectedUserId) => request(`/api/bookings/${encodeURIComponent(id)}/cancel`, { expectedUserId });

export const getPlayer = () => request('/api/player');
export const savePlayer = input => request('/api/player', input);

export const getSparring = () => request('/api/sparring');
export const publishSparring = input => request('/api/sparring/requests',input);
export const editSparring = (id,input) => request('/api/sparring/requests/'+encodeURIComponent(id),input);
export const closeSparring = (id,expectedUserId) => request('/api/sparring/requests/'+encodeURIComponent(id)+'/close',{expectedUserId});
export const draftSparring = (text,expectedUserId) => request('/api/sparring/draft',{text,expectedUserId});
export const openSparringChat = (requestId,expectedUserId) => request('/api/sparring/conversations',{requestId,expectedUserId});
export const getSparringMessages = id => request('/api/sparring/conversations/'+encodeURIComponent(id)+'/messages');
export const sendSparringMessage = (id,text,expectedUserId) => request('/api/sparring/conversations/'+encodeURIComponent(id)+'/messages',{text,expectedUserId});
