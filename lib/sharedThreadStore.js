import {randomUUID} from 'node:crypto';
import {getRedis} from './redis.js';
import {requiresPersistentStorage,throwIfPersistentStorage,StorageUnavailableError} from './storagePolicy.js';

// One bounded atomic update. No AI or network request runs while a DB lock is held.
export const THREAD_MUTATION_SCRIPT=`
local action=ARGV[1] local now=tonumber(ARGV[2]) local ttl=tonumber(ARGV[3])
local raw=redis.call('GET',KEYS[1]) local t=nil
if raw then local ok,v=pcall(cjson.decode,raw) if not ok or type(v)~='table' or type(v.id)~='string' or type(v.expiresAt)~='number' or type(v.turns)~='table' then return redis.error_reply('Invalid thread') end if v.expiresAt>=now then t=v end end
local expected=ARGV[7]
if (expected=='__missing_thread__' and t) or (expected~='' and expected~='__missing_thread__' and (not t or t.id~=expected)) then return cjson.encode({applied=false,thread=t or cjson.null}) end
if action=='clear' then redis.call('DEL',KEYS[1]) return cjson.encode({applied=true,thread=cjson.null}) end
if action~='append' or not now or not ttl or ttl<1 or ttl>30000 then return redis.error_reply('Invalid thread command') end
if not t then t={id=ARGV[4],ownerIp=cjson.decode(ARGV[5]),startedAt=now,turns={}} end
local turn=cjson.decode(ARGV[6]) turn.timestamp=now
if #t.turns>=512 then return redis.error_reply('Thread capacity exceeded') end
t.expiresAt=now+ttl table.insert(t.turns,turn)
redis.call('SET',KEYS[1],cjson.encode(t),'PX',ttl+5000)
return cjson.encode({applied=true,thread=t})`;
const MISSING='__missing_thread__';
export function createSharedThreadStore(key,prefix,defaultTTL=30000){
 let memory=null;
 const readMemory=()=>memory&&memory.expiresAt>=Date.now()?memory:null;
 async function get(){
  try{const value=await getRedis().get(key);if(!value)return requiresPersistentStorage()?null:readMemory();if(!value||typeof value!=='object'||!Array.isArray(value.turns)||typeof value.id!=='string'||!Number.isFinite(value.expiresAt))throw new StorageUnavailableError();return value.expiresAt<Date.now()?null:value;}
  catch(error){throwIfPersistentStorage(error);return readMemory();}
 }
 async function mutate(action,{role,payload,ownerIp=null,ttlMs=defaultTTL,expectedId}={}){
  const now=Date.now(),candidate=prefix+'-'+now+'-'+randomUUID();
  if(!Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>30000)throw Error('Invalid conversation lifetime');
  const expected=expectedId===undefined?'':expectedId===null?MISSING:expectedId;
  try{
   let result=await getRedis().eval(THREAD_MUTATION_SCRIPT,[key],[action,now,ttlMs,candidate,JSON.stringify(ownerIp||null),JSON.stringify({role,...payload,timestamp:now}),expected]);
   if(typeof result==='string')result=JSON.parse(result);if(!result||typeof result.applied!=='boolean'||result.thread!==null&&!Array.isArray(result.thread?.turns))throw new StorageUnavailableError();
   if(!requiresPersistentStorage()&&result.applied)memory=result.thread;
   return result;
  }catch(error){
   throwIfPersistentStorage(error);
   let thread=readMemory();if(expected===MISSING?!!thread:expected&&thread?.id!==expected)return {applied:false,thread};
   if(action==='clear'){memory=null;return {applied:true,thread:null};}
   thread=thread?JSON.parse(JSON.stringify(thread)):{id:candidate,ownerIp:ownerIp||null,startedAt:now,turns:[]};thread.expiresAt=now+ttlMs;thread.turns.push({role,...payload,timestamp:now});memory=thread;return {applied:true,thread};
  }
 }
 return {get,async append(role,payload,ownerIp=null,ttlMs=defaultTTL,expectedId){const result=await mutate('append',{role,payload,ownerIp,ttlMs,expectedId});return result.applied?result.thread:null;},async clear(expectedId){return (await mutate('clear',{expectedId})).applied;}};
}
