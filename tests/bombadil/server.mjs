import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {extname} from 'node:path';

const dist = new URL('../../dist/', import.meta.url);
const types = {
  '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.png': 'image/png',
};

// Use the same synthetic HTTP responses as the two sparring Playwright specs.
const account = {user:{id:'account-alice', email:'alice@example.test', role:'player'}, users:[], bookings:[], availability:[]};
const conversations = [
  {id:'bob-thread', peer:{id:'player-bob', nickname:'bob', rating:850}, createdAt:'2026-11-23T12:00:00Z'},
  {id:'charlie-thread', peer:{id:'player-charlie', nickname:'charlie', rating:900}, createdAt:'2026-11-23T12:00:00Z'},
];
const messages = {
  'bob-thread': [{id:'b1', sender_id:'player-bob', body:'Привет от Боба', created_at:'2026-11-23T12:00:00Z'}],
  'charlie-thread': [{id:'c1', sender_id:'player-charlie', body:'Привет от Чарли', created_at:'2026-11-23T12:00:00Z'}],
};
// Synthetic send confirmations for the two dialogs offered in chat; Bob's is the existing Playwright response.
const replies = {
  'bob-thread': {id:'b2', sender_id:'player-alice', body:'Сообщение Бобу', created_at:'2026-11-23T12:01:00Z'},
  'charlie-thread': {id:'c2', sender_id:'player-alice', body:'Сообщение Чарли', created_at:'2026-11-23T12:01:00Z'},
};
const draft = {
  draft:{date:null, start:null, duration:60, ratingMin:null, ratingMax:null},
  questions:['На какую дату ищем партнёра?', 'Во сколько хотите начать?'],
};

// Run inside the served page. Use React's own handlers and wait for rendered
// responses before acknowledging that the selected area was reached.
function openArea(area) {
  function button(name) {
    return [...document.querySelectorAll('button:enabled')].find(el => el.textContent.trim() === name);
  }
  function waitFor(find) {
    return new Promise(resolve => {
      const observer = new MutationObserver(check);
      function check() {
        const element = find();
        if (element) {
          observer.disconnect();
          resolve(element);
        }
      }
      observer.observe(document.body, {subtree:true, childList:true, attributes:true, characterData:true});
      check();
    });
  }
  async function open() {
    (await waitFor(() => button('Найти партнёра'))).click();
    if (area === 'chat') {
      (await waitFor(() => document.querySelector('#tab-messages'))).click();
      (await waitFor(() => button('bob'))).click();
      await waitFor(() => document.querySelector('[role="log"]')?.textContent.includes('Привет от Боба'));
    } else {
      const input = await waitFor(() => document.querySelector('#sparring-wish:enabled'));
      // React tracks direct assignments, so use the native setter before dispatching input.
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'Вечером на час');
      input.dispatchEvent(new Event('input', {bubbles:true}));
      (await waitFor(() => button('Подобрать условия с AI'))).click();
      await waitFor(() => document.querySelector('.sparring-questions')?.textContent.includes('На какую дату'));
    }
    await fetch('/__ready', {method:'POST'});
  }
  void open();
}

export async function startServer(area) {
  if (area !== 'chat' && area !== 'ai') throw new Error('Unsupported Bombadil area');
  const chat = area === 'chat';
  const state = {
    needsProfile:false, profile:{id:'player-alice', nickname:'alice', rating:chat ? 800 : null},
    requests:[], recommendations:[], conversations:chat ? conversations : [],
  };
  const page = (await readFile(new URL('index.html', dist), 'utf8'))
    .replace('</body>', '<script src="/__open.js"></script></body>');
  let reached = false;
  const server = createServer(async (req, res) => {
    req.resume();
    function send(status, type, body) {
      res.writeHead(status, {'Content-Type':type, 'Cache-Control':'no-store'});
      res.end(body);
    }
    const json = (data, status = 200) => send(status, 'application/json', JSON.stringify(data));
    const path = req.url.split('?')[0];
    if (req.method === 'POST') {
      if (path === '/__ready') {
        reached = true;
        return send(204, 'text/plain');
      }
      if (!chat && path === '/api/sparring/draft') return json(draft);
      if (!chat && path === '/api/sparring/requests') {
        const request = {id:'request-alice', player_id:state.profile.id, status:'active',
          start_at:'2099-01-02T16:00:00Z', end_at:'2099-01-02T17:00:00Z', duration:60,
          rating_min:null, rating_max:null, comment:'', created_at:'2026-11-24T12:00:00Z',
          updated_at:'2026-11-24T12:00:00Z'};
        state.requests = [request];
        return json({request}, 201);
      }
      const messageRoute = chat &&
        path.match(/^\/api\/sparring\/conversations\/([^/]+)\/messages$/);
      if (messageRoute) {
        const id = messageRoute[1];
        if (state.conversations.some(conversation => conversation.id === id) && replies[id]) {
          return json({message:replies[id]}, 201);
        }
      }
    }
    if (req.method === 'GET') {
      if (path === '/') return send(200, 'text/html; charset=utf-8', page);
      if (path === '/__open.js') return send(200, 'text/javascript; charset=utf-8', `(${openArea})(${JSON.stringify(area)})`);
      if (path === '/api/state') return json(account);
      if (path === '/api/sparring') return json(state);
      const thread = path.match(/^\/api\/sparring\/conversations\/(bob-thread|charlie-thread)\/messages$/);
      if (chat && thread) return json({playerId:state.profile.id, messages:messages[thread[1]]});
      const type = types[extname(path)];
      if (type && /^\/(?:favicon\.svg|(?:assets|images|fonts)\/[\w.-]+)$/.test(path)) {
        try {
          return send(200, type, await readFile(new URL(path.slice(1), dist)));
        } catch {
          return send(404, 'text/plain', 'Missing asset');
        }
      }
    }
    return json({error:'Unsupported local route'}, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url:`http://127.0.0.1:${server.address().port}/`,
    ready:() => reached,
    close:() => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}
