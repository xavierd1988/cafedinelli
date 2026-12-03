// Private temporary PostgreSQL socket only; no .env, production or AI calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {withLocalPostgres} from './test-cafe-postgres.mjs';
import {getMikeThread,appendMikeTurn,clearMikeThread} from '../lib/mikeThreadStore.js';
import {getEyeThread,appendEyeTurn,clearEyeThread} from '../lib/eyeThreadStore.js';
import {closeSupabaseStore} from '../lib/supabaseStore.js';

const stores={
 mike:{get:getMikeThread,clear:clearMikeThread,append:(role,payload,owner,expected)=>appendMikeTurn(role,payload,owner,expected)},
 eye:{get:getEyeThread,clear:clearEyeThread,append:(role,payload,owner,expected,ttl=30000)=>appendEyeTurn(role,payload,owner,ttl,expected)}
};
const kinds=Object.keys(stores),owner='198.51.100.1';
async function worker(mode,args){
 globalThis.fetch=async()=>{throw Error('External network disabled in local thread fixture');};
 try{
  if(mode==='seed'){
   const result={};for(const kind of kinds){const store=stores[kind];await store.clear();result[kind]=await store.append('user',{message:'opening '+kind},owner,null);}return result;
  }
  if(mode==='append'){
   await new Promise(resolve=>{process.once('message',resolve);process.send({ready:true});});
   const [name,ids]=args;
   await Promise.all(kinds.flatMap(kind=>Array.from({length:8},async(_,i)=>{
    const thread=await stores[kind].append(i%2?'assistant':'user',{message:`${name}-${kind}-${i}`,marker:`${name}-${kind}-${i}`},'198.51.100.99',ids[kind]);
    assert.equal(thread.id,ids[kind]);
   })));
  }
  if(mode==='guards'){
   for(const kind of kinds){
    const store=stores[kind],before=await store.get();
    assert.equal(await store.append('assistant',{message:'stale reply'},owner,'stale-id'),null);
    assert.equal(await store.clear('stale-id'),false);
    assert.equal(await store.append('user',{message:'requires absent thread'},owner,null),null);
    assert.equal(await store.clear(null),false);
    assert.deepEqual(await store.get(),before);
    assert.equal(await store.clear(before.id),true);assert.equal(await store.get(),null);
    assert.equal(await store.append('assistant',{message:'late after clear'},owner,before.id),null);
    const replacement=await store.append('user',{message:'replacement'},owner,null);
    assert.notEqual(replacement.id,before.id);
    assert.equal(await store.append('assistant',{message:'late after replace'},owner,before.id),null);
    assert.equal(await store.clear(before.id),false);
    const accepted=await store.append('assistant',{message:'current reply'},owner,replacement.id);
    assert.deepEqual(accepted.turns.map(turn=>turn.message),['replacement','current reply']);
   }
  }
  if(mode==='expiry'){
   for(const kind of kinds){
    const store=stores[kind],before=await store.get(),realNow=Date.now;
    try{
     Date.now=()=>before.expiresAt+1;
     assert.equal(await store.get(),null,'logical expiry precedes physical retention');
     assert.equal(await store.append('assistant',{message:'expired reply'},owner,before.id),null);
     assert.equal(await store.clear(before.id),false);
     assert.equal(await store.clear(null),true);
    }finally{Date.now=realNow;}
    await store.append('user',{message:'fresh after expiry'},owner,null,1000);
   }
  }
  if(mode==='memory'){
   for(const kind of kinds){
    const store=stores[kind];await store.clear();
    const initial=await store.append('user',{message:'canonical-old'},owner);
    await store.clear(initial.id);
    // Historical flags never permit a memory success or a different source.
    process.env.CAFE_STORAGE_BACKEND='upstash';
    assert.equal(await store.get(),null);
    const localUrl=process.env.CAFE_DATABASE_URL;delete process.env.CAFE_DATABASE_URL;
    try{await assert.rejects(store.get(),error=>error.code==='CAFE_STORAGE_UNAVAILABLE');await assert.rejects(store.append('user',{message:'must not be acknowledged'},owner),error=>error.code==='CAFE_STORAGE_UNAVAILABLE');}
    finally{process.env.CAFE_DATABASE_URL=localUrl;}
    assert.equal(await store.get(),null,'canonical storage never resurrects an old conversation');
    assert.equal(await store.append('assistant',{message:'stale reply'},owner,initial.id),null);
    const canonical=await store.append('user',{message:'canonical-only'},owner,null);
    assert.notEqual(canonical.id,initial.id);assert.deepEqual((await store.get()).turns.map(turn=>turn.message),['canonical-only']);
   }
  }
  return Object.fromEntries(await Promise.all(kinds.map(async kind=>[kind,await stores[kind].get()])));
 }finally{await closeSupabaseStore();}
}

if(process.argv[2]==='--worker'){
 worker(process.argv[3],JSON.parse(process.argv[4]||'[]')).then(result=>{console.log(JSON.stringify(result));process.disconnect?.();}).catch(error=>{console.error(error.stack);process.exitCode=1;process.disconnect?.();});
}else{
 test('Mike/Eye atomic turns, guarded mutations, expiry and stale memory across real local PostgreSQL processes',{timeout:60000},async()=>withLocalPostgres(async({runtimeConnectionString,entry})=>{
  function launch(mode,args=[]){
   const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'--worker',mode,JSON.stringify(args)],{
    env:{PATH:process.env.PATH,NODE_ENV:'test',CAFE_STORAGE_BACKEND:'supabase',CAFE_DATABASE_URL:runtimeConnectionString},stdio:['ignore','pipe','pipe','ipc']
   });let stdout='',stderr='';
   child.stdout.on('data',data=>stdout+=data);child.stderr.on('data',data=>stderr+=data);
   const ready=new Promise((resolve,reject)=>{child.once('message',resolve);child.once('error',reject);child.once('exit',code=>{if(code!==0)reject(Error(stderr));});});
   const result=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>{
    if(code!==0)return reject(Error(`Local thread worker failed (${mode}): ${stderr}`));
    try{resolve(JSON.parse(stdout.trim()));}catch(error){reject(error);}
   });});return {ready,result,go:()=>child.send('go')};
  }
  const run=async(mode,args)=>launch(mode,args).result;
  const initial=await run('seed'),ids=Object.fromEntries(kinds.map(kind=>[kind,initial[kind].id]));
  const a=launch('append',['writer-a',ids]),b=launch('append',['writer-b',ids]);
  await Promise.all([a.ready,b.ready]);a.go();b.go();await Promise.all([a.result,b.result]);
  const observed=await run('observe');
  for(const kind of kinds){
   const thread=observed[kind];assert.equal(thread.id,initial[kind].id);assert.equal(thread.ownerIp,owner);assert.equal(thread.startedAt,initial[kind].startedAt);
   assert.equal(thread.turns.length,17);assert.equal(thread.turns[0].message,'opening '+kind);
   const expected=['writer-a','writer-b'].flatMap(name=>Array.from({length:8},(_,i)=>`${name}-${kind}-${i}`));
   assert.deepEqual(thread.turns.slice(1).map(turn=>turn.marker).sort(),expected.sort());
   assert.ok(thread.turns.every(turn=>Number.isFinite(turn.timestamp)));
   const physical=await entry(`cafe:${kind}:thread`),remaining=physical.expiresAt-Date.now()/1000;
   assert.ok(remaining>33&&remaining<=36,`${kind} physical TTL is 30s + 5s`);
  }
  console.log('PASS two concurrent Node writers × eight appends per Mike/Eye; independent observer retains every turn and original identity');
  await run('guards');console.log('PASS stale id and expected-missing guards preserve replacements; current replies append');
  const renewed=await run('expiry');
  for(const kind of kinds){
   assert.deepEqual(renewed[kind].turns.map(turn=>turn.message),['fresh after expiry']);
   const physical=await entry(`cafe:${kind}:thread`),remaining=physical.expiresAt-Date.now()/1000,ttl=kind==='eye'?1:30;
   assert.ok(remaining>ttl+3&&remaining<=ttl+6,`${kind} physical TTL is logical TTL + 5s`);
   assert.ok(Math.abs(renewed[kind].expiresAt-renewed[kind].startedAt-ttl*1000)<5);
  }
  console.log('PASS logical expiry rejects stale replies; physical TTL remains bounded at lifetime + 5s');
  await run('memory');console.log('PASS empty/unavailable canonical PostgreSQL never resurrects local fallback memory');
 }));
}
