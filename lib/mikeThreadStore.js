import {createSharedThreadStore} from './sharedThreadStore.js';
export const THREAD_TTL_MS=30000;
const store=createSharedThreadStore('cafe:mike:thread','mike',THREAD_TTL_MS);
export const getMikeThread=store.get;
export const clearMikeThread=store.clear;
export function appendMikeTurn(role,payload,ownerIp=null,expectedThreadId){return store.append(role,payload,ownerIp,THREAD_TTL_MS,expectedThreadId);}
