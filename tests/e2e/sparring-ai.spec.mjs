import {test,expect} from '@playwright/test';
async function open(page,draftStatus,draftResponse){
 const state={needsProfile:false,profile:{id:'player-alice',nickname:'alice',rating:null},requests:[],recommendations:[],conversations:[]};
 let published=null;
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/api/state')return route.fulfill({json:{user:{id:'account-alice',email:'alice@example.test',role:'player'},users:[],bookings:[],availability:[]}});
  if(path==='/api/sparring')return route.fulfill({json:state});
  if(path==='/api/sparring/draft')return route.fulfill({status:draftStatus,json:draftResponse});
  if(path==='/api/sparring/requests'){
   published=route.request().postDataJSON();
   const request={id:'request-alice',player_id:state.profile.id,status:'active',start_at:'2099-01-02T16:00:00Z',end_at:'2099-01-02T17:00:00Z',duration:60,rating_min:null,rating_max:null,comment:'',created_at:'2026-11-24T12:00:00Z',updated_at:'2026-11-24T12:00:00Z'};
   state.requests=[request];return route.fulfill({status:201,json:{request}});
  }
  throw Error('Unexpected API request: '+path);
 });
 await page.goto('/');
 await page.getByRole('button',{name:'Найти партнёра',exact:true}).click();
 await expect(page.getByLabel('Пожелания AI-помощнику')).toBeVisible();
 return ()=>published;
}
test('provider failure leaves the manual request form usable',async({page})=>{
 const published=await open(page,503,{error:'Gemini временно недоступен. Заполните форму вручную.'});
 await page.getByLabel('Пожелания AI-помощнику').fill('Завтра вечером');
 await page.getByRole('button',{name:'Подобрать условия с AI',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('Заполните форму вручную');
 await page.getByLabel('Дата спарринга',{exact:true}).selectOption({index:2});
 await page.getByLabel('Начало спарринга',{exact:true}).fill('19:00');
 await page.locator('#sparring-duration').selectOption('60');
 await page.locator('.sparring-consent input').check();
 await page.getByRole('button',{name:'Опубликовать заявку',exact:true}).click();
 await expect(page.getByRole('status')).toContainText('Заявка сохранена');
 expect(published()).toMatchObject({start:1140,duration:60,consent:true,expectedUserId:'account-alice'});
});
test('incomplete AI draft asks for details without publishing a request',async({page})=>{
 const published=await open(page,200,{draft:{date:null,start:null,duration:60,ratingMin:null,ratingMax:null},questions:['На какую дату ищем партнёра?','Во сколько хотите начать?']});
 await page.getByLabel('Пожелания AI-помощнику').fill('Вечером на час');
 await page.getByRole('button',{name:'Подобрать условия с AI',exact:true}).click();
 await expect(page.locator('.sparring-questions')).toContainText('На какую дату');
 await expect(page.getByLabel('Дата спарринга',{exact:true})).toHaveValue('');
 await expect(page.getByLabel('Начало спарринга',{exact:true})).toHaveValue('');
 await expect(page.getByRole('button',{name:'Опубликовать заявку',exact:true})).toBeDisabled();
 expect(published()).toBeNull();
});
