import {Redis} from '@upstash/redis';
import {getSupabaseStore} from './supabaseStore.js';
import {StorageUnavailableError} from './storagePolicy.js';

let client=null,scope=null;
// Supabase is canonical by default. Legacy Upstash requires an explicit switch
// during preparation; missing target configuration never changes the data source.
export function getRedis(){
 if(typeof window!=='undefined')throw Error('Café storage is server-only');
 const backend=process.env.CAFE_STORAGE_BACKEND||'supabase';
 if(backend==='supabase'){try{return getSupabaseStore();}catch{throw new StorageUnavailableError();}}
 if(backend!=='upstash')throw Error('Unsupported Café storage backend');
 const url=process.env.UPSTASH_REDIS_REST_URL,token=process.env.UPSTASH_REDIS_REST_TOKEN;
 if(!url||!token)throw Error('Upstash Redis non configuré');
 const current=url+'\0'+token;
 if(!client||scope!==current){client=new Redis({url,token});scope=current;}
 return client;
}
