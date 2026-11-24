import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createGeminiParser} from '../server/gemini.mjs';
const examples=JSON.parse(await readFile(new URL('../tests/fixtures/sparring-ai-cases.json',import.meta.url),'utf8'));
const results=[];
for(const example of examples){
 const parse=createGeminiParser({now:()=>new Date(example.now)});
 let entry={id:example.id,passed:false};
 for(let attempt=1;attempt<=2;attempt++){
  try{
   const result=await parse(example.text,example.rating);
   assert.deepEqual(result.draft,example.draft);
   assert.equal(result.questions.length,['date','start','duration'].filter(k=>example.draft[k]===null).length);
   entry={id:example.id,passed:true,attempts:attempt,...(attempt>1?{transientStatus:503}:{})};break;
  }catch(error){entry={...entry,status:error.status||'mismatch',actual:error.actual,attempts:attempt};if(error.status!==503)break;}
 }
 results.push(entry);console.log((entry.passed?'PASS ':'FAIL ')+entry.id);
}
await mkdir('.artifacts',{recursive:true});
await writeFile('.artifacts/gemini-evaluation.json',JSON.stringify({checkedAt:new Date().toISOString(),results},null,2));
if(results.some(r=>!r.passed))process.exitCode=1;
console.log(results.filter(r=>r.passed).length+'/'+results.length+' real Gemini cases passed');
