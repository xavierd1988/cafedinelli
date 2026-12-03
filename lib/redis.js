import {getSupabaseStore} from './supabaseStore.js';
import {StorageUnavailableError} from './storagePolicy.js';

// Canonical shared storage only. Historical backend flags and Redis credentials
// cannot select a different data source or activate a local fallback.
export function getRedis(){
 if(typeof window!=='undefined')throw Error('Café storage is server-only');
 try{return getSupabaseStore();}catch{throw new StorageUnavailableError();}
}
