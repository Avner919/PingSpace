import assert from 'node:assert/strict';
import {access,readFile,mkdir,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {chromium,expect} from '@playwright/test';
const base=process.env.PINGSPACE_TEST_URL||'http://127.0.0.1:5180';
const errors=[],checks=[];let browser,fixturesCreated=false;
function fixtures(...args){execFileSync(process.execPath,['scripts/check-sparring-live.mjs',...args],{stdio:'ignore',windowsHide:true});}
const fixtureFile='.artifacts/sparring-qa.json';
const cleanupHint='QA data may remain. Verify that the file belongs to this run and the target environment is correct before running node scripts/check-sparring-live.mjs --cleanup manually.';
async function reportSetupFailure(){
 // A previous run may own this file. Never clean up based on its presence alone.
 try{
  await access(fixtureFile);
 }catch(error){
  if(error.code==='ENOENT')console.error('FAIL: fixture setup.',fixtureFile,'not found.');
  else console.error('FAIL: fixture setup. Could not check',fixtureFile,cleanupHint);
  return;
 }
 console.error('FAIL: fixture setup. Found',fixtureFile,cleanupHint);
}
async function login(page,account){
 await page.goto(base);
 await page.getByRole('button',{name:'Войти',exact:true}).click();
 await page.getByLabel('E-mail',{exact:true}).fill(account.email);
 await page.getByLabel('Пароль',{exact:true}).fill(account.password);
 await page.getByRole('button',{name:'Войти в аккаунт',exact:true}).click();
 await expect(page.getByRole('button',{name:'Выйти из аккаунта'})).toBeVisible({timeout:20000});
 await expect(page.getByRole('dialog')).toHaveCount(0,{timeout:20000});
 await page.getByRole('button',{name:'Найти партнёра',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Ваши заявки',exact:true})).toBeVisible({timeout:20000});
}
async function publish(page,date){
 // Close the fixture's existing request using the actual interface.
 const close=page.getByRole('button',{name:'Закрыть заявку',exact:true});
 if(await close.count()){
  await close.first().click();await expect(close).toHaveCount(0,{timeout:20000});
 }
 await page.getByLabel('Дата спарринга',{exact:true}).selectOption(date);
 await page.getByLabel('Начало спарринга',{exact:true}).fill('19:00');
 await page.locator('#sparring-duration').selectOption('90');
 await page.getByLabel('Минимальный рейтинг партнёра',{exact:true}).fill('700');
 await page.getByLabel('Максимальный рейтинг партнёра',{exact:true}).fill('1000');
 await page.locator('#sparring-comment').fill('Browser acceptance');
 await page.locator('.sparring-consent input').check();
 await page.getByRole('button',{name:'Опубликовать заявку',exact:true}).click();
 await expect(page.getByRole('status')).toContainText('Заявка сохранена',{timeout:20000});
}
try{
 fixtures('--keep-fixtures');fixturesCreated=true;
 const fixture=JSON.parse(await readFile(fixtureFile,'utf8'));
 browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'chrome',headless:true});
 const desktop=await browser.newContext({viewport:{width:1365,height:1000}});
 const mobile=await browser.newContext({viewport:{width:375,height:812}});
 const a=await desktop.newPage(),b=await mobile.newPage();
 for(const page of [a,b])page.on('pageerror',()=>errors.push('pageerror'));
 await login(a,fixture.accounts[0]);await login(b,fixture.accounts[1]);checks.push('independent browser login');
 if(process.env.PINGSPACE_TEST_AI==='1'){
  let response;
  for(let attempt=0;attempt<2;attempt++){
   response=await desktop.request.post(base+'/api/sparring/draft',{headers:{Origin:base,'X-PingSpace-Client':'1'},data:{text:fixture.date+' в 19:00 на полтора часа, рейтинг партнёра от 700 до 1000',expectedUserId:fixture.accounts[0].id},timeout:30000});
   if(response.status()!==503)break;
  }
  const status=response.status();
  if(status===200){
   const result=await response.json();
   assert.deepEqual(result.draft,{date:fixture.date,start:1140,duration:90,ratingMin:700,ratingMax:1000});
   checks.push('DeepSeek draft endpoint returned all five expected fields');
  }else{
   process.exitCode=1;console.error('FAIL: DeepSeek draft HTTP',status);
   checks.push('FAIL: DeepSeek draft HTTP '+status+'; manual flow checked separately');
  }
 }

 await publish(a,fixture.date);await publish(b,fixture.date);checks.push('requests published through desktop and mobile forms');
 await a.getByRole('tab',{name:/Рекомендации/}).click();
 await a.getByRole('button',{name:'Обновить рекомендации',exact:true}).click();
 const card=a.locator('.sparring-match').filter({has:a.getByRole('heading',{name:fixture.accounts[1].nickname,exact:true})});
 await expect(card).toBeVisible({timeout:20000});
 // Wait for refreshed data, not the old card for a now-closed fixture request.
 await expect(card).toContainText('Browser acceptance',{timeout:20000});
 await card.getByRole('button',{name:'Написать игроку',exact:true}).click();
 await expect(a.getByRole('log')).toBeVisible({timeout:20000});
 const text='QA '+fixture.marker+' <b>только текст</b>';
 await a.getByLabel('Сообщение партнёру',{exact:true}).fill(text);
 await a.getByRole('button',{name:'Отправить',exact:true}).click();
 await expect(a.getByRole('log')).toContainText(text,{timeout:20000});
 await b.getByRole('tab',{name:'Переписка',exact:true}).click();
 await b.getByRole('button',{name:fixture.accounts[0].nickname,exact:true}).click();
 await expect(b.getByRole('log')).toContainText(text,{timeout:20000});
 assert.equal(await b.getByRole('log').locator('b').count(),0);
 await b.getByLabel('Сообщение партнёру',{exact:true}).fill('Ответ с телефона');
 await b.getByRole('button',{name:'Отправить',exact:true}).click();
 await expect(a.getByRole('log')).toContainText('Ответ с телефона',{timeout:20000});
 checks.push('bidirectional persisted chat and escaped HTML');
 const bounds=await b.getByRole('dialog').boundingBox();assert.ok(bounds&&bounds.x>=0&&bounds.x+bounds.width<=375);
 await mkdir('.artifacts',{recursive:true});
 // Both pages show private messages here. Keep only the check results.
 await b.reload();await expect(b.getByRole('button',{name:'Выйти из аккаунта'})).toBeVisible({timeout:20000});
 await b.getByRole('button',{name:'Найти партнёра',exact:true}).click();
 await expect(b.getByRole('button',{name:'Закрыть заявку',exact:true})).toBeVisible({timeout:20000});
 await b.getByRole('button',{name:'Закрыть заявку',exact:true}).click();
 await expect(b.getByRole('button',{name:'Закрыть заявку',exact:true})).toHaveCount(0,{timeout:20000});
 await a.getByRole('tab',{name:/Рекомендации/}).click();
 await a.getByRole('button',{name:'Обновить рекомендации',exact:true}).click();
 await expect(a.locator('.sparring-match').filter({hasText:fixture.accounts[1].nickname})).toHaveCount(0,{timeout:20000});
 await b.getByRole('tab',{name:'Переписка',exact:true}).click();
 await b.getByRole('button',{name:fixture.accounts[0].nickname,exact:true}).click();
 await expect(b.getByRole('log')).toContainText(text,{timeout:20000});
 checks.push('session survives reload, closure removes recommendation and preserves chat');
 assert.deepEqual(errors,[]);
 await writeFile('.artifacts/sparring-acceptance.json',JSON.stringify({checkedAt:new Date().toISOString(),checks,pageErrors:errors},null,2));
 console.log((process.exitCode?'FAIL (DeepSeek), manual flow passed: ':'PASS: ')+'desktop + mobile real browser acceptance');
}catch{
 // Playwright and assertion errors can include credentials, chat text or API responses.
 process.exitCode=1;
 if(!fixturesCreated)await reportSetupFailure();
 else console.error('FAIL: browser acceptance after',checks.length,'completed checks');
}finally{
 try{await browser?.close();}catch{process.exitCode=1;console.error('FAIL: browser shutdown');}
 try{if(fixturesCreated)fixtures('--cleanup');}catch{
  process.exitCode=1;console.error('FAIL: fixture cleanup.',cleanupHint);
 }
}
