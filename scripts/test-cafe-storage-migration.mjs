import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,chmod,rm,stat,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import pg from 'pg';
import {withLocalPostgres} from './test-cafe-postgres.mjs';
import {exportSnapshot,exportRuntimeSnapshot,verifySnapshot,readPrivateConfig,privateOutput,decodeRow,createUpstashReader,createRuntimeReader} from '../migration/export-redis.mjs';
import {importSnapshot} from '../migration/import-redis.mjs';
import {createMigrationControl} from '../lib/cafeMigrationControl.js';
import {cafePoolOptions} from '../lib/supabaseStore.js';
const rawFixtures=now=>new Map([
 ['newsletter:latest',['string',-1,now,JSON.stringify({date:'2026-12-02',html:'<p>Fixture café</p>'})]],
 ['nicknames',['hash',-1,now,['198.51.100.11','"Test café"','198.51.100.12','"Other"']]],
 ['cafe:regulars:recent',['list',-1,now,['{"name":"First"}','{"name":"Second"}']]],
 ['cafe:presence',['zset',60000,now,['198.51.100.11|a',String(now),'198.51.100.12|b',String(now+1)]]],
 ['cafe:trends-trial:v1:current',['string',-1,now,JSON.stringify({id:'fixture-continuous',mode:'continuous',endsAt:null,startedAt:now-86400000})]],
 ['cafe:expires-during-import',['string',0,now,'"temporary"']]
]);
function fakeReader(rows){return async command=>{if(command[0]==='SCAN')return ['0',[...rows.keys()].filter(key=>key.startsWith('cafe:'))];if(command[0]==='EVAL')return rows.get(command[3])||['none',-2,Date.now(),null];throw Error('Unexpected fixture source command');};}

test('export and actual PostgreSQL rehearsal preserve raw hashes, all Redis types and absolute expiries without activating the target',async()=>withLocalPostgres(async({migrationConnectionString,command,query:admin})=>{
 const directory=await mkdtemp(join(tmpdir(),'cafe-migration-'));await chmod(directory,0o700);const outputDir=join(directory,'snapshot'),now=Date.now(),rows=rawFixtures(now),client=new pg.Client(cafePoolOptions(migrationConnectionString,{allowLocal:true}));await client.connect();try{
  const manifest=await exportSnapshot({config:{allowExport:true},outputDir,reader:fakeReader(rows)});assert.equal(manifest.count,6);assert.equal(manifest.consistent,false);assert.deepEqual(manifest.countsByType,{string:3,hash:1,list:1,zset:1});assert.equal((await stat(outputDir)).mode&0o077,0);assert.equal((await stat(join(outputDir,'rows.jsonl'))).mode&0o077,0);assert.equal((await stat(join(outputDir,'manifest.json'))).mode&0o077,0);assert.equal((await verifySnapshot(outputDir)).manifest.sha256,manifest.sha256);
  const config={target:{allowImport:true,stagingId:'cafe-local-rehearsal-only'}},query=(sql,values)=>client.query(sql,values);const result=await importSnapshot({config,directory:outputDir,query,now:()=>now+100});assert.equal(result.active,false);assert.equal(result.imported,5);assert.equal(result.expiredExcluded,1);assert.equal(result.snapshotSha256,manifest.sha256);
  assert.deepEqual(await command('get',['newsletter:latest']),{date:'2026-12-02',html:'<p>Fixture café</p>'});assert.equal(await command('hget',['nicknames','198.51.100.11']),'Test café');assert.deepEqual(await command('lrange',['cafe:regulars:recent',0,-1]),[{name:'First'},{name:'Second'}]);assert.deepEqual(await command('zrange',['cafe:presence',0,-1,{withScores:true}]),['198.51.100.11|a',now,'198.51.100.12|b',now+1]);assert.equal((await command('get',['cafe:trends-trial:v1:current'])).endsAt,null);
  const expiry=(await client.query("SELECT (extract(epoch FROM expires_at)*1000)::bigint AS expiry FROM cafe.entries WHERE key='cafe:presence'")).rows[0].expiry;assert.equal(Number(expiry),now+60000);assert.equal((await importSnapshot({config,directory:outputDir,query,now:()=>now+100})).targetSha256,result.targetSha256);
  await client.query("UPDATE cafe.migration_stages SET status='active'");await command('set',['cafe:post-cutover','Keep canonical data']);await assert.rejects(importSnapshot({config,directory:outputDir,query,now:()=>now+100}),/active/);assert.equal(await command('get',['cafe:post-cutover']),'Keep canonical data');assert.equal((await client.query('SELECT status FROM cafe.migration_stages')).rows[0].status,'active');
  await assert.rejects(admin("SET ROLE cafe_runtime;SELECT * FROM cafe.migration_stages;"),/permission denied/);
 }finally{await client.end();await rm(directory,{recursive:true,force:true});}
}));
test('migration tools fail closed for unauthorized export/import, public artifacts, checksum edits and foreign namespaces',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'cafe-migration-guards-'));await chmod(directory,0o700);try{
  await assert.rejects(exportSnapshot({config:{},outputDir:join(directory,'unauthorized'),reader:fakeReader(new Map())}),/authorization/);assert.throws(()=>privateOutput(new URL('../data',import.meta.url).pathname),/outside/);
  const snapshot=join(directory,'snapshot');await exportSnapshot({config:{allowExport:true},outputDir:snapshot,reader:fakeReader(rawFixtures(Date.now()))});const content=await readFile(join(snapshot,'rows.jsonl'),'utf8');await writeFile(join(snapshot,'rows.jsonl'),content+'{}\n',{mode:0o600});await assert.rejects(verifySnapshot(snapshot),/integrity/);await writeFile(join(snapshot,'rows.jsonl'),content,{mode:0o600});await chmod(join(snapshot,'rows.jsonl'),0o644);await assert.rejects(verifySnapshot(snapshot),/private/);
  const path=join(directory,'config.json');await writeFile(path,'{}',{mode:0o644});await assert.rejects(readPrivateConfig(path),/0600/);await chmod(path,0o600);assert.deepEqual(await readPrivateConfig(path),{});
  for(const raw of ['1.0','1e3','-0','9007199254740993'])assert.equal(decodeRow({key:'cafe:raw',type:'string',value:raw,expiresAt:null,capturedAt:1}).value,raw);assert.throws(()=>decodeRow({key:'cafe:unsafe',type:'string',value:'{"n":9007199254740993}',expiresAt:null,capturedAt:1}),/precision/);await symlink(new URL('../',import.meta.url).pathname,join(directory,'checkout-link'));assert.throws(()=>privateOutput(join(directory,'checkout-link','private-data')),/outside/);
  assert.throws(()=>decodeRow({key:'bank:secret',type:'string',value:'"private"',expiresAt:null,capturedAt:1}),/Invalid/);assert.throws(()=>createUpstashReader({url:'https://unrelated.example.test',token:'fixture-token'}),/Invalid/);await assert.rejects(importSnapshot({config:{target:{allowImport:false}},directory:snapshot,query:async()=>{throw Error('must not query');}}),/authorization/);
 }finally{await rm(directory,{recursive:true,force:true});}
});

test('authenticated runtime pages require stable frozen control and completed drain for a final snapshot',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'cafe-runtime-export-'));await chmod(directory,0o700);const now=Date.now(),control={phase:'frozen',id:'fixture-freeze-id',frozenAt:now-311000},row={key:'newsletter:latest',type:'string',value:'{\"headline\":\"Local fixture\"}',capturedAt:now,expiresAt:null},hash=rows=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');try{
  let pages=0;const reader=async body=>body.action==='status'?{phase:'frozen',control,serverTime:now}:pages++===0?{rows:[row],cursor:'next',sha256:hash([row]),phase:'frozen',control,serverTime:now}:{rows:[row],cursor:null,sha256:hash([row]),phase:'frozen',control,serverTime:now};
  const result=await exportRuntimeSnapshot({config:{allowExport:true,requireFrozen:true},outputDir:join(directory,'final'),reader});assert.equal(result.count,1);assert.equal(result.consistent,true);assert.equal(result.sourceControl.id,control.id);assert.equal((await verifySnapshot(join(directory,'final'))).rows[0].value,row.value);
  for(const [label,override] of [['open',{phase:'open',control:{phase:'open'}}],['early',{serverTime:now-10000}],['changed',{control:{...control,id:'other'}}]]){let call=0;await assert.rejects(exportRuntimeSnapshot({config:{allowExport:true,requireFrozen:true},outputDir:join(directory,label),reader:async body=>{call++;if(body.action==='status')return {phase:'frozen',control,serverTime:now,...override};return {rows:[row],cursor:label==='changed'&&call===1?'next':null,sha256:hash([row]),phase:'frozen',control,serverTime:now,...(label==='changed'&&call===1?{}:override)};}}));}
  const captured=[],read=createRuntimeReader({baseURL:'https://cafe.example.test',token:'fixture-capability'},async(url,options)=>{captured.push({url:String(url),options});return Response.json({phase:'open'});});await read({action:'status'});assert.equal(captured[0].url,'https://cafe.example.test/api/internal/cafe-migration');assert.equal(captured[0].options.headers.Authorization,'Bearer fixture-capability');assert.equal(new URL(captured[0].url).search,'');assert.equal(JSON.parse(captured[0].options.body).action,'status');
 }finally{await rm(directory,{recursive:true,force:true});}
});

test('runtime endpoint and export client agree end to end on raw typed pages, token auth and numeric freeze time',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'cafe-runtime-protocol-'));await chmod(directory,0o700);const now=Date.now(),token='fixture-operator-capability-0123456789abcdef',control={version:1,phase:'frozen',id:'fixture-end-to-end-freeze',frozenAt:now-311000},records=rawFixtures(now),handler=createMigrationControl({env:{CAFE_STORAGE_BACKEND:'upstash',MIGRATION_ENABLED:'true',MIGRATION_TOKEN_HASH:createHash('sha256').update(token).digest('hex'),MIGRATION_TOKEN_EXPIRES_AT:new Date(now+3600000).toISOString()},redis:{get:async()=>control},reader:fakeReader(records),now:()=>now,logger:()=>{}});
 try{const reader=createRuntimeReader({baseURL:'https://cafe.example.test',token},(url,options)=>handler.handleAdmin(new Request(url,options)));const result=await exportRuntimeSnapshot({config:{allowExport:true,requireFrozen:true},outputDir:join(directory,'snapshot'),reader});assert.equal(result.count,records.size);assert.equal(result.consistent,true);assert.equal(result.sourceControl.frozenAt,control.frozenAt);assert.equal(result.sourceControl.id,control.id);const checked=await verifySnapshot(join(directory,'snapshot'));assert.equal(checked.rows.find(row=>row.key==='nicknames').type,'hash');assert.equal(checked.rows.find(row=>row.key==='cafe:trends-trial:v1:current').expiresAt,null);}finally{await rm(directory,{recursive:true,force:true});}
});
