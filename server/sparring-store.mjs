import {ApiError} from './store.mjs';
export function createSparringRepository({url,key,fetchImpl=fetch}={}) {
 async function query(table,params='',options={}){
  if(!url||!key)throw new ApiError(503,'База спаррингов не подключена.');
  let response,data;
  try{response=await fetchImpl(new URL('/rest/v1/'+table+params,url),{...options,signal:AbortSignal.timeout(10000),headers:{apikey:key,...(key.startsWith('eyJ')?{Authorization:'Bearer '+key}:{}),'Content-Type':'application/json',...options.headers}});data=await response.json();}
  catch{throw new ApiError(503,'База спаррингов временно недоступна. Попробуйте позже.');}
  if(!response.ok){if(data.code==='23505')throw new ApiError(409,'Такая активная заявка уже существует.');throw new ApiError(503,'Не удалось сохранить или прочитать данные спарринга.');}return data;
 }
 const eq=value=>encodeURIComponent(value);
 async function all(table,params){const rows=[];for(let offset=0;offset<20000;offset+=1000){const page=await query(table,params+'&limit=1000&offset='+offset);rows.push(...page);if(page.length<1000)return rows;}throw new ApiError(503,'Слишком много результатов. Попробуйте позже.');}
 return {
  ownRequests:id=>all('sparring_requests','?player_id=eq.'+eq(id)+'&order=start_at.asc,id.asc'),
  candidates:at=>all('sparring_requests','?status=eq.active&start_at=gt.'+eq(at)+'&select=*,player:players(id,nickname,rating)&order=start_at.asc,id.asc'),
  async request(id){return (await query('sparring_requests','?id=eq.'+eq(id)+'&limit=1'))[0]||null;},
  async insertRequest(row){return (await query('sparring_requests','',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify(row)}))[0];},
  async updateRequest(id,playerId,patch){return (await query('sparring_requests','?id=eq.'+eq(id)+'&player_id=eq.'+eq(playerId)+'&status=eq.active',{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(patch)}))[0]||null;},
  async player(id){return(await query('players','?id=eq.'+eq(id)+'&select=id,nickname,rating&limit=1'))[0]||null;},
  conversations:id=>all('sparring_conversations','?or=(player_a.eq.'+eq(id)+',player_b.eq.'+eq(id)+')&order=updated_at.desc,id.desc'),
  async conversation(id){return(await query('sparring_conversations','?id=eq.'+eq(id)+'&limit=1'))[0]||null;},
  async openConversation(row){const rows=await query('sparring_conversations','?on_conflict=player_a,player_b',{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=representation'},body:JSON.stringify(row)});return rows[0]||(await query('sparring_conversations','?player_a=eq.'+eq(row.player_a)+'&player_b=eq.'+eq(row.player_b)+'&limit=1'))[0];},
  async messages(id){return(await query('sparring_messages','?conversation_id=eq.'+eq(id)+'&order=created_at.desc,id.desc&limit=100')).reverse();},
  async sendMessage(row){return(await query('sparring_messages','',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify(row)}))[0];}
 };
}
