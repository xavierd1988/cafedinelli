import {createHash} from 'node:crypto';

export const INSERT_MAX_BYTES=1024*1024,INSERT_MAX_ROWS=100,VERIFY_PAGE_ROWS=8;
export function canonical(value){if(value===null||typeof value!=='object')return JSON.stringify(value);if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';}
export function snapshotReceipt(rows){const hash=createHash('sha256');for(const row of rows)hash.update(canonical(row)+'\n');return hash.digest('hex');}
const encodedBytes=values=>values.reduce((bytes,value)=>bytes+4+(value===null?0:Buffer.byteLength(value)),0);
export async function writeSnapshotRows(query,expected){
 let batch=[],values=[],bytes=0;
 async function flush(){
  if(!batch.length)return;
  const placeholders=batch.map((_,index)=>'('+[1,2,3,4].map(n=>'$'+(index*4+n)+(n===3?'::jsonb':n===4?'::timestamptz':'')).join(',')+')').join(','),sql='INSERT INTO cafe.entries (key,type,value,expires_at) VALUES '+placeholders;
  if(bytes+Buffer.byteLength(sql)>INSERT_MAX_BYTES)throw Error('Snapshot batch exceeds bounded INSERT capacity');
  await query(sql,values);batch=[];values=[];bytes=0;
 }
 for(const row of expected){
  const fields=[row.key,row.type,JSON.stringify(row.value),row.expiresAt===null?null:new Date(row.expiresAt).toISOString()],size=encodedBytes(fields);
  // Reserve more than the maximum SQL text/framing for 100 rows.
  if(size>INSERT_MAX_BYTES-16384)throw Error('Snapshot row exceeds bounded INSERT capacity');
  if(batch.length&&(batch.length>=INSERT_MAX_ROWS||bytes+size>INSERT_MAX_BYTES-16384))await flush();
  batch.push(row);values.push(...fields);bytes+=size;
 }
 await flush();
}
export async function verifySnapshotRows(query,expected,{at,errorMessage='Target verification did not match the snapshot'}={}){
 const remaining=new Map(expected.map(row=>[row.key,row]));let after=null,count=0;
 for(;;){
  const page=(await query('SELECT key,type,value,CASE WHEN expires_at IS NULL THEN NULL ELSE (extract(epoch FROM expires_at)*1000)::bigint END AS expires_ms FROM cafe.entries WHERE ($1::text IS NULL OR key COLLATE "C" > $1::text COLLATE "C") AND ($2::timestamptz IS NULL OR expires_at IS NULL OR expires_at>$2::timestamptz) ORDER BY key COLLATE "C" LIMIT 8',[after,at===undefined?null:new Date(at).toISOString()])).rows;
  if(!page.length)break;
  for(const stored of page){
   const row={key:stored.key,type:stored.type,value:stored.value,expiresAt:stored.expires_ms===null?null:Number(stored.expires_ms)},wanted=remaining.get(row.key);
   if(!wanted||canonical(wanted)!==canonical(row))throw Error(errorMessage);
   remaining.delete(row.key);count++;
  }
  after=page.at(-1).key;
  if(page.length<VERIFY_PAGE_ROWS)break;
 }
 if(remaining.size||count!==expected.length)throw Error(errorMessage);
 return {count,targetSha256:snapshotReceipt(expected)};
}
