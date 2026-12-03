import pg from 'pg';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {cafeOperatorPoolOptions} from './operator-pool.mjs';
import {readPrivateConfig,verifySnapshot,decodeRow} from './export-redis.mjs';
import {writeSnapshotRows,verifySnapshotRows} from './bulk-store.mjs';
import {migrationPhase,safeMigrationFailure} from './operator-diagnostics.mjs';
export async function importSnapshot({config,directory,query,now=Date.now}){
 let phase='authorization',inTransaction=false;
 try{
  const target=config?.target;if(target?.allowImport!==true||!/^[-A-Za-z0-9_]{8,100}$/.test(target.stagingId||''))throw Error('Staging import requires explicit authorization');
  if(typeof query!=='function')throw Error('A migration database connection is required');phase='snapshot';const {manifest,rows}=await verifySnapshot(directory),at=now(),expected=rows.map(decodeRow).filter(row=>row.expiresAt===null||row.expiresAt>at).sort((a,b)=>a.key<b.key?-1:1);
  phase='begin';await query('BEGIN');inTransaction=true;
  phase='set-timeout';await query("SET LOCAL statement_timeout='60s'");
  phase='lock';await query("SELECT pg_advisory_xact_lock(hashtextextended('cafe:migration:import',0))");
  phase='read-stage';const stages=(await query('SELECT stage_id,snapshot_hash,status FROM cafe.migration_stages FOR UPDATE')).rows;
  if(stages.some(row=>row.status!=='staging'||row.stage_id!==target.stagingId))throw Error('The target is active or belongs to another migration');
  phase='count-target';const count=Number((await query('SELECT COUNT(*) AS count FROM cafe.entries')).rows[0].count);if(!stages.length&&count!==0)throw Error('Refusing to replace an unrecognized nonempty target');
  phase='clear-staging';await query('DELETE FROM cafe.entries');
  phase='insert';await writeSnapshotRows(query,expected);
  phase='verify-target';const verified=await verifySnapshotRows(query,expected);
  phase='write-stage';await query("INSERT INTO cafe.migration_stages (stage_id,snapshot_hash,status,updated_at) VALUES ($1,$2,'staging',clock_timestamp()) ON CONFLICT (stage_id) DO UPDATE SET snapshot_hash=EXCLUDED.snapshot_hash,updated_at=EXCLUDED.updated_at WHERE cafe.migration_stages.status='staging'",[target.stagingId,manifest.sha256]);
  phase='commit';await query('COMMIT');inTransaction=false;return {stagingId:target.stagingId,active:false,sourceCount:rows.length,imported:verified.count,expiredExcluded:rows.length-verified.count,snapshotSha256:manifest.sha256,targetSha256:verified.targetSha256};
 }catch(error){if(inTransaction)await query('ROLLBACK').catch(()=>{});throw migrationPhase(error,phase);}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 let client,phase='configuration';try{const args=process.argv.slice(2),options={};for(let i=0;i<args.length;i++){if(args[i]==='--config')options.config=await readPrivateConfig(args[++i]);else if(args[i]==='--snapshot')options.directory=args[++i];else throw Error('Unknown import argument');}if(options.config?.target?.allowImport!==true)throw Error('Import not authorized');client=new pg.Client(cafeOperatorPoolOptions(options.config.target.databaseURL,{allowLocal:options.config.target.localRehearsal===true,ca:options.config.target.databaseCA}));phase='connect';await client.connect();const result=await importSnapshot({...options,query:(sql,values)=>client.query(sql,values)});console.log(JSON.stringify(result));}catch(error){console.error(JSON.stringify(safeMigrationFailure(error,phase)));process.exitCode=1;}finally{await client?.end().catch(()=>{});}
}
