#!/usr/bin/env node
// Isolated local PostgreSQL tests only. Does not read .env or contact Supabase.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,chmod,readFile,rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
const json=value=>quote(JSON.stringify(value))+'::jsonb';
function execute(file,args,options={}){
 return new Promise((resolve,reject)=>{
  const child=spawn(file,args,{stdio:['pipe','pipe','pipe'],...options});let stdout='',stderr='';
  child.stdout.on('data',v=>stdout+=v);child.stderr.on('data',v=>stderr+=v);
  child.on('error',reject);child.on('close',code=>code===0?resolve(stdout.trim()):reject(new Error(`${file} exited ${code}: ${stderr.trim()}`)));
  child.stdin.end(options.input??'');
 });
}
export async function withLocalPostgres(callback){
 const base=await mkdtemp('/tmp/cafe-pg-');await chmod(base,0o700);
 const data=join(base,'data'),socket=join(base,'sock');await mkdir(socket,{mode:0o700});
 const port=20000+process.pid%30000;let started=false;
 const psqlArgs=['-X','-q','-A','-t','-h',socket,'-p',String(port),'-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'];
 const query=sql=>execute('psql',psqlArgs,{input:sql});
 const rpc=async(sql)=>JSON.parse(await query(`SET ROLE cafe_runtime; SELECT ${sql};`));
 try{
  await execute('initdb',['-D',data,'-A','trust','-U','postgres','--no-locale','--encoding=UTF8']);
  await execute('pg_ctl',['-D',data,'-l',join(base,'postgres.log'),'-o',`-F -c listen_addresses='' -c unix_socket_permissions=0700 -k ${socket} -p ${port}`,'-w','start']);started=true;
  await query('CREATE ROLE anon NOLOGIN;CREATE ROLE authenticated NOLOGIN;CREATE ROLE service_role NOLOGIN BYPASSRLS;CREATE ROLE authenticator NOLOGIN;CREATE ROLE cafe_migrator NOLOGIN NOINHERIT;');
  await query(await readFile(join(root,'migration/cafe-store-schema.sql'),'utf8'));
  // Local-only LOGIN allows the production adapter to run against this private socket.
  await query('ALTER ROLE cafe_runtime LOGIN;ALTER ROLE cafe_migrator LOGIN;');
  const command=(name,args)=>rpc(`cafe.redis_command(${quote(name)},${json(args)})`);
  const script=(name,keys,args)=>rpc(`cafe.redis_script(${quote(name)},${json(keys)},${json(args)})`);
  const entry=async key=>{const result=await query(`SELECT jsonb_build_object('type',type,'value',value,'expiresAt',extract(epoch FROM expires_at)) FROM cafe.entries WHERE key=${quote(key)};`);return result?JSON.parse(result):null;};
  const connectionString=`postgresql://postgres@localhost:${port}/postgres?host=${encodeURIComponent(socket)}`;
  const runtimeConnectionString=`postgresql://cafe_runtime@localhost:${port}/postgres?host=${encodeURIComponent(socket)}`;
  const migrationConnectionString=`postgresql://cafe_migrator@localhost:${port}/postgres?host=${encodeURIComponent(socket)}`;
  return await callback({connectionString,runtimeConnectionString,migrationConnectionString,query,command,script,entry,socket,port});
 }finally{
  if(started) await execute('pg_ctl',['-D',data,'-m','fast','-w','stop']).catch(error=>console.error(error.message));
  await rm(base,{recursive:true,force:true});
 }
}
async function run(){
 await withLocalPostgres(async({query,command,script,entry})=>{
  const check=async(name,fn)=>{await fn();console.log(`PASS ${name}`);};
  const expire=key=>query(`UPDATE cafe.entries SET expires_at=clock_timestamp()-interval '1 second' WHERE key=${quote(key)};`);
  const get=key=>command('get',[key]);
  const set=(key,value,opts)=>command('set',opts?[key,value,opts]:[key,value]);
  await check('schema privé, rôle limité, RLS et isolation des métadonnées',async()=>{
   const roles=JSON.parse(await query("SELECT jsonb_build_object('super',rolsuper,'inherit',rolinherit,'bypass',rolbypassrls,'createRole',rolcreaterole,'createDB',rolcreatedb) FROM pg_roles WHERE rolname='cafe_runtime';"));
   assert.deepEqual(roles,{super:false,inherit:false,bypass:false,createRole:false,createDB:false});
   const security=JSON.parse(await query("SELECT jsonb_build_object('rls',relrowsecurity,'runtime',has_table_privilege('cafe_runtime','cafe.entries','SELECT,INSERT,UPDATE,DELETE'),'stage',has_table_privilege('cafe_runtime','cafe.migration_stages','SELECT'),'publicRPCs',(SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid WHERE n.nspname='public' AND proname LIKE 'cafe_%')) FROM pg_class WHERE oid='cafe.entries'::regclass;"));
   assert.deepEqual(security,{rls:true,runtime:true,stage:false,publicRPCs:0});
   for(const role of ['anon','authenticated']){
    await assert.rejects(query(`SET ROLE ${role};SELECT cafe.redis_command('get','["cafe:x"]'::jsonb);`),/permission denied/);
    await assert.rejects(query(`SET ROLE ${role};SELECT * FROM cafe.entries;`),/permission denied/);
   }
   await assert.rejects(query('SET ROLE cafe_runtime;SELECT * FROM cafe.migration_stages;'),/permission denied/);
   await assert.rejects(command('set',['unrelated:secret',1]),/namespace/);
   await assert.rejects(command(null,['cafe:x']),/Unsupported/);await assert.rejects(script(null,['cafe:x'],[]),/Unsupported/);
   await set('newsletter:latest',{headline:'fixture'});await command('hset',['nicknames',{'127.0.0.1':'Ada'}]);
   assert.deepEqual(await get('newsletter:latest'),{headline:'fixture'});assert.equal(await command('hget',['nicknames','127.0.0.1']),'Ada');
  });
  await check('valeurs JSON natives, types et SET EX/PX/NX atomique',async()=>{
   assert.equal(await get('cafe:missing'),null);assert.equal(await command('hgetall',['cafe:missing']),null);
   const payload={title:'Café',items:[1,true,null,{nested:'yes'}]};assert.equal(await set('cafe:json',payload,{ex:60}),'OK');assert.deepEqual(await get('cafe:json'),payload);
   assert.ok((await entry('cafe:json')).expiresAt>Date.now()/1000+55);
   assert.equal(await set('cafe:json','replacement'),'OK');assert.equal((await entry('cafe:json')).expiresAt,null);
   await set('cafe:null',null);assert.equal(await set('cafe:null','blocked',{nx:true}),null);
   await set('cafe:expired',1,{ex:60});await expire('cafe:expired');assert.equal(await set('cafe:expired',2,{nx:true,px:120000}),'OK');assert.ok((await entry('cafe:expired')).expiresAt>Date.now()/1000+110);
   const results=await Promise.all(Array.from({length:16},(_,i)=>set('cafe:nx-race',i,{nx:true,ex:10})));
   assert.equal(results.filter(v=>v==='OK').length,1);assert.equal(results.filter(v=>v===null).length,15);
   assert.deepEqual(await command('mget',['cafe:json','cafe:missing','cafe:null']),['replacement',null,null]);
   assert.equal(await command('del',['cafe:null','cafe:missing','cafe:null']),1);
   await assert.rejects(command('set',['cafe:bad-ex',1,{ex:0}]),/positive/);
   await command('hset',['cafe:wrongtype',{f:1}]);await assert.rejects(get('cafe:wrongtype'),/WRONGTYPE/);
  });
  await check('INCR et HSET concurrents sans perte de participants',async()=>{
   await set('cafe:counter',0,{ex:120});const expiry=(await entry('cafe:counter')).expiresAt;
   const increments=await Promise.all(Array.from({length:24},()=>command('incr',['cafe:counter'])));assert.equal(new Set(increments).size,24);assert.equal(await get('cafe:counter'),24);assert.equal((await entry('cafe:counter')).expiresAt,expiry);
   await Promise.all(Array.from({length:24},(_,i)=>command('hset',['cafe:seats',{['seat'+i]:{nickname:'Visitor '+i,lastSeen:Date.now()}}])));
   const seats=await command('hgetall',['cafe:seats']);assert.equal(Object.keys(seats).length,24);assert.equal(seats.seat7.nickname,'Visitor 7');
   assert.equal(await command('hset',['cafe:seats',{seat7:{nickname:'Updated'}}]),0);assert.equal(await command('hdel',['cafe:seats','seat7','missing','seat7']),1);assert.equal(await command('hget',['cafe:seats','seat7']),null);
   await set('cafe:max',9007199254740991);await assert.rejects(command('incr',['cafe:max']),/precision/);assert.equal(await get('cafe:max'),9007199254740991);
  });
  await check('listes messages et présence triée avec scores et bornes inclusives',async()=>{
   assert.equal(await command('lpush',['cafe:messages',{id:1},{id:2},{id:3}]),3);assert.deepEqual(await command('lrange',['cafe:messages',0,-1]),[{id:3},{id:2},{id:1}]);
   assert.deepEqual(await command('lrange',['cafe:messages',-2,-1]),[{id:2},{id:1}]);assert.equal(await command('ltrim',['cafe:messages',0,1]),'OK');assert.deepEqual(await command('lrange',['cafe:messages',0,-1]),[{id:3},{id:2}]);
   for(const [member,score] of [['b',20],['a',20],['old',5],['new',30]]) assert.equal(await command('zadd',['cafe:online',{score,member}]),1);
   assert.equal(await command('zadd',['cafe:online',{score:20,member:'a'}]),0);
   assert.deepEqual(await command('zrange',['cafe:online',0,-1,{withScores:true}]),['old',5,'a',20,'b',20,'new',30]);
   assert.equal(await command('zremrangebyscore',['cafe:online',0,20]),3);assert.deepEqual(await command('zrange',['cafe:online',0,-1]),['new']);
   assert.equal(await command('zremrangebyscore',['cafe:online',0,30]),1);assert.equal(await entry('cafe:online'),null);
  });
  await check('verrou CafeNews : propriétaire exact, expiration et libération',async()=>{
   await set('cafe:news:lock','owner',{nx:true,ex:20});assert.equal(await script('unlock',['cafe:news:lock'],['other']),0);assert.equal(await get('cafe:news:lock'),'owner');
   assert.equal(await script('unlock',['cafe:news:lock'],['owner']),1);assert.equal(await get('cafe:news:lock'),null);
   await set('cafe:news:lock','expired',{ex:20});await expire('cafe:news:lock');assert.equal(await script('unlock',['cafe:news:lock'],['expired']),0);
   await assert.rejects(script('unlock',['foreign:key'],['owner']),/namespace/);
  });
  await check('trends_start : un seul démarrage et échéances fixes',async()=>{
   const keys=['cafe:trial:current','cafe:trial:summary'];const args=[JSON.stringify({id:'trial-1',mode:'bounded'}),JSON.stringify({seen:0}),'120'];
   const starts=await Promise.all(Array.from({length:8},()=>script('trends_start',keys,args)));assert.equal(starts.reduce((a,b)=>a+b,0),1);
   assert.deepEqual(await get(keys[0]),{id:'trial-1',mode:'bounded'});assert.ok((await entry(keys[0])).expiresAt>Date.now()/1000+110);assert.ok(Math.abs((await entry(keys[0])).expiresAt-(await entry(keys[1])).expiresAt)<1);
   await expire(keys[0]);assert.equal(await script('trends_start',keys,[JSON.stringify({id:'trial-2'}),'{}','120']),1);
  });
  await check('trends_claim et finish : jetons, idempotence, transaction et durabilité',async()=>{
   const keys=['cafe:t:lock','cafe:t:slot','cafe:t:summary','cafe:t:report'];await set(keys[0],'token',{px:120000});
   const claim=['token',JSON.stringify({status:'running',slot:2}),JSON.stringify({count:1}),'120',JSON.stringify({status:'running'}),'continuous'];
   assert.equal(await script('trends_claim',keys,['wrong',...claim.slice(1)]),0);assert.equal(await entry(keys[1]),null);
   const claims=await Promise.all(Array.from({length:6},()=>script('trends_claim',keys,claim)));assert.equal(claims.reduce((a,b)=>a+b,0),1);assert.equal((await entry(keys[2])).expiresAt,null);assert.ok((await entry(keys[1])).expiresAt>Date.now()/1000+110);
   const finishKeys=[...keys,'cafe:t:area:latest'];const finish=['token',JSON.stringify({status:'success',slot:2}),JSON.stringify({count:2}),'120',JSON.stringify({status:'success',compact:true}),JSON.stringify({area:'ai',items:[1]}),'continuous'];
   await assert.rejects(script('trends_finish',finishKeys,[...finish.slice(0,5),'not JSON','continuous']),/invalid input syntax for type json/);assert.equal((await get(keys[1])).status,'running');assert.deepEqual(await get(keys[2]),{count:1});
   assert.equal(await script('trends_finish',finishKeys,['wrong',...finish.slice(1)]),0);assert.equal(await script('trends_finish',finishKeys,finish),1);
   assert.equal((await get(keys[1])).status,'success');assert.deepEqual(await get(keys[3]),{status:'success',compact:true});assert.equal((await entry(keys[2])).expiresAt,null);assert.equal((await entry(finishKeys[4])).expiresAt,null);assert.equal(await script('trends_finish',finishKeys,finish),0);
   const bounded=['cafe:b:lock','cafe:b:slot','cafe:b:summary','cafe:b:report','cafe:b:latest'];await set(bounded[0],'token');
   assert.equal(await script('trends_claim',bounded.slice(0,4),[...claim.slice(0,-1),'bounded']),1);assert.equal(await script('trends_finish',bounded,[...finish.slice(0,-1),'bounded']),1);
   for(const key of bounded.slice(1)) assert.ok((await entry(key)).expiresAt>Date.now()/1000+110);
  });
  await check('trends_activate : PERSIST, résumé préservé et EXPIREAT historique',async()=>{
   const keys=['cafe:a:lock','cafe:a:current','cafe:a:summary','cafe:a:latest','cafe:a:s0','cafe:a:r0','cafe:a:s1','cafe:a:r1'];await set(keys[0],'owner');await set(keys[1],{id:'same',mode:'bounded'},{ex:60});await set(keys[2],{count:17},{ex:60});
   for(const key of keys.slice(3))await set(key,{original:key},{ex:60});
   const future=Math.floor(Date.now()/1000)+300,past=Math.floor(Date.now()/1000)-1;
   const args=['owner',JSON.stringify({id:'same',mode:'continuous'}),JSON.stringify({count:0}),'1',JSON.stringify([future,past])];
   assert.equal(await script('trends_activate',keys,['wrong',...args.slice(1)]),0);
   assert.equal(await script('trends_activate',keys,['owner',JSON.stringify({id:'different'}),...args.slice(2)]),0);assert.equal((await get(keys[1])).mode,'bounded');
   assert.equal(await script('trends_activate',keys,args),1);assert.equal((await get(keys[1])).mode,'continuous');assert.deepEqual(await get(keys[2]),{count:17});
   for(const key of keys.slice(1,4))assert.equal((await entry(key)).expiresAt,null);
   for(const key of keys.slice(4,6))assert.equal((await entry(key)).expiresAt,future);
   for(const key of keys.slice(6))assert.equal(await entry(key),null);
   const missingKeys=['cafe:a:lock','cafe:empty:current','cafe:empty:summary'];assert.equal(await script('trends_activate',missingKeys,['owner','{"id":"new"}','{"count":0}','0','[]']),1);assert.deepEqual(await get(missingKeys[2]),{count:0});
  });
  await check('nettoyage physique borné et requête MGET de 1008 créneaux',async()=>{
   await query("INSERT INTO cafe.entries(key,type,value,expires_at) SELECT 'cafe:prune:'||g,'string','1'::jsonb,clock_timestamp()-interval '1 day' FROM generate_series(1,250) g;");
   await set('cafe:prune:trigger',1);const remain=Number(await query("SELECT count(*) FROM cafe.entries WHERE key LIKE 'cafe:prune:%' AND expires_at<clock_timestamp();"));assert.equal(remain,150);
   const pruned=Number(await query('SET ROLE cafe_runtime; SELECT cafe.prune_expired(200);'));assert.equal(pruned,150);
   await assert.rejects(query('SET ROLE cafe_runtime; SELECT cafe.prune_expired(201);'),/between 1 and 200/);
   await query("INSERT INTO cafe.entries(key,type,value,expires_at) SELECT 'cafe:nested-prune:'||g,'string','1'::jsonb,clock_timestamp()-interval '1 day' FROM generate_series(1,250) g;");
   assert.equal(await script('trends_start',['cafe:nested:current','cafe:nested:summary'],['{\"id\":\"nested\"}','{}','120']),1);
   assert.equal(Number(await query("SELECT count(*) FROM cafe.entries WHERE key LIKE 'cafe:nested-prune:%';")),150);
   const values=await command('mget',Array.from({length:1008},(_,i)=>'cafe:slots:'+i));assert.equal(values.length,1008);assert.ok(values.every(v=>v===null));
  });
  await check('application idempotente par un administrateur non-superuser',async()=>{
   await query('DROP SCHEMA cafe CASCADE;DROP ROLE cafe_runtime;CREATE ROLE migration_tester CREATEROLE;GRANT CREATE ON DATABASE postgres TO migration_tester;');
   const schema=await readFile(join(root,'migration/cafe-store-schema.sql'),'utf8');
   await query('SET ROLE migration_tester;'+schema);await query('SET ROLE migration_tester;'+schema);
   assert.equal(await command('set',['cafe:restricted-migration','ok']),'OK');
  });
 });
 console.log('PostgreSQL local : tous les contrôles passent; cluster temporaire supprimé.');
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){run().catch(error=>{console.error(error.stack);process.exitCode=1;});}
