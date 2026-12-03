import {createSharedThreadStore} from './sharedThreadStore.js';
export const THREAD_TTL_MS=30000;
const store=createSharedThreadStore('cafe:eye:thread','eye',THREAD_TTL_MS);
export const getEyeThread=store.get;
export const clearEyeThread=store.clear;
export function appendEyeTurn(role,payload,ownerIp=null,ttlMs=THREAD_TTL_MS,expectedThreadId){return store.append(role,payload,ownerIp,ttlMs,expectedThreadId);}
