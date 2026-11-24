import {test,expect} from '@playwright/test';

async function chatPage(page){
 const profile={id:'player-alice',nickname:'alice',rating:800};
 const conversations=[{id:'bob-thread',peer:{id:'player-bob',nickname:'bob',rating:850},createdAt:'2026-11-23T12:00:00Z'},{id:'charlie-thread',peer:{id:'player-charlie',nickname:'charlie',rating:900},createdAt:'2026-11-23T12:00:00Z'}];
 const messages={
  'bob-thread':[{id:'b1',sender_id:'player-bob',body:'Привет от Боба',created_at:'2026-11-23T12:00:00Z'}],
  'charlie-thread':[{id:'c1',sender_id:'player-charlie',body:'Привет от Чарли',created_at:'2026-11-23T12:00:00Z'}]
 };
 // Only HTTP transport is substituted; actual React UI and client handlers run.
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  let body;
  if(path==='/api/state')body={user:{id:'account-alice',email:'alice@example.test',role:'player'},users:[],bookings:[],availability:[]};
  else if(path==='/api/sparring')body={needsProfile:false,profile,requests:[],recommendations:[],conversations};
  else {
   const match=path.match(/^\/api\/sparring\/conversations\/([^/]+)\/messages$/);
   if(!match||!messages[match[1]])throw Error('Unexpected API request: '+path);
   body={playerId:profile.id,messages:messages[match[1]]};
  }
  await route.fulfill({json:body});
 });
 await page.goto('/');
 await page.getByRole('button',{name:'Найти партнёра',exact:true}).click();
 await page.getByRole('tab',{name:'Переписка'}).click();
 await page.getByRole('button',{name:'bob',exact:true}).click();
 await expect(page.getByRole('log')).toContainText('Привет от Боба');
 return {input:page.getByRole('textbox',{name:'Сообщение партнёру'}),log:page.getByRole('log')};
}

test('a draft belongs to its conversation when switching partners',async({page})=>{
 const {input}=await chatPage(page);
 await input.fill('Черновик для Боба');
 await page.getByRole('button',{name:'charlie',exact:true}).click();
 await expect(input).toHaveValue('');
 await input.fill('Черновик для Чарли');
 await page.getByRole('button',{name:'bob',exact:true}).click();
 await expect(input).toHaveValue('Черновик для Боба');
});

test('a delayed send cannot replace another conversation or erase its draft',async({page})=>{
 const {input,log}=await chatPage(page);
 await page.getByRole('button',{name:'charlie',exact:true}).click();
 await input.fill('Черновик для Чарли');
 await page.getByRole('button',{name:'bob',exact:true}).click();
 await input.fill('Сообщение Бобу');
 let release;
 const gate=new Promise(resolve=>{release=resolve;});
 let sent;
 const arrived=new Promise(resolve=>{sent=resolve;});
 await page.route('**/api/sparring/conversations/bob-thread/messages',async route=>{
  if(route.request().method()!=='POST')return route.fallback();
  sent();await gate;
  await route.fulfill({status:201,json:{message:{id:'b2',sender_id:'player-alice',body:'Сообщение Бобу',created_at:'2026-11-23T12:01:00Z'}}});
 });
 await page.getByRole('button',{name:'Отправить',exact:true}).click();
 await arrived;
 await page.getByRole('button',{name:'charlie',exact:true}).click();
 await expect(log).toContainText('Привет от Чарли');
 await log.evaluate(node=>{
  window.wrongConversationMessages=[];
  new MutationObserver(()=>{if(node.textContent.includes('Привет от Боба'))window.wrongConversationMessages.push(node.textContent);}).observe(node,{childList:true,subtree:true,characterData:true});
 });
 const delivered=page.waitForResponse(r=>r.url().includes('bob-thread/messages')&&r.request().method()==='POST');
 release();await delivered;
 await expect(page.getByRole('button',{name:'Отправить',exact:true})).toBeEnabled();
 await expect(input).toHaveValue('Черновик для Чарли');
 await expect(log).toContainText('Привет от Чарли');
 await expect(log).not.toContainText('Привет от Боба');
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 expect(await page.evaluate(()=>window.wrongConversationMessages)).toEqual([]);
 await page.getByRole('button',{name:'bob',exact:true}).click();
 await expect(input).toHaveValue('');
});

test('a failed send keeps the draft in its original conversation',async({page})=>{
 const {input}=await chatPage(page);
 await input.fill('Сохранить при ошибке');
 await page.route('**/api/sparring/conversations/bob-thread/messages',async route=>{
  if(route.request().method()!=='POST')return route.fallback();
  await route.fulfill({status:503,json:{error:'Временно недоступно'}});
 });
 await page.getByRole('button',{name:'Отправить',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('Временно недоступно');
 await page.getByRole('button',{name:'charlie',exact:true}).click();
 await expect(input).toHaveValue('');
 await page.getByRole('button',{name:'bob',exact:true}).click();
 await expect(input).toHaveValue('Сохранить при ошибке');
});
