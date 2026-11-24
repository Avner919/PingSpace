import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlayersStore,validatePlayer,CONSENT_VERSION} from './players-store.mjs';
const input={consent:true,nickname:'  test_nick  ',fullName:' Test Name ',rating:'0',birthYear:'2000'};
test('profile fields validate ratings, unknown values, names, dates and consent',()=>{
 const v=validatePlayer(input);assert.equal(v.nickname,'test_nick');assert.equal(v.rating,0);
 assert.equal(validatePlayer({...input,rating:1500}).rating,1500);
 assert.equal(validatePlayer({...input,rating:'',birthYear:''}).rating,null);
 for(const rating of [-1,1501,2.5,'1.5',true,{},' '])assert.throws(()=>validatePlayer({...input,rating}));
 for(const consent of [false,'true',undefined])assert.throws(()=>validatePlayer({...input,consent}));
 assert.throws(()=>validatePlayer({...input,nickname:' '}));assert.throws(()=>validatePlayer({...input,fullName:' '}));
 assert.throws(()=>validatePlayer({...input,birthYear:'3000'}));
});
test('existing account profile is returned without insertion or reassignment',async()=>{
 let calls=0;const p={id:'profile',nickname:'existing'};
 const s=createPlayersStore({url:'https://example.test',key:'secret',fetchImpl:async(url,options)=>{calls++;assert.equal(options.method,undefined);assert.ok(String(url).includes('account_id=eq.account-one'));return Response.json([p]);}});
 const found=await s.create('account-one',input);assert.equal(found.id,p.id);assert.equal(found.nickname,p.nickname);assert.equal(calls,1);
});
test('new profile records consent and null visit, ignores untrusted account and visit fields',async()=>{
 const bodies=[];let calls=0;
 const s=createPlayersStore({url:'https://example.test',key:'secret',now:()=>new Date('2026-11-21T10:00:00Z'),fetchImpl:async(url,options)=>{calls++;if(!options.method)return Response.json([]);bodies.push(JSON.parse(options.body));assert.ok(String(url).includes('on_conflict=account_id'));return Response.json([{id:'created'}]);}});
 assert.equal((await s.create('real-account',{...input,account_id:'victim',last_visit_at:'2099-01-01',id:'victim'})).id,'created');
 assert.equal(calls,2);assert.equal(bodies[0].account_id,'real-account');assert.equal(bodies[0].id,undefined);assert.equal(bodies[0].last_visit_at,undefined);assert.equal(bodies[0].consent_version,CONSENT_VERSION);assert.equal(bodies[0].consent_given_at,'2026-11-21T10:00:00.000Z');
});
test('concurrent account creation resolves existing row and nickname conflicts are safe',async()=>{
 let n=0;const s=createPlayersStore({url:'https://example.test',key:'secret',fetchImpl:async()=>Response.json(++n<3?[]:[{id:'winner'}])});
 assert.equal((await s.create('account',input)).id,'winner');
 const duplicate=createPlayersStore({url:'https://example.test',key:'secret',fetchImpl:async(url,options)=>options.method?Response.json({code:'23505'},{status:409}):Response.json([])});
 await assert.rejects(()=>duplicate.create('account',input),e=>e.status===409);
});
test('missing server configuration and network errors return safe service errors',async()=>{
 await assert.rejects(()=>createPlayersStore().find('account'),e=>e.status===503);
 const s=createPlayersStore({url:'https://example.test',key:'secret',fetchImpl:async()=>{throw Error('secret connection data');}});
 await assert.rejects(()=>s.find('account'),e=>e.status===503&&!e.message.includes('secret'));
});
