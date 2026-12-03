import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createMigrationControl,makeHandleAdmin,makeMigrationGuard,MIGRATION_CONTROL_KEY,MIGRATION_TEST_MESSAGE,MIGRATION_DUMP_SCRIPT,MIGRATION_TRANSITION_SCRIPT,MIGRATION_CLEANUP_SCRIPT} from '../lib/cafeMigrationControl.js';

const at=1796256000000,token='local-test-capability-'.padEnd(64,'a');
const hash=value=>createHash('sha256').update(value).digest('hex');
function environment(patch={}){return {MIGRATION_ENABLED:'true',MIGRATION_TOKEN_HASH:hash(token),MIGRATION_TOKEN_EXPIRES_AT:new Date(at+3600000).toISOString(),CAFE_STORAGE_BACKEND:'upstash',UPSTASH_REDIS_REST_TOKEN:'never-log-source-key',...patch};}
function request(body={action:'status'},options={}){const {method='POST',authorization='Bearer '+token}=options;return new Request('https://fixture.invalid/api/internal/cafe-migration',{method,headers:{Authorization:authorization,'Content-Type':'application/json',...options.headers},...(!['GET','HEAD'].includes(method)?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});}
function fixture({control=null,data=new Map(),env=environment(),logger,reader:overrideReader,requestTimeoutMs}={}){
 const source={control,data,reads:0,gets:0,commands:[],logs:[],clock:at};
 const redis={get:async key=>{source.gets++;assert.equal(key,MIGRATION_CONTROL_KEY);if(source.failGet)throw Error('source-key must never appear');return source.control;}};
 const reader=async command=>{
  source.reads++;source.commands.push(command);const [operation]=command;
  if(operation==='SCAN'){
   assert.deepEqual(command.slice(2),['MATCH','cafe:*','COUNT',25]);const keys=[MIGRATION_CONTROL_KEY,...source.data.keys()].filter(key=>key.startsWith('cafe:'));const position=Number(command[1]),next=Math.min(keys.length,position+25);return [next>=keys.length?'0':String(next),keys.slice(position,next)];
  }
  assert.equal(operation,'EVAL');
  if(command[1]===MIGRATION_DUMP_SCRIPT){assert.equal(command[2],1);assert.notEqual(command[3],MIGRATION_CONTROL_KEY);return source.data.get(command[3])??['none',-2,source.clock,null];}
  if(command[1]===MIGRATION_TRANSITION_SCRIPT){
   assert.deepEqual(command.slice(2,4),[1,MIGRATION_CONTROL_KEY]);const action=command[4];let c=source.control?JSON.parse(source.control):{version:1,phase:'open'};
   if(action==='freeze'){if(c.phase==='activated')return JSON.stringify({ok:false,control:c});if(c.phase==='open')c={version:1,phase:'frozen',id:command[5],frozenAt:source.clock,updatedAt:source.clock};}
   else if(action==='unfreeze'){if(c.phase==='activated')return JSON.stringify({ok:false,control:c});c={version:1,phase:'open',updatedAt:source.clock};}
   else if(action==='activate'){if(c.phase==='open')return JSON.stringify({ok:false,control:c});c={...c,phase:'activated',activatedAt:source.clock,updatedAt:source.clock};}else throw Error('Unknown transition');
   source.control=JSON.stringify(c);return JSON.stringify({ok:true,control:c});
  }
  assert.equal(command[1],MIGRATION_CLEANUP_SCRIPT);assert.deepEqual(command.slice(2,6),[3,'cafe:seats','cafe:regulars:recent',MIGRATION_CONTROL_KEY]);
  if(source.control&&JSON.parse(source.control).phase==='activated')return JSON.stringify({ok:false});
  const wanted=JSON.parse(command[6]),regular=JSON.parse(command[7]);assert.equal(command[8],MIGRATION_TEST_MESSAGE);let seatRemoved=0,recentRemoved=0;
  const seats=source.data.get('cafe:seats')?.[3]??[];const index=seats.indexOf(String(wanted.id));
  if(index>=0){let entry;try{entry=JSON.parse(seats[index+1]);}catch{}if(entry&&['id','sessionId','timestamp','message'].every(key=>entry[key]===wanted[key])&&entry.message===MIGRATION_TEST_MESSAGE){seats.splice(index,2);seatRemoved=1;}}
  const recent=source.data.get('cafe:regulars:recent')?.[3]??[];
  if(regular){const index=recent.slice(0,20).findIndex(raw=>{let item;try{item=JSON.parse(raw);}catch{return false;}return ['id','nickname','message','timestamp'].every(key=>item[key]===regular[key])&&item.message===MIGRATION_TEST_MESSAGE;});if(index>=0){recent.splice(index,1);recentRemoved=1;}}
  return JSON.stringify({ok:true,seatRemoved,recentRemoved});
 };
 const controller=createMigrationControl({env,redis,reader:overrideReader??reader,now:()=>source.clock,logger:logger??(entry=>source.logs.push(entry)),requestTimeoutMs});
 return {...controller,source,env};
}
const frozen=(id='freeze-fixture')=>JSON.stringify({version:1,phase:'frozen',id,frozenAt:at-310000});

test('disabled, bad, expired or overlong-lived capabilities fail before DB, raw reader, or logging',async()=>{
 for(const [env,authorization,status] of [[environment({MIGRATION_ENABLED:'false'}),'Bearer '+token,404],[environment(),'Bearer '+token+'x',401],[environment({MIGRATION_TOKEN_HASH:'x'}),'Bearer '+token,401],[environment({MIGRATION_TOKEN_EXPIRES_AT:new Date(at).toISOString()}),'Bearer '+token,401],[environment({MIGRATION_TOKEN_EXPIRES_AT:new Date(at+86400001).toISOString()}),'Bearer '+token,401],[environment({MIGRATION_TOKEN_EXPIRES_AT:'December 3, 2026'}),'Bearer '+token,401]]){
  const f=fixture({env});const response=await f.handleAdmin(request({action:'status'},{authorization}));assert.equal(response.status,status);assert.equal(f.source.gets,0);assert.equal(f.source.reads,0);assert.equal(f.source.logs.length,0);
 }
 const f=fixture();assert.equal((await f.handleAdmin(request({}, {method:'GET'}))).status,405);assert.equal(f.source.gets,0);
 const base64Token='b'.repeat(43)+'=';const encoded=fixture({env:environment({MIGRATION_TOKEN_HASH:hash(base64Token)})});assert.equal((await encoded.handleAdmin(request({action:'status'},{authorization:'Bearer '+base64Token}))).status,200);
});
test('status exposes sanitized control, fixed authenticated logs, bounded bodies and no environment data',async()=>{
 const f=fixture();const response=await f.handleAdmin(request({action:'status',secret:'do-not-log-body'}));assert.equal(response.status,200);assert.deepEqual(await response.json(),{phase:'open',control:{version:1,phase:'open'},serverTime:at});
 assert.deepEqual(f.source.logs,[{event:'cafe.migration',action:'status',status:200,phase:'open'}]);assert.ok(!JSON.stringify(f.source.logs).includes(token));assert.ok(!JSON.stringify(f.source.logs).includes('do-not-log'));
 assert.equal((await f.handleAdmin(request({action:'invented'}))).status,400);assert.equal((await f.handleAdmin(request('{'))).status,400);
 const before=f.source.gets;assert.equal((await f.handleAdmin(request('x'.repeat(128*1024+1)))).status,413);assert.equal(f.source.gets,before);
 const unavailable=fixture({env:environment({CAFE_STORAGE_BACKEND:'supabase'})});assert.equal((await unavailable.handleAdmin(request())).status,503);assert.equal(unavailable.source.gets,0);
 const broken=fixture();broken.source.failGet=true;const error=await broken.handleAdmin(request());assert.equal(error.status,503);assert.ok(!(await error.text()).includes('source-key'));
});
test('freeze is durable and idempotent; activation permanently prevents unfreeze or refreeze',async()=>{
 const f=fixture();assert.equal((await f.handleAdmin(request({action:'activate'}))).status,409);
 const results=await Promise.all(Array.from({length:8},()=>f.handleAdmin(request({action:'freeze'})).then(r=>r.json())));assert.equal(new Set(results.map(v=>v.control.id)).size,1);assert.ok(results.every(v=>v.phase==='frozen'&&v.control.frozenAt===at));
 assert.equal(JSON.parse(f.source.control).phase,'frozen');assert.ok(f.source.commands.every(c=>!c.includes('EX')&&!c.includes('PX')));
 assert.equal((await f.handleAdmin(request({action:'unfreeze'}))).status,200);assert.equal(JSON.parse(f.source.control).phase,'open');
 const next=await(await f.handleAdmin(request({action:'freeze'}))).json();assert.notEqual(next.control.id,results[0].control.id);
 assert.equal((await f.handleAdmin(request({action:'activate'}))).status,200);assert.equal(JSON.parse(f.source.control).phase,'activated');
 for(const action of ['unfreeze','freeze'])assert.equal((await f.handleAdmin(request({action}))).status,409);
 assert.equal((await f.handleAdmin(request({action:'activate'}))).status,200);
});
test('HTTP guard stops every frozen or failed API before a route fallback can return false success',async()=>{
 for(const control of [frozen(),JSON.stringify({version:1,phase:'activated',id:'x',frozenAt:at-310000,activatedAt:at})]){
  const f=fixture({control});let called=0;const dispatch=async req=>await f.guard(req)??(called++,Response.json({ok:true}));
  for(const path of ['/api/seats','/api/stream','/api/cron/rescrape-only','/api/cron/update-products'])for(const method of ['GET','POST'])assert.equal((await dispatch(new Request('https://fixture.invalid'+path,{method}))).status,503);
  assert.equal(called,0);assert.equal((await f.guard(new Request('https://fixture.invalid/api/health'))).status,200);assert.deepEqual(await(await f.guard(new Request('https://fixture.invalid/api/health'))).json(),{ok:true});assert.equal(await(await f.guard(new Request('https://fixture.invalid/api/health',{method:'HEAD'}))).text(),'');
  assert.equal(await f.guard(request()),null);
 }
 const open=fixture();assert.equal(await open.guard(new Request('https://fixture.invalid/api/seats')),null);open.source.failGet=true;assert.equal((await open.guard(new Request('https://fixture.invalid/api/seats'))).status,503);
 const disabled=fixture({env:environment({MIGRATION_ENABLED:'false'})});assert.equal(await disabled.guard(new Request('https://fixture.invalid/api/cron/update-products')),null);assert.equal(disabled.source.gets,0);
 const invalid=fixture({control:'{"phase":"open"}'});assert.equal((await invalid.guard(new Request('https://fixture.invalid/api/seats'))).status,503);
});
test('raw export paginates all supported Redis types, exact extras and absolute millisecond expiry',async()=>{
 const data=new Map([['newsletter:latest',['string',-1,at,'{"edition":1}']],['nicknames',['hash',-1,at,['198.51.100.1','"Fixture"']]]]);
 for(let i=0;i<55;i++){const type=['string','hash','list','zset'][i%4],raw={string:'9007199254740993',hash:['field','{"n":1}'],list:['{"id":1}','"text"'],zset:['member',String(at)]}[type];data.set('cafe:fixture:'+i,[type,i%2?-1:15000,at,raw]);}
 const f=fixture({data,control:frozen()});const all=[];let cursor;let pages=0;
 do{const response=await f.handleAdmin(request({action:'exportPage',cursor}));assert.equal(response.status,200);const text=await response.text();assert.ok(Buffer.byteLength(text)<=1024*1024);const page=JSON.parse(text);assert.equal(page.phase,'frozen');assert.equal(page.control.id,'freeze-fixture');assert.equal(page.sha256,hash(JSON.stringify(page.rows)));assert.deepEqual(page.excludedKeys,[MIGRATION_CONTROL_KEY]);assert.equal(page.serverTime,at);assert.ok(page.rows.length<=25);all.push(...page.rows);cursor=page.cursor;assert.ok(++pages<10);}while(cursor);
 assert.equal(all.length,data.size);assert.equal(new Set(all.map(row=>row.key)).size,data.size);assert.ok(!all.some(row=>row.key===MIGRATION_CONTROL_KEY));
 const raw=all.find(row=>row.key==='cafe:fixture:0');assert.equal(raw.value,'9007199254740993');assert.equal(raw.expiresAt,at+15000);assert.equal(raw.capturedAt,at);
 assert.equal(all.find(row=>row.key==='newsletter:latest').expiresAt,null);assert.deepEqual(all.find(row=>row.type==='zset').value,['member',String(at)]);
});
test('byte bounds preserve pending keys; oversized single rows and invalid cursors fail explicitly',async()=>{
 const data=new Map(Array.from({length:4},(_,i)=>['cafe:large:'+i,['string',-1,at,'x'.repeat(460800)]]));const f=fixture({data});let cursor;const keys=[];
 do{const response=await f.handleAdmin(request({action:'exportPage',cursor}));assert.equal(response.status,200);const page=await response.json();keys.push(...page.rows.map(row=>row.key));cursor=page.cursor;}while(cursor);
 assert.deepEqual(keys,[...data.keys()]);
 const huge=fixture({data:new Map([['cafe:huge',['string',-1,at,'x'.repeat(901*1024)]]])});const response=await huge.handleAdmin(request({action:'exportPage'}));assert.equal(response.status,413);assert.match((await response.json()).error,/single export row/);
 for(const cursor of ['invalid=',Buffer.from(JSON.stringify({v:1,scan:'0',pending:['bank:secret'],done:false,extras:true})).toString('base64url')]){const bad=fixture();assert.equal((await bad.handleAdmin(request({action:'exportPage',cursor}))).status,400);assert.equal(bad.source.reads,0);}
});
test('export detects phase changes and enforces its request time budget',async()=>{
 const f=fixture({control:frozen()});let gets=0;f.source.failGet=false;
 const changing=createMigrationControl({env:environment(),redis:{get:async()=>++gets===1?frozen():null},reader:async command=>command[0]==='SCAN'?['0',[]]:['none',-2,at,null],now:()=>at,logger:()=>{}});
 assert.equal((await changing.handleAdmin(request({action:'exportPage'}))).status,409);
 const timeout=fixture({reader:async()=>new Promise(()=>{}),requestTimeoutMs:15});assert.equal((await timeout.handleAdmin(request({action:'exportPage'}))).status,504);
});
test('cleanup removes only exact test seat and full regular record, preserving counter and other messages',async()=>{
 const entry={id:2,sessionId:'fixture-session',message:MIGRATION_TEST_MESSAGE,timestamp:at};const regular={id:2,nickname:'Fixture',message:MIGRATION_TEST_MESSAGE,timestamp:at+3};
 const other={id:3,nickname:'Other',message:'Keep this message',timestamp:at};const newer={...entry,sessionId:'new-owner',timestamp:at+1};const wrongRegular={...regular,timestamp:at+2};
 const data=new Map([['cafe:seats',['hash',-1,at,['2',JSON.stringify(entry),'3',JSON.stringify(other)]]],['cafe:regulars:recent',['list',-1,at,[JSON.stringify(wrongRegular),JSON.stringify(regular),JSON.stringify(other)]]],['cafe:regulars:total',['string',-1,at,'42']]]);
 const f=fixture({data});const result=await(await f.handleAdmin(request({action:'cleanupTest',entry,regular}))).json();assert.equal(result.seatRemoved,1);assert.equal(result.recentRemoved,1);
 assert.deepEqual(data.get('cafe:seats')[3],['3',JSON.stringify(other)]);assert.deepEqual(data.get('cafe:regulars:recent')[3],[JSON.stringify(wrongRegular),JSON.stringify(other)]);assert.equal(data.get('cafe:regulars:total')[3],'42');
 assert.equal((await(await f.handleAdmin(request({action:'cleanupTest',entry,regular}))).json()).seatRemoved,0);
 data.get('cafe:seats')[3].push('2',JSON.stringify(newer));assert.equal((await(await f.handleAdmin(request({action:'cleanupTest',entry}))).json()).seatRemoved,0);assert.ok(data.get('cafe:seats')[3].includes(JSON.stringify(newer)));
 const before=f.source.reads;assert.equal((await f.handleAdmin(request({action:'cleanupTest',entry:{...entry,message:'Keep this message'}}))).status,400);assert.equal(f.source.reads,before);
 f.source.control=JSON.stringify({version:1,phase:'activated',id:'x',frozenAt:at,activatedAt:at});assert.equal((await f.handleAdmin(request({action:'cleanupTest',entry,regular}))).status,409);assert.equal(f.source.reads,before);
});
test('route and proxy import under Node; disabled production entry points never initialize storage',async()=>{
 const previous=process.env.MIGRATION_ENABLED;process.env.MIGRATION_ENABLED='false';try{
  const route=await import('../app/api/internal/cafe-migration/route.js');assert.equal(route.runtime,'nodejs');assert.equal((await route.POST(request())).status,404);
  const {proxy,config}=await import('../proxy.js');assert.equal(config.matcher,'/api/:path*');const response=await proxy(new Request('https://fixture.invalid/api/seats'));assert.equal(response.headers.get('x-middleware-next'),'1');
  assert.equal(typeof makeHandleAdmin({deps:{env:{MIGRATION_ENABLED:'false'}}}),'function');assert.equal(typeof makeMigrationGuard({env:{MIGRATION_ENABLED:'false'}}),'function');
 }finally{if(previous===undefined)delete process.env.MIGRATION_ENABLED;else process.env.MIGRATION_ENABLED=previous;}
});
