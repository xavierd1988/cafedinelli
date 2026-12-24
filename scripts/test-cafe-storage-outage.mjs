import test from 'node:test';
import assert from 'node:assert/strict';
import {withLocalPostgres} from './test-cafe-postgres.mjs';
import {getRedis} from '../lib/redis.js';
import {closeSupabaseStore} from '../lib/supabaseStore.js';
import {isStorageUnavailableError,requiresPersistentStorage} from '../lib/storagePolicy.js';

const keys=['NODE_ENV','CAFE_STORAGE_BACKEND','CAFE_DATABASE_URL','CAFE_DATABASE_CA','NTFY_TOPIC','TELEGRAM_BOT_TOKEN','TELEGRAM_CHAT_ID','NEWSLETTER_SECRET','CRON_SECRET','UPSTASH_REDIS_REST_URL','UPSTASH_REDIS_REST_TOKEN'];
const {ownerCookieValue}=await import('../lib/ownerAccess.js');
const request=(path,method='GET',body)=>new Request('https://local.example.invalid'+path,{method,headers:{'Content-Type':'application/json','x-forwarded-for':'198.51.100.'+request.next++,'x-newsletter-secret':'local-outage-auth',Authorization:'Bearer local-outage-auth',cookie:'cafe_owner='+ownerCookieValue('local-outage-auth')},...(body===undefined?{}:{body:JSON.stringify(body)})});request.next=1;
const route=name=>import('../app/api/'+name+'/route.js');

test('canonical storage outages reject persistent stores and API writes instead of returning fake success',async t=>withLocalPostgres(async({runtimeConnectionString,query})=>{
 const before=Object.fromEntries(keys.map(key=>[key,process.env[key]])),originalFetch=globalThis.fetch;let outbound=0;
 process.env.NODE_ENV='test';delete process.env.CAFE_STORAGE_BACKEND;process.env.CAFE_DATABASE_URL=runtimeConnectionString;delete process.env.CAFE_DATABASE_CA;
 process.env.NTFY_TOPIC='local-outage-fixture';process.env.TELEGRAM_BOT_TOKEN='local-outage-fixture';process.env.TELEGRAM_CHAT_ID='local-outage-fixture';process.env.NEWSLETTER_SECRET=process.env.CRON_SECRET='local-outage-auth';delete process.env.UPSTASH_REDIS_REST_URL;delete process.env.UPSTASH_REDIS_REST_TOKEN;
 globalThis.fetch=async()=>{outbound++;throw Error('External network is forbidden during storage outage tests');};
 try{
  assert.equal(requiresPersistentStorage(),true);const db=getRedis();await db.set('cafe:ntfy:muted',1);
  await t.test('missing canonical configuration never selects Upstash or a memory backend',async()=>{
   delete process.env.CAFE_DATABASE_URL;assert.throws(()=>getRedis(),isStorageUnavailableError);
   for (const name of ['seats','stream','products','nickname']) { const api=await route(name);assert.equal((await api.GET(request('/api/'+name+'?silent=1'))).status,503); }
   await new Promise(resolve=>setImmediate(resolve));
   process.env.CAFE_DATABASE_URL=runtimeConnectionString;assert.equal(outbound,0);
  });
  await query('REVOKE SELECT,INSERT,UPDATE,DELETE ON cafe.entries FROM cafe_runtime;');
  await t.test('every persistent store read/write rejects when its database permissions are unavailable',async()=>{
   const seat=await import('../lib/seatStore.js'),secret=await import('../lib/secretRoomStore.js'),regulars=await import('../lib/regularsStore.js'),nickname=await import('../lib/nicknameStore.js'),presence=await import('../lib/presenceStore.js'),state=await import('../lib/stateStore.js'),newsletter=await import('../lib/newsletterStore.js');
   const daily=await import('../lib/dailyProductsStore.js'),google=await import('../lib/googleNewsStore.js'),youtube=await import('../lib/youtubeStore.js'),tweets=await import('../lib/xTweetsStore.js'),tiktok=await import('../lib/tiktokVideosStore.js');
   const feeds=await import('../lib/googleNewsFeeds.js'),news=await import('../lib/cafeNews.js'),online=await import('../lib/onlineNotifier.js'),telegram=await import('../lib/telegramPush.js'),ntfy=await import('../lib/ntfyPush.js'),trends=await import('../lib/trendsTrialStore.js'),mike=await import('../lib/mikeThreadStore.js'),eye=await import('../lib/eyeThreadStore.js');
   const entry={id:1,ip:'198.51.100.1',sessionId:'outage-fixture',nickname:'Fixture',message:'Must not be acknowledged'},salon={...entry,seatId:'secret-1'},trial={id:'outage',startedAt:Date.now(),endsAt:Date.now()+86400000};
   const cases={
    'seat read':()=>seat.getActiveSeats(),'seat session':()=>seat.findActiveSeatForSession(entry.sessionId),'seat IP':()=>seat.findActiveSeatForIp(entry.ip),'seat write':()=>seat.recordSeatMessage(entry),'seat release':()=>seat.markSeatReleased(1),'seat leave':()=>seat.leaveSeatForIp(entry.ip),
    'salon read':()=>secret.getSecretRoomSeats(),'salon session':()=>secret.findSecretSeatForSession(entry.sessionId),'salon IP':()=>secret.findSecretSeatForIp(entry.ip),'salon write':()=>secret.takeSecretSeat(salon),'salon leave':()=>secret.leaveSecretSeat('secret-1'),'salon leave IP':()=>secret.leaveSecretSeatForIp(entry.ip),'salon release':()=>secret.markSecretSeatReleased('secret-1'),
    'regulars read':()=>regulars.getRegulars(),'regulars increment':()=>regulars.recordRegular(entry),'nickname read':()=>nickname.getNickname(entry.ip),'nickname set':()=>nickname.setNickname(entry.ip,'Fixture'),'nickname delete':()=>nickname.setNickname(entry.ip,''),
    'presence write':()=>presence.recordPresence(entry.ip,entry.sessionId),'presence count':()=>presence.getOnlineCount(),'presence peers':()=>presence.getOnlinePeers(),
    'state read':()=>state.getCafeState(entry.ip,{recordPing:false}),'state presence':()=>state.getCafeState(entry.ip),'state invalidate':()=>state.invalidateCafeState(),'state rebuild':()=>state.refreshCafeState(),
    'newsletter read':()=>newsletter.getLatestNewsletter(),'newsletter write':()=>newsletter.saveNewsletter({html:'<p>Must persist</p>'}),
    'products read':()=>daily.getCachedDailyProducts(),'products write':()=>daily.saveDailyProducts({products:[]}),
    'Google read':()=>google.getCachedGoogleNews(),'Google write':()=>google.saveGoogleNews({trends:{}}),'YouTube read':()=>youtube.getCachedYoutube(),'YouTube write':()=>youtube.saveYoutube({trends:{}}),'X read':()=>tweets.getCachedXTweets(),'X write':()=>tweets.saveXTweets({trends:{}}),'TikTok read':()=>tiktok.getCachedTikTokVideos(),'TikTok write':()=>tiktok.saveTikTokVideos({trends:{}}),
    'feeds read':()=>feeds.getTrialNewsFeeds(),'feeds collect previous state':()=>feeds.collectGoogleNewsFeeds(),'cafe news cache':()=>news.createCafeNewsService().getNews({area:'us',category:'tech'}),
    'online notification state':()=>online.notifyNewOnline(),'Telegram mute state':()=>telegram.telegramPush({title:'Fixture',body:'Must not send'}),'ntfy mute state':()=>ntfy.ntfyPush({title:'Fixture',body:'Must not send'}),
    'trends read':()=>trends.trendsTrialStore.read(),'trends start':()=>trends.trendsTrialStore.start(trial,{}),'trends lock':()=>trends.trendsTrialStore.acquireLock(),'trends report':()=>trends.trendsTrialStore.readReport(trial),
    'Mike read':()=>mike.getMikeThread(),'Mike append':()=>mike.appendMikeTurn('user',{message:'Must persist'}),'Mike clear':()=>mike.clearMikeThread(),'Eye read':()=>eye.getEyeThread(),'Eye append':()=>eye.appendEyeTurn('user',{message:'Must persist'}),'Eye clear':()=>eye.clearEyeThread()
   };
   for(const [name,run] of Object.entries(cases))await assert.rejects(run,isStorageUnavailableError,name);assert.equal(outbound,0);
  });
  await t.test('all public persistent read/write routes return real HTTP 503 without exposing credentials',async()=>{
   const cases=[
    ['seats','GET','?silent=1'],['seats','POST','',{id:1,sessionId:'outage-session',message:'Must persist'}],['seats','DELETE',''],
    ['secret-room','GET',''],['secret-room','POST','',{seatId:'secret-1',sessionId:'outage-session',message:'Must persist'}],['secret-room','DELETE',''],
    ['eye-thread','GET',''],['eye-thread','POST','',{question:'the eye'}],['eye-thread','DELETE',''],['mike-thread','GET',''],['mike-thread','POST','',{question:'mute',aiConsent:'groq-v1'}],['mike-thread','DELETE',''],
    ['nickname','GET',''],['nickname','POST','',{nickname:'Must persist'}],['taxi','GET',''],['taxi','POST',''],['pixoo','GET',''],['pixoo','POST',''],['pixoo/brightness','GET',''],['pixoo/brightness','POST','',{level:50}],['ntfy','GET',''],['ntfy','POST',''],
    ['products','GET',''],['x-tweets','GET','?q=fixture'],['tiktok-videos','GET','?q=fixture'],['youtube-search','GET','?q=fixture'],['google-news','GET','?q=fixture'],['product-image','GET','?q=fixture'],['presence/peers','GET',''],
    ['newsletter','GET',''],['newsletter','POST','',{html:'<p>Must persist</p>'}],['newsletter-widget','GET',''],['news-trial','GET',''],['google-trends','GET','?area=us'],['cafe-news','GET','?area=us&category=tech'],['stream','GET','?silent=1'],['visitor','POST','',{sid:'outage-session'}],['telegram','GET','?mode=online'],['telegram','GET',''],['cron/generate-products','GET','?force=1'],['cron/rescrape-only','GET','']
   ];
   for(const [name,method,suffix,body] of cases){
    const api=await route(name),response=await api[method](request('/api/'+name+suffix,method,body));assert.equal(response.status,503,method+' '+name);const value=await response.json();assert.ok(value.error,method+' '+name+' must report an error');assert.notEqual(value.ok,true);assert.ok(!JSON.stringify(value).includes(runtimeConnectionString));assert.ok(!JSON.stringify(value).includes('local-outage-auth'));
   }
   assert.equal(outbound,0,'No scrape, notification or AI request can hide a DB outage');
  });
  await t.test('input validation retains HTTP 400 before attempting persistence',async()=>{
   const nickname=await route('nickname'),image=await route('product-image'),seats=await route('seats'),brightness=await route('pixoo/brightness');
   assert.equal((await nickname.POST(request('/api/nickname','POST',{nickname:'x'.repeat(100)}))).status,400);assert.equal((await image.GET(request('/api/product-image'))).status,400);assert.equal((await seats.POST(request('/api/seats','POST',{id:99,message:'invalid'}))).status,400);assert.equal((await brightness.POST(request('/api/pixoo/brightness','POST',{level:101}))).status,400);assert.equal(outbound,0);
  });
  await query('GRANT SELECT,INSERT,UPDATE,DELETE ON cafe.entries TO cafe_runtime;');
  await t.test('a live stream reports a later storage failure and closes without inventing state',async()=>{
   const stream=await route('stream'),abort=new AbortController(),response=await stream.GET(new Request('https://local.example.invalid/api/stream?silent=1&tick=100',{signal:abort.signal}));assert.equal(response.status,200);const reader=response.body.getReader();let timer;
   try{
    const initial=new TextDecoder().decode((await reader.read()).value);assert.match(initial,/event: snapshot/);await query('REVOKE SELECT,INSERT,UPDATE,DELETE ON cafe.entries FROM cafe_runtime;');
    const next=await Promise.race([reader.read(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Stream did not close on database failure')),2500);})]);clearTimeout(timer);const error=new TextDecoder().decode(next.value);assert.match(error,/event: error/);assert.match(error,/"status":503/);assert.doesNotMatch(error,/event: state|event: snapshot/);assert.equal((await reader.read()).done,true);
   }finally{clearTimeout(timer);abort.abort();await reader.cancel().catch(()=>{});await query('GRANT SELECT,INSERT,UPDATE,DELETE ON cafe.entries TO cafe_runtime;');}
  });
  await t.test('external RSS failures retain the stale source fallback when storage itself works',async()=>{
   const {createCafeNewsService}=await import('../lib/cafeNews.js'),at=Date.now();const cached={area:'us',category:'tech',collectedAt:new Date(at-11*60000).toISOString(),items:[{title:'Real cached item',url:'https://example.invalid/item',source:'Fixture'}]};let cacheWrites=0;
   const service=createCafeNewsService({redis:{get:async key=>key.endsWith(':lock')?null:cached,set:async()=>{cacheWrites++;return 'OK';},eval:async()=>1},getTrialFeeds:async()=>({}),fetchImpl:async()=>{throw Error('RSS source offline');},now:()=>at});
   const result=await service.getNews({area:'us',category:'tech'});assert.equal(result.stale,true);assert.equal(result.items[0].title,'Real cached item');assert.ok(cacheWrites>0);assert.equal(outbound,0);
  });
 }finally{
  globalThis.fetch=originalFetch;await closeSupabaseStore();for(const key of keys){if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key];}
 }
}));
