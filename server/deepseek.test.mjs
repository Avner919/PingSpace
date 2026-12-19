import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createDeepSeekParser} from './deepseek.mjs';
const cases=JSON.parse(await readFile(new URL('../tests/fixtures/sparring-ai-cases.json',import.meta.url),'utf8'));
function parser(raw,now='2030-01-01T09:00:00Z'){
 return createDeepSeekParser({key:'test-only',now:()=>new Date(now),fetchImpl:async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(raw)}}]})});
}
// The transport supplies structured responses: these tests exercise normalization,
// not DeepSeek's ability to understand Russian. The live corpus tests that separately.
for(const example of cases)test('AI response validation: '+example.id,async()=>{
 const result=await parser({...example.draft,account_id:'forged'},example.now)(example.text,example.rating);
 assert.deepEqual(result.draft,example.draft);
 assert.equal(result.questions.length,['date','start','duration'].filter(k=>example.draft[k]===null).length);
});
const valid={date:'2030-01-02',start:1140,duration:60,ratingMin:null,ratingMax:null};
for(const [label,patch] of [
 ['impossible calendar date',{date:'2030-02-30'}],['outside horizon',{date:'2030-01-15'}],
 ['past Moscow start',{date:'2030-01-01',start:720}],['unaligned time',{start:1141}],
 ['out-of-day time',{start:1440}],['fractional duration',{duration:60.5}],
 ['boolean rating',{ratingMin:true}],['inverted range',{ratingMin:1000,ratingMax:700}],
 ['missing required field',{duration:undefined}]
])test('AI rejects '+label,async()=>{
 await assert.rejects(()=>parser({...valid,...patch})('Условия игры',null),error=>error.status===502);
});
test('AI rejects a UTC-today date that is already yesterday in Moscow',async()=>{
 await assert.rejects(()=>parser({...valid,date:'2030-01-01',start:1410},'2030-01-01T21:10:00Z')('Сегодня вечером',800),error=>error.status===502);
});
test('non-JSON provider content returns a safe error',async()=>{
 const parse=createDeepSeekParser({key:'test',fetchImpl:async()=>Response.json({choices:[{finish_reason:'stop',message:{content:'<private upstream error>'}}]})});
 await assert.rejects(()=>parse('Завтра',800),error=>error.status===502&&!error.message.includes('private'));
});
test('provider throttling preserves the manual-form fallback',async()=>{
 const parse=createDeepSeekParser({key:'test',fetchImpl:async()=>Response.json({private:'credentials'},{status:429})});
 await assert.rejects(()=>parse('Завтра',800),error=>error.status===503&&!error.message.includes('credentials'));
});

test('provider failures produce a safe server diagnostic without upstream secrets',async t=>{
 const diagnostics=[];t.mock.method(console,'warn',(...args)=>diagnostics.push(args));
 const parse=createDeepSeekParser({key:'private-key',fetchImpl:async()=>Response.json({error:{status:'PERMISSION_DENIED',message:'private-key private prompt'}},{status:403})});
 await assert.rejects(()=>parse('private prompt',800),error=>error.status===503&&!error.message.includes('private'));
 assert.deepEqual(diagnostics,[['DeepSeek request failed',{httpStatus:403,providerStatus:'PERMISSION_DENIED'}]]);
});
