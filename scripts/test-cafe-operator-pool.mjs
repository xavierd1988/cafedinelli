import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {cafePoolOptions} from '../lib/supabaseStore.js';
import {cafeOperatorPoolOptions} from '../migration/operator-pool.mjs';

test('operator snapshot budgets increase without changing runtime, verified TLS or pool bounds',async()=>{
 const ca='-----BEGIN CERTIFICATE-----\nfixture-only\n-----END CERTIFICATE-----',url='postgresql://cafe_migrator:fixture@pooler.example.test:6543/postgres?sslmode=require';
 const runtime=cafePoolOptions(url,{ca}),operator=cafeOperatorPoolOptions(url,{ca});
 assert.equal(runtime.statement_timeout,10000);assert.equal(runtime.query_timeout,12000);
 assert.equal(operator.statement_timeout,60000);assert.equal(operator.query_timeout,90000);
 for(const key of ['connectionString','ssl','max','idleTimeoutMillis','connectionTimeoutMillis','allowExitOnIdle'])assert.deepEqual(operator[key],runtime[key],key);
 assert.equal(operator.ssl.rejectUnauthorized,true);assert.equal(operator.ssl.ca,ca);assert.equal(new URL(operator.connectionString).searchParams.has('sslmode'),false);
 assert.throws(()=>cafeOperatorPoolOptions('postgresql://example.test/postgres?sslmode=no-verify'));
 assert.throws(()=>cafeOperatorPoolOptions('postgresql://localhost/postgres'));
 assert.equal(cafeOperatorPoolOptions('postgresql://localhost/postgres',{allowLocal:true}).ssl,false);
 for(const name of ['import-redis','operate-store']){const source=await readFile(new URL('../migration/'+name+'.mjs',import.meta.url),'utf8');assert.match(source,/new pg\.Client\(cafeOperatorPoolOptions\(/);assert.doesNotMatch(source,/new pg\.Client\(cafePoolOptions\(/);}
});
