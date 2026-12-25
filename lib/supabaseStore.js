import {createHash} from 'node:crypto';
import pg from 'pg';
import {storageValue as jsonValue} from './storageCodec.js';
import {StorageUnavailableError} from './storagePolicy.js';

// Every SQL statement is fixed. Lua from the existing stores is recognized,
// never evaluated or interpolated into SQL.
const SCRIPT_OPERATIONS=new Map([
 ['39a12c1ac7b1ef970c4a7f38ece0bc8e96c8d7f6e53bef626cfb0552e70cbd39','thread_mutate'],
 ['186c871f38d58b4f3707ca1ef68ffe261394bc71ba97bd8e7098d0d35e4f0dab','trends_start'],
 ['c0ebea6158971cdaac3de4bb63714183314016e683ec084449fe8353ffa7d8dc','trends_activate'],
 ['5155cd27fca5cc21e585681a2ba9296e769ff399de879e21c1118b0ff3e92ed6','unlock'],
 ['32be2c7e8796ef54d3cb4176f6e3b818cc2983fdc8c79c82a3e412906fe4fc0b','trends_claim'],
 ['1ff2710a21c38937b814610c038c1aadf20e4062eb7db064406c81e07a57ed91','trends_finish']
]);
export function identifyStorageScript(script){
 if(typeof script!=='string'||script.length>20000)throw Error('Unsupported Café storage script');
 const operation=SCRIPT_OPERATIONS.get(createHash('sha256').update(script.replace(/\s+/g,'')).digest('hex'));
 if(!operation)throw Error('Unsupported Café storage script');return operation;
}
export function validCafeKey(key){return typeof key==='string'&&key.length>0&&key.length<=4096&&(key.startsWith('cafe:')||key==='newsletter:latest'||key==='nicknames')&&!key.includes('\0');}
function key(value){if(!validCafeKey(value))throw Error('Invalid Café storage key');return value;}
function field(value){if(typeof value!=='string'&&typeof value!=='number'||String(value).length>4096||String(value).includes('\0'))throw Error('Invalid Café storage field');return String(value);}
const integer=value=>{if(!Number.isSafeInteger(value))throw Error('Invalid Café storage integer');return value;};
// The role has a connection limit. In a burst the pooler asks for more and
// Postgres refuses the login, so the statement never started: repeating it
// cannot write twice. Any other error may follow a started statement.
const REFUSAL_WAITS_MS=[120,350,900];
export function isConnectionRefusal(error){return error?.code==='53300'||/too many connections for role|remaining connection slots/i.test(String(error?.message||''));}
// Only a fixed code reaches the logs, never the message, key or values.
function safeStorageCode(error){
 if(isConnectionRefusal(error))return 'TOO_MANY_CONNECTIONS';
 if(typeof error?.code==='string'&&/^([0-9A-Z]{5}|E[A-Z]{3,20})$/.test(error.code))return error.code;
 return {'Query read timeout':'QUERY_TIMEOUT','Connection terminated unexpectedly':'CONNECTION_LOST','timeout exceeded when trying to connect':'CONNECT_TIMEOUT','Connection terminated due to connection timeout':'CONNECT_TIMEOUT','Missing storage result':'MISSING_RESULT'}[error?.message]||'UNKNOWN';
}
export function createSupabaseStore({query}={}){
 if(typeof window!=='undefined'||typeof query!=='function')throw Error('Café storage requires a server connection');
 async function execute(sql,values){
  for(let attempt=0;;attempt++){
   try{const result=await query(sql,values);if(!result?.rows?.length||!Object.hasOwn(result.rows[0],'result'))throw Error('Missing storage result');return result.rows[0].result;}
   catch(error){
    const wait=isConnectionRefusal(error)?REFUSAL_WAITS_MS[attempt]:undefined;
    console.warn('cafe.storage.'+(wait===undefined?'failure':'retry'),safeStorageCode(error));
    if(wait===undefined)throw new StorageUnavailableError();
    await new Promise(resolve=>setTimeout(resolve,wait*(1+Math.random()/2)));
   }
  }
 }
 const command=(name,args)=>execute('SELECT cafe.redis_command($1::text,$2::jsonb) AS result',[name,JSON.stringify(args)]);
 const store={
  get:value=>command('get',[key(value)]),
  set(value,data,options={}){if(!options||Array.isArray(options)||Object.keys(options).some(name=>!['ex','px','nx'].includes(name)))throw Error('Unsupported Café storage option');if(options.ex!==undefined&&(integer(options.ex)<1)||options.px!==undefined&&(integer(options.px)<1)||options.ex!==undefined&&options.px!==undefined||options.nx!==undefined&&options.nx!==true)throw Error('Invalid Café expiry or lock option');return command('set',[key(value),jsonValue(data),options]);},
  del:(...values)=>command('del',values.map(key)),
  mget:(...values)=>command('mget',values.map(key)),
  incr:value=>command('incr',[key(value)]),
  hget:(value,name)=>command('hget',[key(value),field(name)]),
  hgetall:value=>command('hgetall',[key(value)]),
  hset(value,fields){if(!fields||typeof fields!=='object'||Array.isArray(fields))throw Error('Invalid Café storage hash');return command('hset',[key(value),Object.fromEntries(Object.entries(fields).map(([name,data])=>[field(name),jsonValue(data)]))]);},
  hdel:(value,...fields)=>command('hdel',[key(value),...fields.map(field)]),
  lpush:(value,...items)=>command('lpush',[key(value),...items.map(jsonValue)]),
  lrange:(value,start,end)=>command('lrange',[key(value),integer(start),integer(end)]),
  ltrim:(value,start,end)=>command('ltrim',[key(value),integer(start),integer(end)]),
  zadd(value,entry){if(!entry||!Number.isFinite(entry.score)||typeof entry.member!=='string')throw Error('Invalid Café sorted-set entry');return command('zadd',[key(value),{score:entry.score,member:entry.member}]);},
  zremrangebyscore(value,start,end){if(!Number.isFinite(start)||!Number.isFinite(end))throw Error('Invalid Café score range');return command('zremrangebyscore',[key(value),start,end]);},
  zrange(value,start,end,options={}){if(!options||Object.keys(options).some(name=>name!=='withScores')||options.withScores!==undefined&&typeof options.withScores!=='boolean')throw Error('Unsupported Café sorted-set option');return command('zrange',[key(value),integer(start),integer(end),options]);},
  eval(script,keys,args){const operation=identifyStorageScript(script);if(!Array.isArray(keys)||!Array.isArray(args)||keys.length>2048||args.length>2048)throw Error('Invalid Café transaction');return execute('SELECT cafe.redis_script($1::text,$2::jsonb,$3::jsonb) AS result',[operation,JSON.stringify(keys.map(key)),JSON.stringify(args)]);}
 };
 return Object.freeze(store);
}
export function cafePoolOptions(value,{allowLocal=false,ca}={}){
 let url;try{url=new URL(value);}catch{throw Error('Café database is not configured');}
 if(!['postgres:','postgresql:'].includes(url.protocol)||url.hash||!url.hostname)throw Error('Invalid Café database configuration');
 const local=['127.0.0.1','localhost','[::1]'].includes(url.hostname);if(local&&!allowLocal)throw Error('Café database requires secure remote transport');
 if(!local&&['disable','allow','prefer','no-verify'].includes(url.searchParams.get('sslmode')))throw Error('Café database requires verified TLS');
 for(const option of ['sslmode','sslcert','sslkey','sslrootcert','sslpassword','uselibpqcompat'])url.searchParams.delete(option);
 if(ca!==undefined&&(typeof ca!=='string'||ca.length>100000||!ca.includes('-----BEGIN CERTIFICATE-----')||!ca.includes('-----END CERTIFICATE-----')))throw Error('Invalid Café database CA');
 return {connectionString:url.href,ssl:local?false:{rejectUnauthorized:true,...(ca?{ca}:{})},max:3,idleTimeoutMillis:10000,connectionTimeoutMillis:10000,statement_timeout:10000,query_timeout:12000,application_name:'cafedinelli',allowExitOnIdle:true};
}
let singleton=null,scope=null,pool=null;
export async function closeSupabaseStore(){const active=pool;singleton=null;scope=null;pool=null;await active?.end();}
export function getSupabaseStore(env=process.env){
 if(typeof window!=='undefined')throw Error('Café storage is server-only');
 if(!env.CAFE_DATABASE_URL)throw Error('Café database is not configured');
 const current=env.CAFE_DATABASE_URL+'\0'+(env.CAFE_DATABASE_CA||'');
 if(scope!==current){const options=cafePoolOptions(env.CAFE_DATABASE_URL,{allowLocal:env.NODE_ENV==='test',ca:env.CAFE_DATABASE_CA});const previous=pool;pool=new pg.Pool(options);pool.on('error',()=>{});const active=pool;singleton=createSupabaseStore({query:(sql,values)=>active.query(sql,values)});scope=current;void previous?.end().catch(()=>{});}
 return singleton;
}
