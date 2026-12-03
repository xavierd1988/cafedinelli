import pg from 'pg';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readPrivateConfig,verifySnapshot,decodeRow} from './export-redis.mjs';
import {cafePoolOptions} from '../lib/supabaseStore.js';
const canonical=value=>value===null||typeof value!=='object'?JSON.stringify(value):Array.isArray(value)?'['+value.map(canonical).join(',')+']':'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
export async function activateStage({config,directory,query,now=Date.now}){
 const target=config?.target;if(target?.allowActivate!==true||!/^[-A-Za-z0-9_]{8,100}$/.test(target.stagingId||'')||!/^[a-f0-9]{64}$/.test(target.snapshotSha256||''))throw Error('Explicit pinned activation required');
 const {manifest,rows}=await verifySnapshot(directory);if(manifest.sha256!==target.snapshotSha256||manifest.consistent!==true||manifest.sourceControl?.phase!=='frozen')throw Error('Activation requires the verified final frozen snapshot');
 await query('BEGIN');try{
  await query("SELECT pg_advisory_xact_lock(hashtextextended('cafe:migration:import',0))");const stages=(await query('SELECT stage_id,snapshot_hash,status FROM cafe.migration_stages FOR UPDATE')).rows;
  if(stages.length!==1||stages[0].stage_id!==target.stagingId||stages[0].snapshot_hash!==target.snapshotSha256||!['staging','active'].includes(stages[0].status))throw Error('Stage or snapshot changed');
  if(stages[0].status==='staging'){
   const at=now(),expected=rows.map(decodeRow).filter(row=>row.expiresAt===null||row.expiresAt>at).sort((a,b)=>a.key<b.key?-1:1),actual=(await query('SELECT key,type,value,CASE WHEN expires_at IS NULL THEN NULL ELSE (extract(epoch FROM expires_at)*1000)::bigint END AS expires_ms FROM cafe.entries WHERE expires_at IS NULL OR expires_at>$1::timestamptz',[new Date(at).toISOString()])).rows.map(row=>({key:row.key,type:row.type,value:row.value,expiresAt:row.expires_ms===null?null:Number(row.expires_ms)})).sort((a,b)=>a.key<b.key?-1:1);
   if(canonical(expected)!==canonical(actual))throw Error('Final target content does not match the snapshot');
   const updated=await query("UPDATE cafe.migration_stages SET status='active',updated_at=clock_timestamp() WHERE stage_id=$1 AND snapshot_hash=$2 AND status='staging' RETURNING status",[target.stagingId,target.snapshotSha256]);if(updated.rows[0]?.status!=='active')throw Error('Activation was not confirmed');
  }
  await query('COMMIT');const confirmed=(await query('SELECT status,snapshot_hash FROM cafe.migration_stages WHERE stage_id=$1',[target.stagingId])).rows[0];if(confirmed?.status!=='active'||confirmed.snapshot_hash!==target.snapshotSha256)throw Error('Activation confirmation unavailable');return {active:true,stagingId:target.stagingId,snapshotSha256:target.snapshotSha256};
 }catch(error){await query('ROLLBACK').catch(()=>{});throw error;}
}
export async function cleanupTestPostgres({config,entry,regular=null,query}){
 if(config?.target?.allowCleanupTest!==true)throw Error('Explicit exact-test cleanup authorization required');
 const result=await query('SELECT cafe.cleanup_migration_test($1::jsonb,$2::jsonb) AS result',[JSON.stringify(entry),JSON.stringify(regular)]);if(!result.rows[0]?.result)throw Error('Cleanup confirmation unavailable');return result.rows[0].result;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 let client;try{const args=process.argv.slice(2),options={};let action;for(let i=0;i<args.length;i++){if(args[i]==='--config')options.config=await readPrivateConfig(args[++i]);else if(args[i]==='--snapshot')options.directory=args[++i];else if(args[i]==='--action')action=args[++i];else throw Error('Unknown operator argument');}if(!['activate','cleanupTest'].includes(action))throw Error('Invalid operator action');if(options.config?.target?.[action==='activate'?'allowActivate':'allowCleanupTest']!==true)throw Error('Explicit operator authorization required');client=new pg.Client(cafePoolOptions(options.config.target.databaseURL,{allowLocal:options.config.target.localRehearsal===true,ca:options.config.target.databaseCA}));await client.connect();const query=(sql,values)=>client.query(sql,values);const result=action==='activate'?await activateStage({...options,query}):await cleanupTestPostgres({...options,query,entry:options.config.cleanup?.entry,regular:options.config.cleanup?.regular});console.log(JSON.stringify(result));}catch{console.error('Café operator action failed; no credentials or row data were logged.');process.exitCode=1;}finally{await client?.end().catch(()=>{});}
}
