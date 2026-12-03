import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,chmod,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {withLocalPostgres} from './test-cafe-postgres.mjs';
import {exportRuntimeSnapshot,verifySnapshot} from '../migration/export-redis.mjs';
import {importSnapshot} from '../migration/import-redis.mjs';
import {activateStage,cleanupTestPostgres} from '../migration/operate-store.mjs';
import {cafePoolOptions} from '../lib/supabaseStore.js';
const literal='Test technique — migration Supabase';
const sha256=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function withOperator(callback){
 return withLocalPostgres(async context=>{
  const client=new pg.Client(cafePoolOptions(context.migrationConnectionString,{allowLocal:true}));await client.connect();
  try{return await callback({...context,query:(sql,values)=>client.query(sql,values)});}finally{await client.end();}
 });
}
async function finalSnapshot(parent,name,at){
 const control={phase:'frozen',id:'local-freeze-fixture',frozenAt:at-311000};
 const rows=[
  {key:'cafe:canonical:initial',type:'string',value:'{"message":"Original canonical record"}',capturedAt:at,expiresAt:null},
  {key:'newsletter:latest',type:'string',value:'{"date":"2026-12-02","html":"<p>Real local fixture</p>"}',capturedAt:at,expiresAt:null},
  {key:'nicknames',type:'hash',value:['198.51.100.1','"Fixture"'],capturedAt:at,expiresAt:null},
  {key:'cafe:original:list',type:'list',value:['{"id":1}','{"id":2}'],capturedAt:at,expiresAt:null},
  {key:'cafe:original:presence',type:'zset',value:['fixture-member',String(at)],capturedAt:at,expiresAt:at+1800000},
  {key:'cafe:expired:fixture',type:'string',value:'"already expired"',capturedAt:at-1000,expiresAt:at-500}
 ];
 let page=0;const reader=async body=>{
  if(body.action==='status')return {phase:'frozen',control,serverTime:at};
  assert.equal(body.action,'exportPage');assert.equal(body.cursor,page===0?null:'local-next-page');const part=page++===0?rows.slice(0,3):rows.slice(3);
  return {rows:part,cursor:page===1?'local-next-page':null,phase:'frozen',control,serverTime:at,sha256:sha256(part)};
 };
 const directory=join(parent,name),manifest=await exportRuntimeSnapshot({config:{allowExport:true,requireFrozen:true},outputDir:directory,reader});
 assert.equal(manifest.consistent,true);assert.deepEqual(manifest.sourceControl,control);assert.equal((await verifySnapshot(directory)).rows.length,rows.length);
 return {directory,manifest,rows};
}

test('operator activates only the pinned final frozen snapshot and never overwrites a live target',async t=>withOperator(async({query,command})=>{
 const parent=await mkdtemp(join(tmpdir(),'cafe-operator-'));await chmod(parent,0o700);const at=Date.now();
 try{
  const {directory,manifest}=await finalSnapshot(parent,'final',at),config={target:{stagingId:'cafe-local-operator-fixture',allowImport:true,allowActivate:true,snapshotSha256:manifest.sha256}};
  await importSnapshot({config,directory,query,now:()=>at});
  const status=async()=>{const result=await query('SELECT stage_id,snapshot_hash,status FROM cafe.migration_stages');return result.rows;};
  await t.test('authorization, pinned SHA, consistent flag and frozen phase are mandatory before activation',async()=>{
   let queries=0;const forbidden=async()=>{queries++;throw Error('Unauthorized action touched the database');};
   await assert.rejects(activateStage({config:{target:{...config.target,allowActivate:false}},directory,query:forbidden}),/pinned activation/);
   await assert.rejects(activateStage({config:{target:{...config.target,snapshotSha256:'0'.repeat(64)}},directory,query:forbidden}),/verified final frozen/);
   for(const [label,patch] of [['inconsistent',{consistent:false}],['open',{sourceControl:{...manifest.sourceControl,phase:'open'}}]]){
    const other=join(parent,label);await mkdir(other,{mode:0o700});await writeFile(join(other,'rows.jsonl'),await readFile(join(directory,'rows.jsonl')),{mode:0o600});await writeFile(join(other,'manifest.json'),JSON.stringify({...manifest,...patch}),{mode:0o600});
    await assert.rejects(activateStage({config,directory:other,query:forbidden}),/verified final frozen/);
   }
   assert.equal(queries,0);assert.equal((await status())[0].status,'staging');
  });
  await t.test('stage identity and actual content must still match, with rollback on any mismatch',async()=>{
   await assert.rejects(activateStage({config:{target:{...config.target,stagingId:'another-stage-fixture'}},directory,query,now:()=>at}),/Stage or snapshot changed/);
   await command('set',['cafe:canonical:initial',{message:'Changed during staging'}]);
   await assert.rejects(activateStage({config,directory,query,now:()=>at}),/content does not match/);assert.equal((await status())[0].status,'staging');
   assert.deepEqual(await command('get',['cafe:canonical:initial']),{message:'Changed during staging'});
   await importSnapshot({config,directory,query,now:()=>at});
  });
  await t.test('activation confirms active status; repeat confirmation preserves new canonical writes',async()=>{
   const result=await activateStage({config,directory,query,now:()=>at});assert.deepEqual(result,{active:true,stagingId:config.target.stagingId,snapshotSha256:manifest.sha256});
   assert.deepEqual(await status(),[{stage_id:config.target.stagingId,snapshot_hash:manifest.sha256,status:'active'}]);
   await command('set',['cafe:canonical:after-activation',{message:'Do not replace this live record'}]);await command('hset',['nicknames',{'198.51.100.2':'Live participant'}]);
   assert.deepEqual(await activateStage({config,directory,query,now:()=>at+100}),result);assert.deepEqual(await command('get',['cafe:canonical:after-activation']),{message:'Do not replace this live record'});assert.equal(await command('hget',['nicknames','198.51.100.2']),'Live participant');
  });
  await t.test('the importer refuses an active database and preserves all live changes',async()=>{
   await assert.rejects(importSnapshot({config,directory,query,now:()=>at+100}),/active/);assert.equal((await status())[0].status,'active');assert.deepEqual(await command('get',['cafe:canonical:after-activation']),{message:'Do not replace this live record'});
  });
 }finally{await rm(parent,{recursive:true,force:true});}
}));

test('operator cleanup removes only the exact technical message and remains safe on retries',async t=>withOperator(async({query,command,runtimeConnectionString})=>{
 const config={target:{allowCleanupTest:true}},at=Date.now(),entry={id:2,sessionId:'local-cleanup-session',message:literal,timestamp:at},regular={id:2,nickname:'Operator fixture',message:literal,timestamp:at+7};
 const otherSeat={id:3,sessionId:'real-visitor',message:'Keep this real message',timestamp:at},otherRegular={id:3,nickname:'Real visitor',message:'Keep this real message',timestamp:at},similar={...regular,timestamp:at+8};
 const read=async()=>({seats:await command('hgetall',['cafe:seats']),recent:await command('lrange',['cafe:regulars:recent',0,-1]),total:await command('get',['cafe:regulars:total'])});
 const seed=async({testEntry=entry,recent=[regular,similar,otherRegular]}={})=>{
  await command('del',['cafe:seats','cafe:regulars:recent']);await command('hset',['cafe:seats',{'2':{...testEntry,ip:'198.51.100.1'},'3':otherSeat}]);await command('lpush',['cafe:regulars:recent',...recent.toReversed()]);await command('set',['cafe:regulars:total',73]);
 };
 await t.test('cleanup authorization and full identifying fields are required without changing data',async()=>{
  await seed();const before=await read();let touched=0;await assert.rejects(cleanupTestPostgres({config:{},entry,regular,query:async()=>{touched++;}}),/authorization/);assert.equal(touched,0);
  for(const bad of [{...entry,id:undefined},{...entry,id:7},{...entry,message:'Keep this real message'},{...entry,sessionId:''},{...entry,timestamp:-1}])await assert.rejects(cleanupTestPostgres({config,entry:bad,regular,query}),/Invalid exact migration test/);
  await assert.rejects(cleanupTestPostgres({config,entry,regular:{...regular,nickname:undefined},query}),/Invalid exact migration test/);assert.deepEqual(await read(),before);
 });
 await t.test('one exact regular and matching seat are removed; receipts make exact retries idempotent',async()=>{
  const result=await cleanupTestPostgres({config,entry,regular,query});assert.deepEqual(result,{seatRemoved:1,recentRemoved:1});const after=await read();assert.deepEqual(after.seats,{'3':otherSeat});assert.deepEqual(after.recent,[similar,otherRegular]);assert.equal(after.total,73);
  assert.deepEqual(await cleanupTestPostgres({config,entry,regular,query}),result);assert.deepEqual(await read(),after);
 });
 await t.test('an exact duplicate recent record survives; a repeated request cannot remove another copy',async()=>{
  const nextEntry={...entry,timestamp:at+100},nextRegular={...regular,timestamp:at+107};await seed({testEntry:nextEntry,recent:[nextRegular,otherRegular,nextRegular]});
  const result=await cleanupTestPostgres({config,entry:nextEntry,regular:nextRegular,query});assert.deepEqual(result,{seatRemoved:1,recentRemoved:1});const after=await read();assert.deepEqual(after.recent,[otherRegular,nextRegular]);assert.equal(after.total,73);
  assert.deepEqual(await cleanupTestPostgres({config,entry:nextEntry,regular:nextRegular,query}),result);assert.deepEqual(await read(),after);
 });
 await t.test('a new session, changed timestamp or changed message can never be removed as the old test seat',async()=>{
  for(const [i,change] of [{sessionId:'new-owner'},{timestamp:at+999},{message:'Keep the replacement message'}].entries()){
   const expected={...entry,timestamp:at+200+i},replacement={...expected,...change};await seed({testEntry:replacement,recent:[otherRegular]});const before=await read();const result=await cleanupTestPostgres({config,entry:expected,query});assert.deepEqual(result,{seatRemoved:0,recentRemoved:0});assert.deepEqual(await read(),before);
  }
 });
 await t.test('only the scoped migrator can execute cleanup; runtime has no operator privileges',async()=>{
  const rights=(await query("SELECT has_function_privilege('cafe_runtime','cafe.cleanup_migration_test(jsonb,jsonb)','EXECUTE') AS runtime, has_function_privilege('cafe_migrator','cafe.cleanup_migration_test(jsonb,jsonb)','EXECUTE') AS migrator")).rows[0];assert.deepEqual(rights,{runtime:false,migrator:true});
  const runtime=new pg.Client(cafePoolOptions(runtimeConnectionString,{allowLocal:true}));await runtime.connect();try{await assert.rejects(cleanupTestPostgres({config,entry,regular,query:(sql,values)=>runtime.query(sql,values)}),error=>error.code==='42501');await assert.rejects(runtime.query('SELECT * FROM cafe.migration_stages'),error=>error.code==='42501');}finally{await runtime.end();}
 });
}));
