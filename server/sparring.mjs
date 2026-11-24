import {ApiError} from './store.mjs';
import {startInstant,dayList,DURATIONS} from '../src/booking.mjs';
export function createSparringService({repo,players,now=()=>new Date(),parseDraft}) {
 async function profile(user,required=true){
  if(!user)throw new ApiError(401,'Войдите в аккаунт.');
  if(!repo)throw new ApiError(503,'Поиск партнёров пока не подключён.');
  const p=await players.find(user.id);if(!p&&required)throw new ApiError(403,'Сначала заполните профиль игрока.');return p;
 }
 function values(input){
  if(input.consent!==true)throw new ApiError(400,'Подтвердите публикацию заявки и никнейма.');
  const start=startInstant(input.date,input.start);
  if(!Number.isFinite(start)||start<=now().getTime()||!dayList(now()).some(d=>d.key===input.date))throw new ApiError(400,'Выберите будущее время в ближайшие 14 дней, с шагом 30 минут.');
  if(!DURATIONS.includes(input.duration))throw new ApiError(400,'Длительность — от 30 минут до 4 часов, шаг 30 минут.');
  function rating(v){if(v===null||v===undefined||v==='')return null;if(!['number','string'].includes(typeof v)||(typeof v==='string'&&!/^\d+$/.test(v))||!Number.isInteger(Number(v))||Number(v)<0||Number(v)>1500)throw new ApiError(400,'Рейтинг — целое число от 0 до 1500.');return Number(v);}
  const min=rating(input.ratingMin),max=rating(input.ratingMax);
  if(min!==null&&max!==null&&min>max)throw new ApiError(400,'Минимальный рейтинг не может быть выше максимального.');
  if(input.comment!==undefined&&typeof input.comment!=='string')throw new ApiError(400,'Комментарий должен быть текстом.');
  const comment=(input.comment||'').trim();if(comment.length>280)throw new ApiError(400,'Комментарий — до 280 символов.');
  return {start_at:new Date(start).toISOString(),end_at:new Date(start+input.duration*60000).toISOString(),duration:input.duration,rating_min:min,rating_max:max,comment};
 }
 function active(row){return row.status==='active'&&Date.parse(row.start_at)>now().getTime();}
 function accepts(row,rating){return (row.rating_min===null&&row.rating_max===null)||(rating!==null&&rating!==undefined&&(row.rating_min===null||rating>=row.rating_min)&&(row.rating_max===null||rating<=row.rating_max));}
 async function matches(p,own){
  const candidates=await repo.candidates(now().toISOString());const found=[];
  for(const row of candidates){if(row.player_id===p.id||!active(row)||!row.player)continue;
   const compatible=own.find(m=>active(m)&&m.start_at===row.start_at&&m.duration===row.duration&&accepts(m,row.player.rating)&&accepts(row,p.rating));if(!compatible)continue;
   const known=p.rating!==null&&row.player.rating!==null;
   found.push({requestId:row.id,ownRequestId:compatible.id,playerId:row.player_id,nickname:row.player.nickname,rating:row.player.rating,startAt:row.start_at,duration:row.duration,comment:row.comment,reasons:['Совпадают время начала и длительность игры.',known?'Разница рейтинга: '+Math.abs(p.rating-row.player.rating)+'.':'Рейтинг не определён; ограничения рейтинга не заданы.'],distance:known?Math.abs(p.rating-row.player.rating):Infinity});
  }
  found.sort((a,b)=>a.distance-b.distance||a.startAt.localeCompare(b.startAt)||a.nickname.localeCompare(b.nickname));
  const unique=new Map();for(const row of found)if(!unique.has(row.playerId))unique.set(row.playerId,row);
  return [...unique.values()].slice(0,10).map(({distance,...row})=>row);
 }
 async function owned(user,id){const p=await profile(user);const row=await repo.request(id);if(!row)throw new ApiError(404,'Заявка не найдена.');if(row.player_id!==p.id)throw new ApiError(403,'Это заявка другого игрока.');return {p,row};}
 async function member(user,id){const p=await profile(user);const row=await repo.conversation(id);if(!row)throw new ApiError(404,'Диалог не найден.');if(![row.player_a,row.player_b].includes(p.id))throw new ApiError(403,'Нет доступа к этому диалогу.');return {p,row};}
 return {
  async draft(user,text){const p=await profile(user);return parseDraft(text,p.rating);},
  async state(user){const p=await profile(user,false);if(!p)return{needsProfile:true,profile:null,requests:[],recommendations:[],conversations:[]};
   const own=await repo.ownRequests(p.id);const conversations=[];
   for(const c of await repo.conversations(p.id)){const peer=await repo.player(c.player_a===p.id?c.player_b:c.player_a);if(peer)conversations.push({id:c.id,peer:{id:peer.id,nickname:peer.nickname,rating:peer.rating},createdAt:c.created_at});}
   return {needsProfile:false,profile:{id:p.id,nickname:p.nickname,rating:p.rating},requests:own,recommendations:await matches(p,own),conversations};
  },
  async create(user,input){const p=await profile(user);const row={id:crypto.randomUUID(),player_id:p.id,...values(input),status:'active',created_at:now().toISOString(),updated_at:now().toISOString()};return repo.insertRequest(row);},
  async update(user,id,input){const {p,row}=await owned(user,id);if(!active(row))throw new ApiError(409,'Закрытую или прошедшую заявку нельзя изменить.');const changed=await repo.updateRequest(id,p.id,{...values(input),updated_at:now().toISOString()});if(!changed)throw new ApiError(409,'Заявка изменилась. Обновите список.');return changed;},
  async close(user,id){
   const {p,row}=await owned(user,id);if(row.status==='closed')return row;
   const changed=await repo.updateRequest(id,p.id,{status:'closed',updated_at:now().toISOString()});
   if(changed)return changed;
   const current=await owned(user,id);if(current.row.status==='closed')return current.row;
   throw new ApiError(409,'Заявка изменилась. Обновите список.');
  },
  async open(user,requestId){const p=await profile(user);const candidate=(await matches(p,await repo.ownRequests(p.id))).find(m=>m.requestId===requestId);if(!candidate)throw new ApiError(403,'Начать диалог можно с партнёром из рекомендаций.');const [a,b]=[p.id,candidate.playerId].sort();return repo.openConversation({id:crypto.randomUUID(),player_a:a,player_b:b,request_id:requestId,created_at:now().toISOString()});},
  async messages(user,id){const {p}=await member(user,id);const rows=await repo.messages(id);return {playerId:p.id,messages:rows.map(m=>({id:m.id,sender_id:m.sender_id,body:m.body,created_at:m.created_at}))};},
  async send(user,id,text){const {p}=await member(user,id);if(typeof text!=='string'||!text.trim()||text.trim().length>2000)throw new ApiError(400,'Сообщение должно содержать от 1 до 2000 символов.');return repo.sendMessage({id:crypto.randomUUID(),conversation_id:id,sender_id:p.id,body:text.trim(),created_at:now().toISOString()});}
 };
}
