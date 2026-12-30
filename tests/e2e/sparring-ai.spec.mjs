import {test,expect} from '@playwright/test';
import {dayList} from '../../src/booking.mjs';
async function open(page,draftStatus,draftResponse){
 const state={needsProfile:false,profile:{id:'player-alice',nickname:'alice',rating:null},requests:[],recommendations:[],conversations:[]};
 const bodies=[];
 // Перехват маршрута асинхронный. Порядок submit и fetch фиксируем в самой странице.
 await page.addInitScript(()=>{
  let order=0,submitOrder=null;
  const starts=window.sparringStarts=[];
  document.addEventListener('submit',event=>{
   if(event.target.matches('form.sparring-form'))submitOrder=++order;
  },true);
  const originalFetch=window.fetch;
  window.fetch=function(...args){
   const [input,init]=args;
   const method=init?.method??input?.method;
   if(method?.toUpperCase()==='POST'&&new URL(input instanceof Request?input.url:input,document.baseURI).pathname==='/api/sparring/requests'){
    starts.push({order:++order,submitOrder});
   }
   return originalFetch.apply(this,args);
  };
 });
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/api/state')return route.fulfill({json:{user:{id:'account-alice',email:'alice@example.test',role:'player'},users:[],bookings:[],availability:[]}});
  if(path==='/api/sparring')return route.fulfill({json:state});
  if(path==='/api/sparring/draft')return route.fulfill({status:draftStatus,json:draftResponse});
  if(path==='/api/sparring/requests'&&route.request().method()==='POST'){
   bodies.push(route.request().postDataJSON());
   const request={id:'request-alice',player_id:state.profile.id,status:'active',start_at:'2099-01-02T16:00:00Z',end_at:'2099-01-02T17:00:00Z',duration:60,rating_min:null,rating_max:null,comment:'',created_at:'2026-11-24T12:00:00Z',updated_at:'2026-11-24T12:00:00Z'};
   state.requests=[request];return route.fulfill({status:201,json:{request}});
  }
  throw Error('Unexpected API request: '+path);
 });
 await page.goto('/');
 await page.getByRole('button',{name:'Найти партнёра',exact:true}).click();
 await expect(page.getByLabel('Пожелания AI-помощнику')).toBeVisible();
 const starts=()=>page.evaluate(()=>window.sparringStarts);
 async function expectNoPublication(){
  expect(await starts()).toEqual([]);
  expect(bodies).toHaveLength(0);
 }
 return {bodies,starts,expectNoPublication};
}
test('provider failure leaves the manual request form usable',async({page})=>{
 const {bodies}=await open(page,503,{error:'DeepSeek временно недоступен. Попробуйте позже или заполните форму вручную.'});
 await page.getByLabel('Пожелания AI-помощнику').fill('Завтра вечером');
 await page.getByRole('button',{name:'Подобрать условия с AI',exact:true}).click();
 await expect(page.getByRole('alert')).toHaveText('DeepSeek временно недоступен. Попробуйте позже или заполните форму вручную.');
 await page.getByLabel('Дата спарринга',{exact:true}).selectOption({index:2});
 await page.getByLabel('Начало спарринга',{exact:true}).fill('19:00');
 await page.locator('#sparring-duration').selectOption('60');
 await page.locator('.sparring-consent input').check();
 await page.getByRole('button',{name:'Опубликовать заявку',exact:true}).click();
 await expect(page.getByRole('status')).toContainText('Заявка сохранена');
 expect(bodies.at(-1)).toMatchObject({start:1140,duration:60,consent:true,expectedUserId:'account-alice'});
});
test('incomplete AI draft asks for details without publishing a request',async({page})=>{
 const {expectNoPublication}=await open(page,200,{draft:{date:null,start:null,duration:60,ratingMin:null,ratingMax:null},questions:['На какую дату ищем партнёра?','Во сколько хотите начать?']});
 await page.getByLabel('Пожелания AI-помощнику').fill('Вечером на час');
 await page.getByRole('button',{name:'Подобрать условия с AI',exact:true}).click();
 await expect(page.locator('.sparring-questions')).toContainText('На какую дату');
 await expect(page.getByLabel('Дата спарринга',{exact:true})).toHaveValue('');
 await expect(page.getByLabel('Начало спарринга',{exact:true})).toHaveValue('');
 await expect(page.getByRole('button',{name:'Опубликовать заявку',exact:true})).toBeDisabled();
 await expectNoPublication();
});
test('a complete draft publishes edited conditions only after consent and submission',async({page})=>{
 const [,tomorrow,next]=dayList();
 const draft={date:tomorrow.key,start:1080,duration:60,ratingMin:700,ratingMax:1000};
 const {bodies,starts,expectNoPublication}=await open(page,200,{draft,questions:[]});
 const consent=page.locator('.sparring-consent input');
 const submit=page.getByRole('button',{name:'Опубликовать заявку',exact:true});
 const date=page.getByLabel('Дата спарринга',{exact:true});
 const time=page.getByLabel('Начало спарринга',{exact:true});
 const duration=page.locator('#sparring-duration');
 const min=page.getByLabel('Минимальный рейтинг партнёра',{exact:true});
 const max=page.getByLabel('Максимальный рейтинг партнёра',{exact:true});

 await page.getByLabel('Пожелания AI-помощнику').fill('Завтра в 18:00 на час, рейтинг 700–1000');
 await page.getByRole('button',{name:'Подобрать условия с AI',exact:true}).click();
 await expect(date).toHaveValue(tomorrow.key);
 await expect(time).toHaveValue('18:00');
 await expect(duration).toHaveValue('60');
 await expect(min).toHaveValue('700');
 await expect(max).toHaveValue('1000');
 await expect(consent).not.toBeChecked();
 await expect(submit).toBeDisabled();
 await expectNoPublication();

 await date.selectOption(next.key);
 await time.fill('19:30');
 await duration.selectOption('90');
 await min.fill('750');
 await max.fill('950');
 await expect(submit).toBeDisabled();
 await expectNoPublication();
 await consent.check();
 await expect(submit).toBeEnabled();
 await expectNoPublication();
 await submit.click();
 await expect(page.getByRole('status')).toContainText('Заявка сохранена');
 expect(await starts()).toEqual([{order:2,submitOrder:1}]);
 expect(bodies).toHaveLength(1);
 expect(bodies[0]).toMatchObject({date:next.key,start:1170,duration:90,ratingMin:'750',ratingMax:'950',consent:true,expectedUserId:'account-alice'});
});
