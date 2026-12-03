import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,chmod,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {withLocalPostgres} from './test-cafe-postgres.mjs';
import {exportRuntimeSnapshot,decodeRow} from '../migration/export-redis.mjs';
import {importSnapshot} from '../migration/import-redis.mjs';
import {activateStage} from '../migration/operate-store.mjs';
import {cafeOperatorPoolOptions} from '../migration/operator-pool.mjs';
const digest=text=>createHash('sha256').update(text).digest('hex');
const canonical=value=>value===null||typeof value!=='object'?JSON.stringify(value):Array.isArray(value)?'['+value.map(canonical).join(',')+']':'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
const receipt=rows=>digest(rows.map(row=>canonical(row)+'\n').join(''));
const isValueRead=sql=>/^\s*SELECT\b/i.test(sql)&&/\bFROM\s+cafe\.entries\b/i.test(sql)&&/\bvalue\b/i.test(sql);
function assertBoundedTrace(trace,{inserts=false,rollback=false}={}){
 let transaction=false,deadlineSet=false,deadlines=0;
 for(const record of trace){
  const sql=record.sql.trim();
  if(/^BEGIN\b/i.test(sql)){assert.equal(transaction,false);transaction=true;deadlineSet=false;}
  if(/^SET\s+LOCAL\s+statement_timeout\s*=\s*'60s'/i.test(sql)){assert.equal(transaction,true,'SET LOCAL must be inside the transaction');deadlineSet=true;deadlines++;}
  if(/^INSERT\s+INTO\s+cafe\.entries\b/i.test(sql)){
   assert.equal(transaction,true);assert.equal(deadlineSet,true,'The migration deadline must precede every data insert');assert.ok(record.parameterBytes<=1024*1024,'Encoded INSERT parameters exceed 1 MiB');
   const bindNumbers=[...sql.matchAll(/\$(\d+)/g)].map(match=>Number(match[1]));assert.ok(Math.max(...bindNumbers)<=100*4,'A data INSERT exceeds 100 rows');
  }
  if(isValueRead(sql)){
   assert.equal(transaction,true);assert.equal(deadlineSet,true,'The migration deadline must precede verification');assert.match(sql,/\bLIMIT\s+8\b/i,'Verification must read bounded pages of eight rows');assert.match(sql,/\bkey(?:\s+COLLATE\s+"C")?\s*>\s*\$\d+/i,'Verification must advance by key rather than offsets');assert.doesNotMatch(sql,/\bOFFSET\b/i);
  }
  if(/^(?:COMMIT|ROLLBACK)\b/i.test(sql)){transaction=false;deadlineSet=false;}
 }
 assert.equal(transaction,false);assert.ok(deadlines>=1,'A transaction-local 60 second statement timeout is required');
 if(inserts)assert.ok(trace.filter(item=>/^\s*INSERT\s+INTO\s+cafe\.entries\b/i.test(item.sql)).length>=2,'The fixture must cross the byte-bounded INSERT batch boundary');
 assert.ok(trace.filter(item=>isValueRead(item.sql)).length>=2,'Verification must actually visit multiple pages');
 if(rollback){assert.ok(trace.some(item=>/^\s*ROLLBACK\b/i.test(item.sql)));assert.ok(!trace.some(item=>/^\s*COMMIT\b/i.test(item.sql)));}
}

test('large PostgreSQL snapshots use byte-bounded writes, keyset verification and transaction-local operator deadlines',async t=>withLocalPostgres(async({migrationConnectionString,command})=>{
 const directory=await mkdtemp(join(tmpdir(),'cafe-bulk-'));await chmod(directory,0o700);const client=new pg.Client(cafeOperatorPoolOptions(migrationConnectionString,{allowLocal:true}));await client.connect();const at=Date.now(),trace=[];let corruptNextVerification=false;
 const query=async(sql,values=[])=>{
  // Deliberately keep only SQL and byte counts. Snapshot contents and connection
  // details never enter the trace or test output.
  trace.push({sql,parameterBytes:Buffer.byteLength(JSON.stringify(values))});
  if(corruptNextVerification&&isValueRead(sql)){
   corruptNextVerification=false;
   await client.query("UPDATE cafe.entries SET value=jsonb_set(value,'{metadata,text}','\"changed inside import transaction\"'::jsonb) WHERE key=$1",['cafe:bulk:12']);
  }
  return client.query(sql,values);
 };
 try{
  // Multibyte text makes a character-count batching bug observable as an actual
  // parameter-byte overflow. Each nested text value is exactly 160 KiB UTF-8.
  const text='é'.repeat(80*1024);assert.equal(Buffer.byteLength(text),160*1024);
  const rawRows=Array.from({length:14},(_,index)=>({key:'cafe:bulk:'+String(index).padStart(2,'0'),type:'string',value:JSON.stringify({index,metadata:{text,nested:{label:'Large local fixture '+index,enabled:true}},items:[index,null,'quoted "text"']}),capturedAt:at,expiresAt:index%2?at+86400000:null}));
  rawRows.push(
   {key:'nicknames',type:'hash',value:['198.51.100.1','"Fixture café"'],capturedAt:at,expiresAt:null},
   {key:'cafe:bulk:recent',type:'list',value:['{"id":1,"message":"First"}','{"id":2,"message":"Second"}'],capturedAt:at,expiresAt:at+3600000},
   {key:'cafe:bulk:presence',type:'zset',value:['member-a',String(at),'member-b',String(at+1)],capturedAt:at,expiresAt:at+1800000},
   {key:'newsletter:latest',type:'string',value:'{"date":"2026-12-02","html":"<p>Local bulk fixture</p>"}',capturedAt:at,expiresAt:null},
   {key:'cafe:bulk:expired',type:'string',value:'"Expired before import"',capturedAt:at-1000,expiresAt:at-500}
  );
  const expected=rawRows.map(decodeRow).filter(row=>row.expiresAt===null||row.expiresAt>at).sort((a,b)=>a.key<b.key?-1:1);assert.ok(Buffer.byteLength(JSON.stringify(rawRows))>2*1024*1024);
  const control={phase:'frozen',id:'bulk-freeze-fixture',frozenAt:at-311000};let position=0;
  const reader=async body=>{
   if(body.action==='status')return {phase:'frozen',control,serverTime:at};
   assert.equal(body.action,'exportPage');assert.equal(body.cursor,position===0?null:String(position));const rows=rawRows.slice(position,position+4);position+=rows.length;
   return {rows,cursor:position<rawRows.length?String(position):null,phase:'frozen',control,serverTime:at,sha256:digest(JSON.stringify(rows))};
  };
  const snapshot=join(directory,'final'),manifest=await exportRuntimeSnapshot({config:{allowExport:true,requireFrozen:true},outputDir:snapshot,reader});assert.equal(manifest.consistent,true);
  const config={target:{stagingId:'cafe-bulk-local-fixture',allowImport:true,allowActivate:true,snapshotSha256:manifest.sha256}};
  const getStage=async()=>(await client.query('SELECT status,snapshot_hash FROM cafe.migration_stages')).rows[0];
  const assertExact=async()=>{
   for(const row of expected){
    const actual=(await client.query('SELECT type,value,CASE WHEN expires_at IS NULL THEN NULL ELSE (extract(epoch FROM expires_at)*1000)::bigint END AS expires_ms FROM cafe.entries WHERE key=$1',[row.key])).rows[0];
    assert.ok(actual,'A snapshot key is missing');assert.equal(actual.type,row.type);assert.deepEqual(actual.value,row.value);assert.equal(actual.expires_ms===null?null:Number(actual.expires_ms),row.expiresAt);
   }
   assert.equal((await client.query('SELECT count(*) AS count FROM cafe.entries')).rows[0].count,String(expected.length));assert.equal(await command('get',['cafe:bulk:expired']),null);
  };
  await t.test('import writes multiple bounded batches and verifies the exact digest, values, types and TTLs',async()=>{
   trace.length=0;const result=await importSnapshot({config,directory:snapshot,query,now:()=>at});assert.equal(result.imported,expected.length);assert.equal(result.expiredExcluded,1);assert.equal(result.targetSha256,receipt(expected));assertBoundedTrace(trace,{inserts:true});await assertExact();
  });
  await t.test('a mismatch on a later verification page rolls back every imported batch and restores prior staging contents',async()=>{
   await command('set',['cafe:prior-staging-marker','Keep this record after rollback']);trace.length=0;corruptNextVerification=true;
   await assert.rejects(importSnapshot({config,directory:snapshot,query,now:()=>at}),/match|verification/i);assertBoundedTrace(trace,{inserts:true,rollback:true});assert.equal((await getStage()).status,'staging');assert.equal(await command('get',['cafe:prior-staging-marker']),'Keep this record after rollback');assert.deepEqual(await command('get',['cafe:bulk:12']),expected.find(row=>row.key==='cafe:bulk:12').value);await command('del',['cafe:prior-staging-marker']);await assertExact();
  });
  await t.test('activation also verifies all keyset pages and rolls back on changed content',async()=>{
   const original=expected.find(row=>row.key==='cafe:bulk:12');await command('set',[original.key,{changed:true}]);trace.length=0;
   await assert.rejects(activateStage({config,directory:snapshot,query,now:()=>at}),/match|verification/i);assertBoundedTrace(trace,{rollback:true});assert.equal((await getStage()).status,'staging');
   trace.length=0;await importSnapshot({config,directory:snapshot,query,now:()=>at});assertBoundedTrace(trace,{inserts:true});trace.length=0;
   const result=await activateStage({config,directory:snapshot,query,now:()=>at});assert.equal(result.active,true);assertBoundedTrace(trace);assert.deepEqual(await getStage(),{status:'active',snapshot_hash:manifest.sha256});await assertExact();
  });
 }finally{await client.end();await rm(directory,{recursive:true,force:true});}
}));
