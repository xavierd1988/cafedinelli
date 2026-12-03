import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createSupabaseStore,identifyStorageScript,validCafeKey,cafePoolOptions} from '../lib/supabaseStore.js';
import {THREAD_MUTATION_SCRIPT} from '../lib/sharedThreadStore.js';
import {getRedis} from '../lib/redis.js';

test('all production Lua calls map to fixed named transactions; unknown Lua never reaches SQL',async()=>{
 const calls=[],store=createSupabaseStore({query:async(sql,args)=>{calls.push({sql,args});return {rows:[{result:1}]};}}),names=[];
 for(const file of ['lib/trendsTrialStore.js','lib/cafeNews.js']){const source=await readFile(new URL('../'+file,import.meta.url),'utf8');for(const match of source.matchAll(/\.eval\((`[^`]+`|"[^"\n]+")/g)){const script=match[1].slice(1,-1);names.push(identifyStorageScript(script));assert.equal(await store.eval(script,['cafe:test:lock'],['token']),1);}}
 assert.equal(identifyStorageScript(THREAD_MUTATION_SCRIPT),'thread_mutate');assert.equal(names.length,6);assert.deepEqual([...new Set(names)].sort(),['trends_activate','trends_claim','trends_finish','trends_start','unlock']);for(const call of calls){assert.equal(call.sql,'SELECT cafe.redis_script($1::text,$2::jsonb,$3::jsonb) AS result');assert.ok(!call.sql.includes('token'));}
 const before=calls.length;assert.throws(()=>store.eval("return redis.call('FLUSHALL')",[],[]),/Unsupported/);assert.equal(calls.length,before);
});
test('commands preserve Upstash JSON decoding, field values, ordering and options with parameter binding',async()=>{
 const calls=[],store=createSupabaseStore({query:async(sql,values)=>{calls.push({sql,values,args:JSON.parse(values[1])});return {rows:[{result:'OK'}]};}});
 await store.set('newsletter:latest',{html:'<h1>café</h1>',text:'01',nested:{text:'true'}});assert.deepEqual(calls.at(-1).args[1],{html:'<h1>café</h1>',text:'01',nested:{text:'true'}});
 await store.set('cafe:json',JSON.stringify({a:1}),{nx:true,px:120000});assert.deepEqual(calls.at(-1).args,['cafe:json',{a:1},{nx:true,px:120000}]);
 await store.set('cafe:mute','1',{ex:60});assert.equal(calls.at(-1).args[1],1);
 for(const raw of ['1.0','1e3','-0','9007199254740993']){await store.set('cafe:raw',raw);assert.equal(calls.at(-1).args[1],raw);}assert.throws(()=>store.set('cafe:unsafe','{"n":9007199254740993}'),/precision/);
 await store.hset('nicknames',{'127.0.0.1':'"Name"',visitor:{label:'true'}});assert.deepEqual(calls.at(-1).args[1],{'127.0.0.1':'Name',visitor:{label:'true'}});
 await store.lpush('cafe:regulars:recent',{name:'New visitor'},'123');assert.deepEqual(calls.at(-1).args,['cafe:regulars:recent',{name:'New visitor'},123]);
 await store.mget('cafe:b','cafe:a','newsletter:latest');assert.deepEqual(calls.at(-1).args,['cafe:b','cafe:a','newsletter:latest']);await store.zrange('cafe:presence',0,-1,{withScores:true});assert.deepEqual(calls.at(-1).args,['cafe:presence',0,-1,{withScores:true}]);
 const attack="cafe:';DROP TABLE bank;--";await store.get(attack);assert.equal(calls.at(-1).args[0],attack);assert.equal(calls.at(-1).sql,'SELECT cafe.redis_command($1::text,$2::jsonb) AS result');
 const invalid=[()=>store.get('bank:accounts'),()=>store.set('cafe:key',1,{nx:false}),()=>store.set('cafe:key',1,{ex:1,px:1}),()=>store.set('cafe:key',1,{ex:0}),()=>store.set('cafe:key',1,{px:1.5}),()=>store.set('cafe:key',1,{arbitrary:true}),()=>store.zrange('cafe:presence',0,-1,{byScore:true})];const before=calls.length;for(const call of invalid)assert.throws(call);assert.equal(calls.length,before);assert.equal(validCafeKey('nicknames'),true);assert.equal(validCafeKey('other:namespace'),false);
});
test('Postgres errors are sanitized and do not leak credentials or SQL arguments',async()=>{
 const secret='private-token-and-private-row',store=createSupabaseStore({query:async()=>{const error=Error(secret);error.code='42501';throw error;}});await assert.rejects(store.get('cafe:secret'),error=>error.code==='CAFE_STORAGE_UNAVAILABLE'&&error.status===503&&!JSON.stringify(error).includes(secret));
});
test('remote database pool verifies TLS and remains bounded',()=>{
 const options=cafePoolOptions('postgresql://cafe_runtime:example-secret@pooler.example.test:6543/postgres?sslmode=require');assert.deepEqual(options.ssl,{rejectUnauthorized:true});const ca='-----BEGIN CERTIFICATE-----\nfixture-only\n-----END CERTIFICATE-----';assert.equal(cafePoolOptions('postgresql://cafe_runtime@pooler.example.test/postgres?sslmode=require',{ca}).ssl.ca,ca);assert.throws(()=>cafePoolOptions('postgresql://cafe_runtime@pooler.example.test/postgres',{ca:'invalid'}));assert.equal(options.max,3);assert.equal(options.statement_timeout,10000);assert.equal(new URL(options.connectionString).searchParams.has('sslmode'),false);assert.throws(()=>cafePoolOptions('postgresql://name:password@remote.test/database?sslmode=no-verify'));assert.throws(()=>cafePoolOptions('postgresql://localhost/database'));assert.equal(cafePoolOptions('postgresql://localhost/database',{allowLocal:true}).ssl,false);
});
test('backend activation is explicit and a missing Supabase URL never falls back to Upstash',()=>{
 const before={backend:process.env.CAFE_STORAGE_BACKEND,url:process.env.CAFE_DATABASE_URL};try{process.env.CAFE_STORAGE_BACKEND='supabase';delete process.env.CAFE_DATABASE_URL;assert.throws(()=>getRedis(),/Café shared storage is unavailable/);process.env.CAFE_STORAGE_BACKEND='unknown';assert.throws(()=>getRedis(),/Café shared storage is unavailable/);}finally{if(before.backend===undefined)delete process.env.CAFE_STORAGE_BACKEND;else process.env.CAFE_STORAGE_BACKEND=before.backend;if(before.url===undefined)delete process.env.CAFE_DATABASE_URL;else process.env.CAFE_DATABASE_URL=before.url;}
});
