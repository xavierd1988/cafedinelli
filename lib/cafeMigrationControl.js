import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {getRedis} from './redis.js';
import {createUpstashReader} from './rawUpstashReader.js';

export const MIGRATION_CONTROL_KEY='cafe:migration:control';
export const MIGRATION_TEST_MESSAGE='Test technique — migration Supabase';
const ADMIN_PATH='/api/internal/cafe-migration';
const PHASES=new Set(['open','frozen','activated']);
const ACTIONS=new Set(['status','exportPage','freeze','unfreeze','activate','cleanupTest']);
const BODY_LIMIT=128*1024,ROWS_LIMIT=900*1024,CURSOR_LIMIT=64*1024,PAGE_LIMIT=1024*1024;
export const MIGRATION_DUMP_SCRIPT="local t=redis.call('TYPE',KEYS[1]).ok local p=redis.call('PTTL',KEYS[1]) local tm=redis.call('TIME') local now=tonumber(tm[1])*1000+math.floor(tonumber(tm[2])/1000) if t=='none' then return {t,p,now,false} end local v if t=='string' then v=redis.call('GET',KEYS[1]) elseif t=='hash' then v=redis.call('HGETALL',KEYS[1]) elseif t=='list' then v=redis.call('LRANGE',KEYS[1],0,-1) elseif t=='zset' then v=redis.call('ZRANGE',KEYS[1],0,-1,'WITHSCORES') else return redis.error_reply('Unsupported Cafe type') end return {t,p,now,v}";
export const MIGRATION_TRANSITION_SCRIPT=`
local raw=redis.call('GET',KEYS[1])
local c={version=1,phase='open'}
if raw then local ok,v=pcall(cjson.decode,raw) if not ok then return redis.error_reply('Invalid migration control') end c=v end
if type(c)~='table' or c.version~=1 or (c.phase~='open' and c.phase~='frozen' and c.phase~='activated') then return redis.error_reply('Invalid migration control') end
local a=ARGV[1]
local tm=redis.call('TIME') local now=tonumber(tm[1])*1000+math.floor(tonumber(tm[2])/1000)
if a=='freeze' then
 if c.phase=='activated' then return cjson.encode({ok=false,control=c}) end
 if c.phase=='open' then c={version=1,phase='frozen',id=ARGV[2],frozenAt=now,updatedAt=now} redis.call('SET',KEYS[1],cjson.encode(c)) end
elseif a=='unfreeze' then
 if c.phase=='activated' then return cjson.encode({ok=false,control=c}) end
 if c.phase=='frozen' then c={version=1,phase='open',updatedAt=now} redis.call('SET',KEYS[1],cjson.encode(c)) end
elseif a=='activate' then
 if c.phase=='open' then return cjson.encode({ok=false,control=c}) end
 if c.phase=='frozen' then c.phase='activated' c.activatedAt=now c.updatedAt=now redis.call('SET',KEYS[1],cjson.encode(c)) end
else return redis.error_reply('Unsupported migration transition') end
return cjson.encode({ok=true,control=c})`;
export const MIGRATION_CLEANUP_SCRIPT=`
local control=redis.call('GET',KEYS[3])
if control then local ok,c=pcall(cjson.decode,control) if not ok or type(c)~='table' or c.version~=1 or (c.phase~='open' and c.phase~='frozen') then return cjson.encode({ok=false}) end end
local wanted=cjson.decode(ARGV[1]) local regular=cjson.decode(ARGV[2]) local literal=ARGV[3]
local removed=0 local recent=0 local raw=redis.call('HGET',KEYS[1],tostring(wanted.id))
if raw then local ok,e=pcall(cjson.decode,raw) if ok and type(e)=='table' and e.id==wanted.id and e.sessionId==wanted.sessionId and e.timestamp==wanted.timestamp and e.message==literal and wanted.message==literal then removed=redis.call('HDEL',KEYS[1],tostring(wanted.id)) end end
if regular~=cjson.null then
 for _,item in ipairs(redis.call('LRANGE',KEYS[2],0,19)) do
  local ok,e=pcall(cjson.decode,item)
  if ok and type(e)=='table' and e.id==regular.id and e.nickname==regular.nickname and e.message==literal and regular.message==literal and e.timestamp==regular.timestamp then recent=redis.call('LREM',KEYS[2],1,item) break end
 end
end
return cjson.encode({ok=true,seatRemoved=removed,recentRemoved=recent})`;
class MigrationError extends Error{constructor(status,message){super(message);this.status=status;}}
const problem=(status,message)=>{throw new MigrationError(status,message);};
const sha256=value=>createHash('sha256').update(value).digest('hex');
const headers={'Cache-Control':'no-store','X-Robots-Tag':'noindex','Content-Type':'application/json; charset=utf-8'};
function response(body,status=200,method='POST'){return new Response(method==='HEAD'?null:JSON.stringify(body),{status,headers});}
function validKey(key){return typeof key==='string'&&key.length>0&&key.length<=4096&&!key.includes('\0')&&(key.startsWith('cafe:')||key==='newsletter:latest'||key==='nicknames');}
function controlValue(value){
 if(value===null||value===undefined)return {version:1,phase:'open'};
 if(typeof value==='string'){try{value=JSON.parse(value);}catch{problem(503,'Migration control unavailable');}}
 if(!value||typeof value!=='object'||Array.isArray(value)||value.version!==1||!PHASES.has(value.phase))problem(503,'Migration control unavailable');
 if(value.phase!=='open'&&(typeof value.id!=='string'||value.id.length>80||!value.id||!Number.isSafeInteger(value.frozenAt)))problem(503,'Migration control unavailable');
 const result={version:1,phase:value.phase};for(const name of ['id','frozenAt','activatedAt','updatedAt'])if(value[name]!==undefined)result[name]=value[name];return result;
}
function decodeResult(value){if(typeof value==='string'){try{return JSON.parse(value);}catch{problem(503,'Migration source unavailable');}}return value;}
function tokenAuthorized(request,env,now){
 const hash=env.MIGRATION_TOKEN_HASH,iso=env.MIGRATION_TOKEN_EXPIRES_AT,expiry=Date.parse(iso||''),at=now();
 if(typeof iso!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(iso)||typeof hash!=='string'||!/^\p{ASCII_Hex_Digit}{64}$/u.test(hash)||!Number.isFinite(expiry)||!Number.isSafeInteger(at)||expiry<=at||expiry-at>24*60*60*1000)return false;
 const match=/^Bearer ([A-Za-z0-9._~+\/=-]{32,256})$/.exec(request.headers.get('authorization')||'');
 return !!match&&timingSafeEqual(Buffer.from(hash,'hex'),Buffer.from(sha256(match[1]),'hex'));
}
async function withinDeadline(promise,deadline){
 const remaining=Math.ceil(deadline-performance.now());if(remaining<=0)problem(504,'Migration request time limit reached');let timer;
 try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new MigrationError(504,'Migration request time limit reached')),remaining);})]);}finally{clearTimeout(timer);}
}
async function readBody(request,deadline){
 const declared=request.headers.get('content-length');if(declared&&(!/^\d+$/.test(declared)||Number(declared)>BODY_LIMIT))problem(413,'Migration request is too large');
 if(!request.body)problem(400,'Migration action required');const reader=request.body.getReader();let size=0;const chunks=[];
 try{for(;;){const item=await withinDeadline(reader.read(),deadline);if(item.done)break;size+=item.value.byteLength;if(size>BODY_LIMIT){await reader.cancel();problem(413,'Migration request is too large');}chunks.push(item.value);}}
 finally{reader.releaseLock();}
 try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!value||typeof value!=='object'||Array.isArray(value))problem(400,'Invalid migration request');return value;}catch(error){if(error instanceof MigrationError)throw error;problem(400,'Invalid migration request');}
}
function parseCursor(cursor){
 if(cursor===undefined||cursor===null)return {v:1,scan:'0',pending:[],done:false,extras:false};
 if(typeof cursor!=='string'||cursor.length>CURSOR_LIMIT||!cursor||!/^[A-Za-z0-9_-]+$/.test(cursor))problem(400,'Invalid export cursor');let c;try{c=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'));}catch{problem(400,'Invalid export cursor');}
 if(!c||c.v!==1||typeof c.scan!=='string'||!/^\d{1,20}$/.test(c.scan)||!Array.isArray(c.pending)||c.pending.length>512||c.pending.some(key=>!validKey(key))||typeof c.done!=='boolean'||typeof c.extras!=='boolean')problem(400,'Invalid export cursor');
 return {v:1,scan:c.scan,pending:c.pending.filter(key=>key!==MIGRATION_CONTROL_KEY),done:c.done,extras:c.extras};
}
function encodeCursor(c){if(c.done&&c.extras&&!c.pending.length)return null;const value=Buffer.from(JSON.stringify(c)).toString('base64url');if(value.length>CURSOR_LIMIT)problem(413,'Export cursor exceeds its bounded size');return value;}
function cleanupPayload(body){
 const e=body.entry;if(!e||!Number.isInteger(e.id)||e.id<1||e.id>6||typeof e.sessionId!=='string'||!e.sessionId||e.sessionId.length>80||!Number.isSafeInteger(e.timestamp)||e.timestamp<0||e.message!==MIGRATION_TEST_MESSAGE)problem(400,'Invalid migration test entry');
 const entry={id:e.id,sessionId:e.sessionId,timestamp:e.timestamp,message:MIGRATION_TEST_MESSAGE};let regular=null;
 if(body.regular!==undefined&&body.regular!==null){const r=body.regular;if(!r||r.id!==entry.id||typeof r.nickname!=='string'||r.nickname.length>40||!Number.isSafeInteger(r.timestamp)||r.timestamp<0||r.message!==MIGRATION_TEST_MESSAGE)problem(400,'Invalid migration test regular');regular={id:r.id,nickname:r.nickname,timestamp:r.timestamp,message:MIGRATION_TEST_MESSAGE};}
 return {entry,regular};
}
function rawRow(key,value){
 if(!Array.isArray(value)||value.length!==4)problem(503,'Invalid migration source row');const [type,ttl,capturedAt,raw]=value;
 if(type==='none'||ttl===-2)return null;
 if(!['string','hash','list','zset'].includes(type)||!Number.isSafeInteger(ttl)||ttl< -1||!Number.isSafeInteger(capturedAt)||capturedAt<0)problem(503,'Invalid migration source row');
 if(type==='string'&&typeof raw!=='string'||type!=='string'&&(!Array.isArray(raw)||raw.some(v=>typeof v!=='string'))||['hash','zset'].includes(type)&&raw.length%2)problem(503,'Invalid migration source row');
 const expiresAt=ttl===-1?null:capturedAt+ttl;if(expiresAt!==null&&!Number.isSafeInteger(expiresAt))problem(503,'Invalid migration source expiry');
 return {key,type,value:raw,capturedAt,expiresAt};
}
export function createMigrationControl(deps={}){
 const env=deps.env??process.env,now=deps.now??Date.now;const logger=deps.logger??(item=>console.info(JSON.stringify(item)));
 const enabled=()=>env.MIGRATION_ENABLED==='true';
 function sourceOnly(){if((env.CAFE_STORAGE_BACKEND||'supabase')!=='upstash')problem(503,'Migration source unavailable');}
 async function loadControl(deadline=performance.now()+5000){sourceOnly();const client=deps.redis??getRedis();return controlValue(await withinDeadline(client.get(MIGRATION_CONTROL_KEY),deadline));}
 async function rawRead(command,deadline){
  sourceOnly();const remaining=Math.ceil(deadline-performance.now());if(remaining<=0)problem(504,'Migration request time limit reached');
  const read=deps.reader??createUpstashReader({url:env.UPSTASH_REDIS_REST_URL,token:env.UPSTASH_REDIS_REST_TOKEN},(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(Math.max(1,Math.ceil(deadline-performance.now())))}));
  let timer;try{return await Promise.race([read(command),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new MigrationError(504,'Migration request time limit reached')),remaining);})]);}finally{clearTimeout(timer);}
 }
 async function exportPage(body,control,deadline){
  const c=parseCursor(body.cursor),rows=[],seen=new Set();let reads=0,scans=0,bytes=2;
  if(!c.extras){c.pending.push('newsletter:latest','nicknames');c.extras=true;}
  while(reads<25&&scans<25){
   if(!c.pending.length){
    if(c.done)break;const page=await rawRead(['SCAN',c.scan,'MATCH','cafe:*','COUNT',25],deadline);scans++;
    if(!Array.isArray(page)||page.length!==2||!/^\d{1,20}$/.test(String(page[0]))||!Array.isArray(page[1])||page[1].length>512||page[1].some(key=>!validKey(key)))problem(503,'Invalid migration source page');
    c.scan=String(page[0]);c.done=c.scan==='0';c.pending=page[1].filter(key=>key!==MIGRATION_CONTROL_KEY);if(!c.pending.length)continue;
   }
   const key=c.pending.shift();if(seen.has(key))continue;seen.add(key);reads++;
   const row=rawRow(key,await rawRead(['EVAL',MIGRATION_DUMP_SCRIPT,1,key],deadline));if(!row)continue;
   const size=Buffer.byteLength(JSON.stringify(row));if(size+2>ROWS_LIMIT)problem(413,'A single export row exceeds the bounded page size');
   if(bytes+size+(rows.length?1:0)>ROWS_LIMIT){c.pending.unshift(key);break;}bytes+=size+(rows.length?1:0);rows.push(row);
  }
  const latest=await loadControl(deadline);if(latest.phase!==control.phase||latest.id!==control.id||latest.frozenAt!==control.frozenAt)problem(409,'Migration phase changed during export');
  const result={rows,cursor:encodeCursor(c),phase:control.phase,control,serverTime:now(),sha256:sha256(JSON.stringify(rows)),excludedKeys:[MIGRATION_CONTROL_KEY]};if(Buffer.byteLength(JSON.stringify(result))>PAGE_LIMIT)problem(413,'Export page exceeds its bounded size');return result;
 }
 async function handleAdmin(request){
  if(!enabled())return response({error:'Not found'},404);
  if(request.method!=='POST')return response({error:'Method not allowed'},405);
  if(!tokenAuthorized(request,env,now))return response({error:'Unauthorized'},401);
  let action,phase='unknown',status=200;const deadline=performance.now()+Math.min(19000,Math.max(1,deps.requestTimeoutMs??19000));try{
   const body=await readBody(request,deadline);action=body.action;if(!ACTIONS.has(action))problem(400,'Unsupported migration action');
   const cleanup=action==='cleanupTest'?cleanupPayload(body):null;const control=await loadControl(deadline);phase=control.phase;let result;
   if(action==='status')result={phase,control,serverTime:now()};
   else if(action==='exportPage')result=await exportPage(body,control,deadline);
   else if(action==='cleanupTest'){
    if(phase==='activated')problem(409,'Activated migration is irreversible');
    const value=decodeResult(await rawRead(['EVAL',MIGRATION_CLEANUP_SCRIPT,3,'cafe:seats','cafe:regulars:recent',MIGRATION_CONTROL_KEY,JSON.stringify(cleanup.entry),JSON.stringify(cleanup.regular),MIGRATION_TEST_MESSAGE],deadline));
    if(!value?.ok)problem(409,'Migration cleanup is no longer allowed');result={phase,control,serverTime:now(),seatRemoved:Number(value.seatRemoved)||0,recentRemoved:Number(value.recentRemoved)||0};
   }else{
    const value=decodeResult(await rawRead(['EVAL',MIGRATION_TRANSITION_SCRIPT,1,MIGRATION_CONTROL_KEY,action,randomUUID()],deadline));const changed=controlValue(value?.control);phase=changed.phase;if(value?.ok!==true)problem(409,'Migration transition is not allowed');result={phase,control:changed,serverTime:now()};
   }
   return response(result);
  }catch(error){status=error instanceof MigrationError?error.status:503;return response({error:error instanceof MigrationError?error.message:'Migration source unavailable'},status);}
  finally{if(ACTIONS.has(action)){try{logger({event:'cafe.migration',action,status,phase});}catch{}}}
 }
 async function guard(request){
  if(!enabled())return null;const pathname=new URL(request.url).pathname;
  if(pathname===ADMIN_PATH)return null;
  if(pathname==='/api/health'&&['GET','HEAD'].includes(request.method))return response({ok:true},200,request.method);
  try{const control=await loadControl();if(control.phase==='open')return null;}catch{}
  return response({error:'Café temporarily unavailable during migration'},503,request.method);
 }
 return {handleAdmin,guard};
}
export function makeHandleAdmin({deps={}}={}){return createMigrationControl(deps).handleAdmin;}
export function makeMigrationGuard(deps={}){return createMigrationControl(deps).guard;}
