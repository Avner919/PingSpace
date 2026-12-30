import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir,unlink} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createServer} from 'node:http';
import {createApi} from '../server/api.mjs';
import {createPostgresStore} from '../server/postgres-store.mjs';
import {databaseUrl} from '../server/runtime-store.mjs';
import {playerConfig,createPlayersStore} from '../server/players-store.mjs';
import {createSparringRepository} from '../server/sparring-store.mjs';
import {dayList} from '../src/booking.mjs';
import {Pool} from '@neondatabase/serverless';
const config=await playerConfig(),connectionString=await databaseUrl();
const fixtureFile=resolve('.artifacts/sparring-qa.json');
const keep=process.argv.includes('--keep-fixtures'),cleanupOnly=process.argv.includes('--cleanup');
async function rest(table,path,options={}){const r=await fetch(new URL('/rest/v1/'+table+path,config.url),{...options,headers:{apikey:config.key,...(config.key.startsWith('eyJ')?{Authorization:'Bearer '+config.key}:{}),'Content-Type':'application/json',...options.headers},signal:AbortSignal.timeout(15000)});assert.ok(r.ok,'Supabase '+table+' status '+r.status);return r;}
async function cleanup(fixture){const pool=new Pool({connectionString});let failed=false;for(const account of fixture.accounts){if(!account.id)continue;assert.equal(account.email,'qa-sparring-'+fixture.marker+'-'+account.index+'@example.test');try{await rest('players','?account_id=eq.'+account.id+'&nickname=eq.'+account.nickname,{method:'DELETE'});await pool.query('DELETE FROM users WHERE id=$1 AND email=$2',[account.id,account.email]);}catch{failed=true;}}await pool.end();if(failed)throw Error('QA cleanup failed; retry --cleanup');await unlink(fixtureFile).catch(e=>{if(e.code!=='ENOENT')throw e;});console.log('QA accounts, requests, conversations and messages cleaned.');}
if(cleanupOnly){const fixture=JSON.parse(await readFile(fixtureFile,'utf8'));await cleanup(fixture);process.exit(0);}
await mkdir(resolve('.artifacts'),{recursive:true});
const fixture={marker:crypto.randomUUID(),accounts:[],date:dayList()[1].key};
// Only the process that reserves the file may enter the cleanup block.
try{
 await writeFile(fixtureFile,JSON.stringify(fixture),{flag:'wx',mode:0o600});
}catch(error){
 if(error.code==='EEXIST')throw Error('QA fixtures already exist. Wait for the run to finish and verify ownership and the target environment before using --cleanup.');
 throw error;
}
let store,server,passed=false;
try{
 await rest('sparring_requests','?select=id&limit=0');
 store=await createPostgresStore({connectionString});
 const api=createApi({store,players:createPlayersStore(config),sparringRepository:createSparringRepository(config)});
 server=createServer((req,res)=>void api.handle(req,res));await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});const base='http://127.0.0.1:'+server.address().port;
 function browser(){let cookie='';return{async call(path,input){const response=await fetch(base+path,{method:input===undefined?'GET':'POST',headers:{cookie,...(input===undefined?{}:{'Content-Type':'application/json','X-PingSpace-Client':'1',Origin:base})},body:input===undefined?undefined:JSON.stringify(input)});const set=response.headers.get('set-cookie');if(set)cookie=set.split(';')[0];return{status:response.status,data:await response.json()};}};}
 const actors=[];
 for(let i=0;i<3;i++){
  const b=browser(),entry={index:i,email:'qa-sparring-'+fixture.marker+'-'+i+'@example.test',password:crypto.randomUUID()+crypto.randomUUID(),nickname:'qa_sp_'+fixture.marker.slice(0,8)+'_'+i};fixture.accounts.push(entry);
  const reg=await b.call('/api/register',entry);assert.equal(reg.status,201);entry.id=reg.data.user.id;await writeFile(fixtureFile,JSON.stringify(fixture));
  const profile=await b.call('/api/player',{expectedUserId:entry.id,consent:true,nickname:entry.nickname,fullName:'Тестовый игрок',rating:800+i*50,birthYear:1990});assert.equal(profile.status,200,JSON.stringify(profile.data));entry.profileId=profile.data.profile.id;await writeFile(fixtureFile,JSON.stringify(fixture));actors.push(b);
 }
 const [a,b,c]=actors,[aa,bb,cc]=fixture.accounts;const input={date:fixture.date,start:1140,duration:90,ratingMin:700,ratingMax:1000,comment:'QA integration test',consent:true};
 const ar=await a.call('/api/sparring/requests',{...input,expectedUserId:aa.id});assert.equal(ar.status,201,JSON.stringify(ar.data));
 const br=await b.call('/api/sparring/requests',{...input,expectedUserId:bb.id});assert.equal(br.status,201,JSON.stringify(br.data));
 assert.equal((await a.call('/api/sparring/requests',{...input,expectedUserId:aa.id})).status,409);
 assert.equal((await c.call('/api/sparring/requests/'+ar.data.request.id,{...input,expectedUserId:cc.id})).status,403);
 assert.equal((await a.call('/api/sparring/requests/'+ar.data.request.id,{...input,comment:'Updated QA comment',expectedUserId:aa.id})).status,200);
 const matches=(await a.call('/api/sparring')).data;assert.ok(matches.recommendations.some(m=>m.playerId===bb.profileId));assert.ok(!JSON.stringify(matches.recommendations).includes('full_name'));
 const chat=await a.call('/api/sparring/conversations',{requestId:br.data.request.id,expectedUserId:aa.id});assert.equal(chat.status,201,JSON.stringify(chat.data));const conversation=chat.data.conversation.id;
 assert.equal((await a.call('/api/sparring/conversations',{requestId:br.data.request.id,expectedUserId:aa.id})).data.conversation.id,conversation);
 assert.equal((await a.call('/api/sparring/conversations/'+conversation+'/messages',{text:'Привет! Это проверка переписки.',expectedUserId:aa.id})).status,201);
 const received=await b.call('/api/sparring/conversations/'+conversation+'/messages');assert.equal(received.status,200);assert.equal(received.data.messages.at(-1).body,'Привет! Это проверка переписки.');
 assert.equal((await c.call('/api/sparring/conversations/'+conversation+'/messages')).status,403);
 assert.equal((await c.call('/api/sparring/conversations/'+conversation+'/messages',{text:'Blocked',expectedUserId:cc.id})).status,403);
 assert.equal((await b.call('/api/sparring/requests/'+br.data.request.id+'/close',{expectedUserId:bb.id})).data.request.status,'closed');
 assert.ok(!(await a.call('/api/sparring')).data.recommendations.some(m=>m.playerId===bb.profileId));
 const rawMessages=await(await rest('sparring_messages','?conversation_id=eq.'+conversation+'&select=body')).json();assert.equal(rawMessages.length,1);
 if(keep){const again=await b.call('/api/sparring/requests',{...input,expectedUserId:bb.id});assert.equal(again.status,201);fixture.conversationId=conversation;await writeFile(fixtureFile,JSON.stringify(fixture));}
 passed=true;console.log('PASS: real Neon sessions + Supabase requests, recommendations, idempotent chat, messages, privacy and closure.');
}finally{if(server)await new Promise(r=>server.close(r));if(store)await store.close();if(!keep||!passed)await cleanup(fixture);else console.log('Temporary QA fixtures retained for browser check; run --cleanup afterward.');}
