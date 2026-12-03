import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir,stat} from 'node:fs/promises';
import {resolve,dirname,extname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {withLocalPostgres} from './test-cafe-postgres.mjs';
import {getRedis} from '../lib/redis.js';
import {closeSupabaseStore} from '../lib/supabaseStore.js';
import {isStorageUnavailableError,requiresPersistentStorage} from '../lib/storagePolicy.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),codeExtensions=new Set(['.js','.jsx','.ts','.tsx','.mjs','.cjs']);
async function exists(path){try{await stat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
async function files(directory){const output=[];for(const entry of await readdir(directory,{withFileTypes:true})){const name=join(directory,entry.name);if(entry.isDirectory())output.push(...await files(name));else if(codeExtensions.has(extname(name)))output.push(name);}return output;}
function imports(source,path){
 const file=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,path.endsWith('x')?ts.ScriptKind.TSX:ts.ScriptKind.JS),output=[];
 function visit(node){
  if((ts.isImportDeclaration(node)||ts.isExportDeclaration(node))&&node.moduleSpecifier&&ts.isStringLiteralLike(node.moduleSpecifier))output.push(node.moduleSpecifier.text);
  if(ts.isCallExpression(node)&&(node.expression.kind===ts.SyntaxKind.ImportKeyword||ts.isIdentifier(node.expression)&&node.expression.text==='require')&&node.arguments[0]&&ts.isStringLiteralLike(node.arguments[0]))output.push(node.arguments[0].text);
  ts.forEachChild(node,visit);
 }
 visit(file);return output;
}
async function resolveLocal(from,specifier){
 const base=specifier.startsWith('.')?resolve(dirname(from),specifier):specifier.startsWith('@/')?resolve(root,specifier.slice(2)):null;if(!base)return null;
 for(const candidate of [base,...[...codeExtensions].map(extension=>base+extension),...[...codeExtensions].map(extension=>join(base,'index'+extension))]){try{if((await stat(candidate)).isFile())return candidate;}catch(error){if(!['ENOENT','ENOTDIR'].includes(error.code))throw error;}}
 assert.fail('A local application import could not be resolved');
}
async function assertApplicationGraph(){
 const seen=new Set(),pending=await files(join(root,'app'));
 const prohibited=new Set([join(root,'lib/cafeMigrationControl.js'),join(root,'lib/rawUpstashReader.js')]);
 while(pending.length){
  const path=pending.pop();if(seen.has(path)||!codeExtensions.has(extname(path)))continue;seen.add(path);
  assert.ok(!prohibited.has(path)&&!path.startsWith(join(root,'migration')+'/'),'An operator-only migration module entered the active app graph');
  for(const specifier of imports(await readFile(path,'utf8'),path)){
   assert.ok(specifier!=='@upstash/redis'&&!specifier.startsWith('@upstash/redis/'),'The active application imports the removed Redis SDK');const local=await resolveLocal(path,specifier);if(local)pending.push(local);
  }
 }
 assert.ok(seen.has(join(root,'lib/redis.js')),'The canonical storage entry point must be checked in the application graph');
}

test('the active app ships no Upstash SDK or source migration endpoint and cannot reach archived export code',async()=>{
 const packageJSON=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
 for(const section of ['dependencies','devDependencies','optionalDependencies','peerDependencies'])assert.ok(!Object.hasOwn(packageJSON[section]??{},'@upstash/redis'));
 const lock=JSON.parse(await readFile(join(root,'package-lock.json'),'utf8'));assert.ok(!Object.hasOwn(lock.packages??{},'node_modules/@upstash/redis'));assert.ok(!Object.hasOwn(lock.packages?.['']?.dependencies??{},'@upstash/redis'));
 assert.equal(await exists(join(root,'proxy.js')),false);assert.equal(await exists(join(root,'app/api/internal/cafe-migration/route.js')),false);await assertApplicationGraph();
});

test('PostgreSQL remains canonical with default, old or unknown backend flags; errors never use legacy fallbacks',async t=>withLocalPostgres(async({runtimeConnectionString,command,query})=>{
 const names=['NODE_ENV','CAFE_STORAGE_BACKEND','CAFE_DATABASE_URL','CAFE_DATABASE_CA','UPSTASH_REDIS_REST_URL','UPSTASH_REDIS_REST_TOKEN'],before=Object.fromEntries(names.map(name=>[name,process.env[name]])),originalFetch=globalThis.fetch;let outbound=0;
 process.env.NODE_ENV='test';delete process.env.CAFE_DATABASE_CA;process.env.UPSTASH_REDIS_REST_URL='https://legacy-must-never-run.example.invalid';process.env.UPSTASH_REDIS_REST_TOKEN='local-fixture-never-a-real-credential';
 globalThis.fetch=async()=>{outbound++;throw Error('External access is forbidden in the canonical-storage test');};
 const regulars=await import('../lib/regularsStore.js'),newsletter=await import('../lib/newsletterStore.js'),mike=await import('../lib/mikeThreadStore.js');
 const apiRequest=path=>new Request('https://local.example.invalid/api/'+path,{headers:{'x-forwarded-for':'198.51.100.1'}});
 try{
  await t.test('missing PostgreSQL configuration fails closed even when Upstash variables and a legacy flag exist',async()=>{
   for(const flag of [undefined,'upstash','unknown-old-backend']){
    if(flag===undefined)delete process.env.CAFE_STORAGE_BACKEND;else process.env.CAFE_STORAGE_BACKEND=flag;delete process.env.CAFE_DATABASE_URL;
    assert.equal(requiresPersistentStorage(),true);assert.throws(()=>getRedis(),isStorageUnavailableError);await assert.rejects(()=>regulars.getRegulars(),isStorageUnavailableError);await assert.rejects(()=>newsletter.getLatestNewsletter(),isStorageUnavailableError);await assert.rejects(()=>mike.getMikeThread(),isStorageUnavailableError);await assert.rejects(()=>mike.appendMikeTurn('user',{message:'Must never be stored only in memory'}),isStorageUnavailableError);
    for(const name of ['products','newsletter','mike-thread']){const api=await import('../app/api/'+name+'/route.js'),response=await api.GET(apiRequest(name));assert.equal(response.status,503);assert.ok((await response.json()).error);}
   }
   assert.equal(outbound,0);
  });
  await t.test('all backend flags read and write the same real PostgreSQL data across independent clients',async()=>{
   process.env.CAFE_DATABASE_URL=runtimeConnectionString;const flags=[undefined,'upstash','unknown-old-backend'];
   for(const [index,flag] of flags.entries()){
    if(flag===undefined)delete process.env.CAFE_STORAGE_BACKEND;else process.env.CAFE_STORAGE_BACKEND=flag;
    const db=getRedis(),key='cafe:canonical:flag:'+index,value={index,message:'Shared canonical PostgreSQL value'};assert.equal(await db.set(key,value),'OK');assert.deepEqual(await command('get',[key]),value);
    await command('hset',['nicknames',{['198.51.100.'+index]:'Participant '+index}]);assert.equal(await getRedis().hget('nicknames','198.51.100.'+index),'Participant '+index);
    for(let previous=0;previous<=index;previous++)assert.equal((await db.get('cafe:canonical:flag:'+previous)).index,previous);
   }
   assert.equal(outbound,0);
  });
  await t.test('real PostgreSQL failures under the legacy flag propagate through stores and APIs',async()=>{
   process.env.CAFE_STORAGE_BACKEND='upstash';await query('REVOKE SELECT,INSERT,UPDATE,DELETE ON cafe.entries FROM cafe_runtime;');
   await assert.rejects(()=>getRedis().get('cafe:canonical:flag:0'),isStorageUnavailableError);await assert.rejects(()=>regulars.getRegulars(),isStorageUnavailableError);await assert.rejects(()=>newsletter.saveNewsletter({html:'Must not report success'}),isStorageUnavailableError);await assert.rejects(()=>mike.appendMikeTurn('user',{message:'Must not create memory fallback'}),isStorageUnavailableError);
   for(const name of ['products','newsletter','mike-thread']){const api=await import('../app/api/'+name+'/route.js');const response=await api.GET(apiRequest(name));assert.equal(response.status,503);assert.ok((await response.json()).error);}
   assert.equal(outbound,0);
  });
 }finally{
  globalThis.fetch=originalFetch;await closeSupabaseStore();for(const name of names){if(before[name]===undefined)delete process.env[name];else process.env[name]=before[name];}
 }
}));
