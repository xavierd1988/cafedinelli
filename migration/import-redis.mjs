import pg from 'pg';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {cafePoolOptions} from '../lib/supabaseStore.js';
import {readPrivateConfig,verifySnapshot,decodeRow} from './export-redis.mjs';
function canonical(value){if(value===null||typeof value!=='object')return JSON.stringify(value);if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';}
function receipt(rows){return createHash('sha256').update(rows.map(row=>canonical(row)+'\n').join('')).digest('hex');}
export async function importSnapshot({config,directory,query,now=Date.now}){
 const target=config?.target;if(target?.allowImport!==true||!/^[-A-Za-z0-9_]{8,100}$/.test(target.stagingId||''))throw Error('Staging import requires explicit authorization');
 if(typeof query!=='function')throw Error('A migration database connection is required');const {manifest,rows}=await verifySnapshot(directory),at=now(),expected=rows.map(decodeRow).filter(row=>row.expiresAt===null||row.expiresAt>at).sort((a,b)=>a.key<b.key?-1:1);
 await query('BEGIN');try{
  await query("SELECT pg_advisory_xact_lock(hashtextextended('cafe:migration:import',0))");
  const stages=(await query('SELECT stage_id,snapshot_hash,status FROM cafe.migration_stages FOR UPDATE')).rows;
  if(stages.some(row=>row.status!=='staging'||row.stage_id!==target.stagingId))throw Error('The target is active or belongs to another migration');
  const count=Number((await query('SELECT COUNT(*) AS count FROM cafe.entries')).rows[0].count);if(!stages.length&&count!==0)throw Error('Refusing to replace an unrecognized nonempty target');
  await query('DELETE FROM cafe.entries');
  for(let first=0;first<expected.length;first+=100){const batch=expected.slice(first,first+100),values=batch.flatMap(row=>[row.key,row.type,JSON.stringify(row.value),row.expiresAt===null?null:new Date(row.expiresAt).toISOString()]),placeholders=batch.map((_,index)=>'('+[1,2,3,4].map((n)=>'$'+(index*4+n)+(n===3?'::jsonb':n===4?'::timestamptz':'')).join(',')+')').join(',');await query('INSERT INTO cafe.entries (key,type,value,expires_at) VALUES '+placeholders,values);}
  const stored=(await query('SELECT key,type,value,CASE WHEN expires_at IS NULL THEN NULL ELSE (extract(epoch FROM expires_at)*1000)::bigint END AS expires_ms FROM cafe.entries ORDER BY key')).rows.map(row=>({key:row.key,type:row.type,value:row.value,expiresAt:row.expires_ms===null?null:Number(row.expires_ms)})).sort((a,b)=>a.key<b.key?-1:1);
  if(canonical(expected)!==canonical(stored))throw Error('Target verification did not match the snapshot');
  await query("INSERT INTO cafe.migration_stages (stage_id,snapshot_hash,status,updated_at) VALUES ($1,$2,'staging',clock_timestamp()) ON CONFLICT (stage_id) DO UPDATE SET snapshot_hash=EXCLUDED.snapshot_hash,updated_at=EXCLUDED.updated_at WHERE cafe.migration_stages.status='staging'",[target.stagingId,manifest.sha256]);
  await query('COMMIT');return {stagingId:target.stagingId,active:false,sourceCount:rows.length,imported:stored.length,expiredExcluded:rows.length-stored.length,snapshotSha256:manifest.sha256,targetSha256:receipt(stored)};
 }catch(error){await query('ROLLBACK').catch(()=>{});throw error;}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 let client;try{const args=process.argv.slice(2),options={};for(let i=0;i<args.length;i++){if(args[i]==='--config')options.config=await readPrivateConfig(args[++i]);else if(args[i]==='--snapshot')options.directory=args[++i];else throw Error('Unknown import argument');}if(options.config?.target?.allowImport!==true)throw Error('Import not authorized');client=new pg.Client(cafePoolOptions(options.config.target.databaseURL,{allowLocal:options.config.target.localRehearsal===true,ca:options.config.target.databaseCA}));await client.connect();const result=await importSnapshot({...options,query:(sql,values)=>client.query(sql,values)});console.log(JSON.stringify(result));}catch{console.error('Café staging import failed; no credentials or row data were logged.');process.exitCode=1;}finally{await client?.end().catch(()=>{});}
}
