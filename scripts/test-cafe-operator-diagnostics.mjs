import test from 'node:test';
import assert from 'node:assert/strict';
import {migrationPhase,safeMigrationFailure} from '../migration/operator-diagnostics.mjs';
import {writeSnapshotRows,verifySnapshotRows,snapshotReceipt} from '../migration/bulk-store.mjs';

test('operator errors expose only fixed phase and safe codes, never SQL, row data or credentials',()=>{
 const error=Object.assign(Error('private database URL, SQL statement, password and raw row'),{code:'57014',detail:'secret',query:'secret'});
 assert.deepEqual(safeMigrationFailure(migrationPhase(error,'insert')),{event:'cafe.migration.failure',phase:'insert',code:'57014'});
 assert.deepEqual(safeMigrationFailure(Error('Query read timeout'),'verify-target'),{event:'cafe.migration.failure',phase:'verify-target',code:'QUERY_TIMEOUT'});
 const invalid=Object.assign(Error('secret'),{code:'private-token-value',migrationPhase:'private-row'});
 assert.deepEqual(safeMigrationFailure(invalid,'private-url'),{event:'cafe.migration.failure',phase:'configuration',code:'MIGRATION_CHECK_FAILED'});
 assert.doesNotMatch(JSON.stringify(safeMigrationFailure(error)),/private|password|raw row|SQL/);
});
test('bounded helpers reject an oversized row and verify arbitrary Unicode keys independent of database order',async()=>{
 let queries=0;await assert.rejects(writeSnapshotRows(async()=>{queries++;},[{key:'cafe:oversized',type:'string',value:'x'.repeat(1024*1024),expiresAt:null}]),/bounded INSERT/);assert.equal(queries,0);
 const expected=[{key:'cafe:\u{10000}',type:'string',value:{a:1},expiresAt:null},{key:'cafe:\ue000',type:'string',value:{b:2},expiresAt:null}],database=expected.toReversed();
 const result=await verifySnapshotRows(async(sql,parameters)=>{assert.match(sql,/key COLLATE "C" > \$1/);assert.match(sql,/ORDER BY key COLLATE "C" LIMIT 8/);assert.deepEqual(parameters,[null,null]);return {rows:database.map(row=>({...row,expires_ms:null}))};},expected);
 assert.deepEqual(result,{count:2,targetSha256:snapshotReceipt(expected)});
 await assert.rejects(verifySnapshotRows(async()=>({rows:[{key:'cafe:unexpected',type:'string',value:'wrong',expires_ms:null}]}),expected),/did not match/);
});
