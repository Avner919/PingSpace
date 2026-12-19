import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createApi} from './api.mjs';
const now=()=>new Date('2030-01-01T09:00:00Z');
const password='Sparring contract password!';
function repository(){
 const requests=new Map(), conversations=new Map(), messages=new Map();
 return {
  async ownRequests(id){return [...requests.values()].filter(r=>r.player_id===id);},
  async candidates(){return [...requests.values()];},
  async request(id){return requests.get(id)||null;},
  async insertRequest(row){requests.set(row.id,row);return row;},
  async updateRequest(id,playerId,patch){const old=requests.get(id);if(!old||old.player_id!==playerId||old.status!=='active')return null;const row={...old,...patch};requests.set(id,row);return row;},
  async conversations(id){return [...conversations.values()].filter(c=>[c.player_a,c.player_b].includes(id));},
  async conversation(id){return conversations.get(id)||null;},
  async openConversation(row){const old=[...conversations.values()].find(c=>c.player_a===row.player_a&&c.player_b===row.player_b);if(old)return old;conversations.set(row.id,row);return row;},
  async messages(id){return [...messages.values()].filter(m=>m.conversation_id===id);},
  async sendMessage(row){messages.set(row.id,row);return row;}
 };
}
async function fixture(t,clock=now,deepseek){
 const profiles=new Map();const repo=repository();
 const rows=repo.candidates;repo.candidates=async()=> (await rows()).map(r=>({...r,player:[...profiles.values()].find(p=>p.id===r.player_id)}));repo.player=async id=>[...profiles.values()].find(p=>p.id===id)||null;
 const players={find:async accountId=>profiles.get(accountId)||null};
 const api=createApi({dbPath:':memory:',now:clock,players,sparringRepository:repo,gemini:deepseek});
 const server=createServer((req,res)=>void api.handle(req,res));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 t.after(async()=>{await new Promise(r=>server.close(r));api.close();});
 function browser(){let cookie='';return {async call(path,input){const r=await fetch(base+path,{method:input===undefined?'GET':'POST',headers:{cookie,...(input===undefined?{}:{'Content-Type':'application/json','X-PingSpace-Client':'1',Origin:base})},body:input===undefined?undefined:JSON.stringify(input)});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:await r.json()};}};}
 async function player(name,rating=800){const b=browser();const registered=await b.call('/api/register',{email:name+'@example.test',password});b.user=registered.data.user;const p={id:crypto.randomUUID(),nickname:name,full_name:'Private Name',rating,account_id:b.user.id,birth_year:1990};profiles.set(b.user.id,p);b.profile=p;return b;}
 return {repo,browser,player,profiles};
}
const request={date:'2030-01-02',start:1140,duration:90,ratingMin:600,ratingMax:1000,comment:'  Вечерняя игра  ',consent:true};
test('an authenticated player publishes a normalized request owned by their profile',async t=>{
 const f=await fixture(t),a=await f.player('alice');const made=await a.call('/api/sparring/requests',{...request,expectedUserId:a.user.id,player_id:'forged',status:'closed'});
 assert.equal(made.status,201);assert.equal(made.data.request.player_id,a.profile.id);assert.equal(made.data.request.status,'active');assert.equal(made.data.request.start_at,'2030-01-02T16:00:00.000Z');assert.equal(made.data.request.end_at,'2030-01-02T17:30:00.000Z');assert.equal(made.data.request.comment,'Вечерняя игра');
 const state=await a.call('/api/sparring');assert.equal(state.status,200);assert.equal(state.data.requests.length,1);
});
test('guests cannot access sparring or publish a request',async t=>{
 const f=await fixture(t),guest=f.browser();assert.equal((await guest.call('/api/sparring')).status,401);assert.equal((await guest.call('/api/sparring/requests',request)).status,401);
});

async function publish(b,input={}){const result=await b.call('/api/sparring/requests',{...request,...input,expectedUserId:b.user.id});assert.equal(result.status,201,JSON.stringify(result.data));return result.data.request;}
test('request publication rejects missing consent, bad date, duration, ratings and oversized comments',async t=>{
 const f=await fixture(t),a=await f.player('alice');
 for(const invalid of [{consent:false},{date:'2030-02-30'},{date:'2029-12-31'},{date:'2030-02-01'},{start:1141},{duration:45},{ratingMin:1001,ratingMax:700},{ratingMax:1501},{ratingMin:true},{comment:'x'.repeat(281)}]){
  const result=await a.call('/api/sparring/requests',{...request,...invalid,expectedUserId:a.user.id});assert.equal(result.status,400,JSON.stringify(invalid));
 }
 assert.equal((await a.call('/api/sparring')).data.requests.length,0);
});
test('players without a profile see an actionable empty state and cannot publish',async t=>{
 const f=await fixture(t),a=f.browser();const reg=await a.call('/api/register',{email:'no-profile@example.test',password});
 const state=await a.call('/api/sparring');assert.equal(state.status,200);assert.equal(state.data.needsProfile,true);
 assert.equal((await a.call('/api/sparring/requests',{...request,expectedUserId:reg.data.user.id})).status,403);
});
test('only request owner can edit and close and stale browser writes are rejected',async t=>{
 const f=await fixture(t),a=await f.player('alice'),b=await f.player('bob');const row=await publish(a);
 assert.equal((await b.call('/api/sparring/requests/'+row.id,{...request,expectedUserId:b.user.id})).status,403);
 assert.equal((await a.call('/api/sparring/requests/'+row.id,{...request,expectedUserId:b.user.id})).status,409);
 const changed=await a.call('/api/sparring/requests/'+row.id,{...request,start:1200,expectedUserId:a.user.id});assert.equal(changed.status,200);assert.equal(changed.data.request.start_at,'2030-01-02T17:00:00.000Z');
 assert.equal((await b.call('/api/sparring/requests/'+row.id+'/close',{expectedUserId:b.user.id})).status,403);
 assert.equal((await a.call('/api/sparring/requests/'+row.id+'/close',{expectedUserId:a.user.id})).data.request.status,'closed');
 assert.equal((await a.call('/api/sparring/requests/'+row.id,{...request,expectedUserId:a.user.id})).status,409);
});
test('recommendations require matching active applications and expose only public player fields',async t=>{
 const f=await fixture(t),a=await f.player('alice'),b=await f.player('bob',850),c=await f.player('charlie',1100),d=await f.player('david',700);
 await publish(a);const rb=await publish(b);await publish(c);await publish(d,{start:1200});await f.player('no_request',800);
 const state=await a.call('/api/sparring');assert.equal(state.data.recommendations?.length,1);const match=state.data.recommendations[0];assert.equal(match.requestId,rb.id);assert.equal(match.nickname,'bob');assert.equal(match.rating,850);assert.ok(match.reasons.length>0);
 for(const privateValue of ['Private Name','example.test','birth_year','account_id','full_name'])assert.ok(!JSON.stringify(state.data.recommendations).includes(privateValue));
 await b.call('/api/sparring/requests/'+rb.id+'/close',{expectedUserId:b.user.id});assert.equal((await a.call('/api/sparring')).data.recommendations.length,0);
});
test('unknown ratings are allowed without bounds but never satisfy an explicit rating range',async t=>{
 const f=await fixture(t),a=await f.player('alice'),b=await f.player('bob',null);const ra=await publish(a,{ratingMin:null,ratingMax:null});await publish(b,{ratingMin:null,ratingMax:null});
 assert.equal((await a.call('/api/sparring')).data.recommendations?.length,1);
 await a.call('/api/sparring/requests/'+ra.id,{...request,expectedUserId:a.user.id});assert.equal((await a.call('/api/sparring')).data.recommendations.length,0);
});
test('recommendations deduplicate candidates and disappear after the scheduled start',async t=>{
 let current=now();const f=await fixture(t,()=>current),a=await f.player('alice'),b=await f.player('bob');
 await publish(a);await publish(b);await publish(a,{start:1200});await publish(b,{start:1200});assert.equal((await a.call('/api/sparring')).data.recommendations?.length,1);
 current=new Date('2030-01-03T09:00:00Z');assert.equal((await a.call('/api/sparring')).data.recommendations.length,0);
});
test('only recommended partners can start a private conversation and outsiders cannot read or send',async t=>{
 const f=await fixture(t),a=await f.player('alice'),b=await f.player('bob'),outsider=await f.player('outsider');await publish(a);const rb=await publish(b);
 assert.equal((await outsider.call('/api/sparring/conversations',{requestId:rb.id,expectedUserId:outsider.user.id})).status,403);
 const opened=await a.call('/api/sparring/conversations',{requestId:rb.id,expectedUserId:a.user.id});assert.equal(opened.status,201);const id=opened.data.conversation.id;
 assert.equal((await a.call('/api/sparring/conversations',{requestId:rb.id,expectedUserId:a.user.id})).data.conversation.id,id);
 const sent=await a.call('/api/sparring/conversations/'+id+'/messages',{text:'  Привет! Играем?  ',expectedUserId:a.user.id});assert.equal(sent.status,201);assert.equal(sent.data.message.body,'Привет! Играем?');
 const received=await b.call('/api/sparring/conversations/'+id+'/messages');assert.equal(received.status,200);assert.equal(received.data.messages[0].body,'Привет! Играем?');
 assert.equal((await outsider.call('/api/sparring/conversations/'+id+'/messages')).status,403);
 assert.equal((await outsider.call('/api/sparring/conversations/'+id+'/messages',{text:'attack',expectedUserId:outsider.user.id})).status,403);
 assert.equal((await a.call('/api/sparring/conversations/'+id+'/messages',{text:' ',expectedUserId:a.user.id})).status,400);
 assert.equal((await a.call('/api/sparring/conversations/'+id+'/messages',{text:'x'.repeat(2001),expectedUserId:a.user.id})).status,400);
 assert.equal((await outsider.call('/api/sparring')).data.conversations.length,0);
});

function deepseekResponse(value){return {key:'test-key',fetchImpl:async(url,options)=>{
 assert.equal(url,'https://api.deepseek.com/chat/completions');
 assert.equal(new URL(url).searchParams.has('key'),false);
 assert.equal(options.headers.Authorization,'Bearer test-key');
 assert.equal(options.method,'POST');
 assert.equal(options.headers['Content-Type'],'application/json');
 assert.ok(!options.body.includes('Private Name'));assert.ok(!options.body.includes('example.test'));assert.ok(options.body.includes('2030-01-01'));
 const body=JSON.parse(options.body);
 assert.equal(body.model,'deepseek-flash');
 assert.equal(body.stream,false);
 assert.deepEqual(body.response_format,{type:'json_object'});
 assert.deepEqual(body.thinking,{type:'disabled'});
 assert.deepEqual(body.messages.map(m=>m.role),['system','user']);
 return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});}};}
test('DeepSeek draft extracts only validated conditions and never publishes automatically',async t=>{
 const f=await fixture(t,now,deepseekResponse({date:'2030-01-02',start:1140,duration:90,ratingMin:700,ratingMax:1000,player_id:'forged'})),a=await f.player('alice');
 const result=await a.call('/api/sparring/draft',{text:'Завтра в 19:00 полтора часа, рейтинг 700–1000',expectedUserId:a.user.id});assert.equal(result.status,200);assert.equal(result.data.draft.date,'2030-01-02');assert.equal(result.data.draft.start,1140);assert.equal(result.data.draft.player_id,undefined);assert.deepEqual(result.data.questions,[]);assert.equal((await a.call('/api/sparring')).data.requests.length,0);
});
test('ambiguous DeepSeek draft asks for missing fields without inventing a date or start',async t=>{
 const f=await fixture(t,now,deepseekResponse({date:null,start:null,duration:60,ratingMin:null,ratingMax:null})),a=await f.player('alice');const result=await a.call('/api/sparring/draft',{text:'Час игры с партнёром',expectedUserId:a.user.id});assert.equal(result.status,200);assert.equal(result.data.draft.date,null);assert.equal(result.data.draft.start,null);assert.ok(result.data.questions.length>=2);
});
test('malformed DeepSeek conditions are rejected and manual requests still work during provider failure',async t=>{
 const f=await fixture(t,now,deepseekResponse({date:'2030-01-02',start:1140,duration:90,ratingMin:1700,ratingMax:null})),a=await f.player('alice');
 assert.equal((await a.call('/api/sparring/draft',{text:'Игра завтра',expectedUserId:a.user.id})).status,502);await publish(a);assert.equal((await a.call('/api/sparring')).data.requests.length,1);
});
test('DeepSeek transport errors return a safe retryable error without leaking upstream details',async t=>{
 const f=await fixture(t,now,{key:'test',fetchImpl:async()=>{throw Error('private upstream credentials');}}),a=await f.player('alice');const result=await a.call('/api/sparring/draft',{text:'Игра завтра',expectedUserId:a.user.id});assert.equal(result.status,503);assert.ok(!JSON.stringify(result.data).includes('private'));assert.equal((await a.call('/api/sparring')).data.requests.length,0);
});

test('DeepSeek failure leaves manual publication, chat and booking available in one session',async t=>{
 let calls=0;
 const f=await fixture(t,now,{key:'test',fetchImpl:async()=>{calls++;throw Error('offline');}});
 const a=await f.player('alice'),b=await f.player('bob');
 const expectedUserId=a.user.id;
 const result=await a.call('/api/sparring/draft',{text:'Игра завтра',expectedUserId});
 assert.equal(result.status,503);
 assert.equal(result.data.error,'DeepSeek временно недоступен. Попробуйте позже или заполните форму вручную.');
 await publish(a);
 const partner=await publish(b);
 const opened=await a.call('/api/sparring/conversations',{requestId:partner.id,expectedUserId});
 assert.equal(opened.status,201);
 const path='/api/sparring/conversations/'+opened.data.conversation.id+'/messages';
 assert.equal((await a.call(path,{text:'Играем?',expectedUserId})).status,201);
 const received=await b.call(path);
 assert.equal(received.status,200);
 assert.equal(received.data.messages[0].body,'Играем?');
 const booked=await a.call('/api/bookings',{date:'2030-01-02',tables:[1],start:1140,duration:90,expectedUserId});
 assert.equal(booked.status,201);
 assert.deepEqual(booked.data.booking.tables,[1]);
 assert.equal(calls,1);
});

for(const [reason,content] of [
 ['stop','   '],
 ['length',JSON.stringify({date:'2030-01-02',start:1140,duration:90,ratingMin:null,ratingMax:null})]
])test('DeepSeek rejects '+(reason==='stop'?'blank content at stop':'valid JSON at length'),async t=>{
 const f=await fixture(t,now,{key:'test',fetchImpl:async()=>Response.json({choices:[{finish_reason:reason,message:{content}}]})});
 const a=await f.player('alice');
 const result=await a.call('/api/sparring/draft',{text:'Игра завтра',expectedUserId:a.user.id});
 assert.equal(result.status,502);
 assert.deepEqual(result.data,{error:'Помощник не смог разобрать запрос. Уточните пожелания или заполните форму вручную.'});
 assert.equal((await a.call('/api/sparring')).data.requests.length,0);
});

test('missing DeepSeek key skips the network and leaves manual publication available',async t=>{
 let calls=0;
 const f=await fixture(t,now,{key:'',fetchImpl:async()=>{calls++;throw Error('unexpected network call');}});
 const a=await f.player('alice');
 const result=await a.call('/api/sparring/draft',{text:'Игра завтра',expectedUserId:a.user.id});
 assert.equal(result.status,503);
 assert.equal(result.data.error,'DeepSeek временно недоступен. Попробуйте позже или заполните форму вручную.');
 await publish(a);
 assert.equal((await a.call('/api/sparring')).data.requests.length,1);
 assert.equal(calls,0);
});

test('closing an already closed request returns the same closed request',async t=>{
 const f=await fixture(t),a=await f.player('alice');const row=await publish(a);
 const first=await a.call('/api/sparring/requests/'+row.id+'/close',{expectedUserId:a.user.id});
 const again=await a.call('/api/sparring/requests/'+row.id+'/close',{expectedUserId:a.user.id});
 assert.equal(again.status,200);assert.deepEqual(again.data.request,first.data.request);
 assert.equal((await a.call('/api/sparring')).data.requests.length,1);
});
test('concurrent close attempts all return the closed request',async t=>{
 const f=await fixture(t),a=await f.player('alice');const row=await publish(a);
 const read=f.repo.request;let count=0,release;
 const allRead=new Promise(resolve=>{release=resolve;});
 // Force all callers to read active before any can update it.
 f.repo.request=async id=>{const snapshot=await read(id);if(snapshot?.status==='active'){if(++count===3)release();await allRead;}return snapshot;};
 const results=await Promise.all(Array.from({length:3},()=>a.call('/api/sparring/requests/'+row.id+'/close',{expectedUserId:a.user.id})));
 for(const result of results){assert.equal(result.status,200);assert.equal(result.data.request?.id,row.id);assert.equal(result.data.request.status,'closed');}
});

test('a late Moscow request preserves the next-day end in UTC',async t=>{
 const f=await fixture(t),a=await f.player('alice');
 const row=await publish(a,{date:'2030-01-02',start:1410,duration:240});
 assert.equal(row.start_at,'2030-01-02T20:30:00.000Z');
 assert.equal(row.end_at,'2030-01-03T00:30:00.000Z');
});
test('Moscow midnight changes the available dates independently of the UTC day',async t=>{
 const f=await fixture(t,()=>new Date('2030-01-01T21:10:00Z')),a=await f.player('alice');
 const row=await publish(a,{date:'2030-01-02',start:30,duration:60});
 assert.equal(row.start_at,'2030-01-01T21:30:00.000Z');
 assert.equal((await a.call('/api/sparring/requests',{...request,date:'2030-01-01',start:1410,expectedUserId:a.user.id})).status,400);
});
test('empty candidate results never invent partners',async t=>{
 const f=await fixture(t),a=await f.player('alice');await publish(a);
 assert.deepEqual((await a.call('/api/sparring')).data.recommendations,[]);
});
