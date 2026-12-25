import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {withLocalPostgres} from './test-cafe-postgres.mjs';
import {createSupabaseStore,cafePoolOptions,isConnectionRefusal} from '../lib/supabaseStore.js';
import {isStorageUnavailableError} from '../lib/storagePolicy.js';

const quiet=async run=>{const lines=[],before=console.warn;console.warn=(...args)=>lines.push(args.join(' '));try{return {value:await run(),lines};}finally{console.warn=before;}};
const failing=(errors,result=1)=>{const state={calls:0};state.query=async()=>{const error=errors[state.calls++];if(error)throw error;return {rows:[{result}]};};return state;};
const refusal=()=>Object.assign(Error('too many connections for role "cafe_runtime"'),{code:'53300'});

test('a burst above the role connection limit is served, and each write counts once',async()=>withLocalPostgres(async({runtimeConnectionString,query})=>{
 await query('ALTER ROLE cafe_runtime CONNECTION LIMIT 2;');
 const options=cafePoolOptions(runtimeConnectionString,{allowLocal:true}),holders=[new pg.Client(options),new pg.Client(options)],pool=new pg.Pool(options);pool.on('error',()=>{});
 for(const holder of holders)await holder.connect();
 try{
  await assert.rejects(pool.query('SELECT 1'),error=>error.code==='53300');
  const freed=Promise.all(holders.map(async holder=>{await holder.query('SELECT pg_sleep(0.3)');await holder.end();}));
  const store=createSupabaseStore({query:(sql,values)=>pool.query(sql,values)});
  const {value}=await quiet(()=>Promise.all([store.incr('cafe:regulars:total'),store.incr('cafe:regulars:total'),store.get('newsletter:latest')]));
  await freed;assert.deepEqual(value.slice(0,2).sort(),[1,2]);assert.equal(await store.get('cafe:regulars:total'),2);
 }finally{await Promise.allSettled(holders.map(holder=>holder.end()));await pool.end();}
}));
test('the pooler wording of the same refusal is recognised; lost connections and SQL errors are not',()=>{
 assert.equal(isConnectionRefusal(refusal()),true);
 assert.equal(isConnectionRefusal(Object.assign(Error('(ECHECKOUTFAILED) checkout failed due to too many connections for role "cafe_runtime"'),{code:'XX000'})),true);
 for(const error of [Error('Connection terminated unexpectedly'),Error('Query read timeout'),Object.assign(Error('reset'),{code:'ECONNRESET'}),Object.assign(Error('denied'),{code:'42501'}),null])assert.equal(isConnectionRefusal(error),false);
});
test('an error that may follow a started statement is never repeated',async()=>{
 const state=failing([Error('Connection terminated unexpectedly')]),store=createSupabaseStore({query:state.query});
 const {lines}=await quiet(()=>assert.rejects(store.incr('cafe:regulars:total'),isStorageUnavailableError));
 assert.equal(state.calls,1);assert.equal(lines.length,1);
});
test('a lasting refusal still ends as an outage, after a bounded wait',async()=>{
 const state=failing(Array.from({length:20},refusal)),store=createSupabaseStore({query:state.query}),started=Date.now();
 await quiet(()=>assert.rejects(store.get('cafe:seats'),isStorageUnavailableError));
 assert.equal(state.calls,4);assert.ok(Date.now()-started<3000);
});
test('the log names the cause without any private text',async()=>{
 const secret='private-token-and-private-row',state=failing([Object.assign(Error(secret),{code:'42501'})]),store=createSupabaseStore({query:state.query});
 const {lines}=await quiet(()=>assert.rejects(store.get('cafe:secret-key')));
 assert.match(lines[0],/42501/);assert.ok(!lines.join().includes(secret)&&!lines.join().includes('secret-key'));
});
