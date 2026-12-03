import pg from 'pg';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readPrivateConfig,verifySnapshot,decodeRow} from './export-redis.mjs';
import {cafeOperatorPoolOptions} from './operator-pool.mjs';
import {verifySnapshotRows} from './bulk-store.mjs';
import {migrationPhase,safeMigrationFailure} from './operator-diagnostics.mjs';
export async function activateStage({config,directory,query,now=Date.now}){
 let phase='authorization',inTransaction=false;
 try{
  const target=config?.target;if(target?.allowActivate!==true||!/^[-A-Za-z0-9_]{8,100}$/.test(target.stagingId||'')||!/^[a-f0-9]{64}$/.test(target.snapshotSha256||''))throw Error('Explicit pinned activation required');
  phase='snapshot';const {manifest,rows}=await verifySnapshot(directory);if(manifest.sha256!==target.snapshotSha256||manifest.consistent!==true||manifest.sourceControl?.phase!=='frozen')throw Error('Activation requires the verified final frozen snapshot');
  phase='begin';await query('BEGIN');inTransaction=true;
  phase='set-timeout';await query("SET LOCAL statement_timeout='60s'");
  phase='lock';await query("SELECT pg_advisory_xact_lock(hashtextextended('cafe:migration:import',0))");phase='read-stage';const stages=(await query('SELECT stage_id,snapshot_hash,status FROM cafe.migration_stages FOR UPDATE')).rows;
  if(stages.length!==1||stages[0].stage_id!==target.stagingId||stages[0].snapshot_hash!==target.snapshotSha256||!['staging','active'].includes(stages[0].status))throw Error('Stage or snapshot changed');
  if(stages[0].status==='staging'){
   const at=now(),expected=rows.map(decodeRow).filter(row=>row.expiresAt===null||row.expiresAt>at).sort((a,b)=>a.key<b.key?-1:1);
   phase='verify-target';await verifySnapshotRows(query,expected,{at,errorMessage:'Final target content does not match the snapshot'});
   phase='write-stage';const updated=await query("UPDATE cafe.migration_stages SET status='active',updated_at=clock_timestamp() WHERE stage_id=$1 AND snapshot_hash=$2 AND status='staging' RETURNING status",[target.stagingId,target.snapshotSha256]);if(updated.rows[0]?.status!=='active')throw Error('Activation was not confirmed');
  }
  phase='commit';await query('COMMIT');inTransaction=false;phase='confirm-active';const confirmed=(await query('SELECT status,snapshot_hash FROM cafe.migration_stages WHERE stage_id=$1',[target.stagingId])).rows[0];if(confirmed?.status!=='active'||confirmed.snapshot_hash!==target.snapshotSha256)throw Error('Activation confirmation unavailable');return {active:true,stagingId:target.stagingId,snapshotSha256:target.snapshotSha256};
 }catch(error){if(inTransaction)await query('ROLLBACK').catch(()=>{});throw migrationPhase(error,phase);}
}
export async function cleanupTestPostgres({config,entry,regular=null,query}){
 if(config?.target?.allowCleanupTest!==true)throw Error('Explicit exact-test cleanup authorization required');
 const result=await query('SELECT cafe.cleanup_migration_test($1::jsonb,$2::jsonb) AS result',[JSON.stringify(entry),JSON.stringify(regular)]);if(!result.rows[0]?.result)throw Error('Cleanup confirmation unavailable');return result.rows[0].result;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 let client,phase='configuration';try{const args=process.argv.slice(2),options={};let action;for(let i=0;i<args.length;i++){if(args[i]==='--config')options.config=await readPrivateConfig(args[++i]);else if(args[i]==='--snapshot')options.directory=args[++i];else if(args[i]==='--action')action=args[++i];else throw Error('Unknown operator argument');}if(!['activate','cleanupTest'].includes(action))throw Error('Invalid operator action');if(options.config?.target?.[action==='activate'?'allowActivate':'allowCleanupTest']!==true)throw Error('Explicit operator authorization required');client=new pg.Client(cafeOperatorPoolOptions(options.config.target.databaseURL,{allowLocal:options.config.target.localRehearsal===true,ca:options.config.target.databaseCA}));phase='connect';await client.connect();phase=action==='cleanupTest'?'cleanup':'authorization';const query=(sql,values)=>client.query(sql,values);const result=action==='activate'?await activateStage({...options,query}):await cleanupTestPostgres({...options,query,entry:options.config.cleanup?.entry,regular:options.config.cleanup?.regular});console.log(JSON.stringify(result));}catch(error){console.error(JSON.stringify(safeMigrationFailure(error,phase)));process.exitCode=1;}finally{await client?.end().catch(()=>{});}
}
