export class StorageUnavailableError extends Error{
 constructor(){super('Café shared storage is unavailable. Please retry.');this.name='StorageUnavailableError';this.code='CAFE_STORAGE_UNAVAILABLE';this.status=503;}
}
export const requiresPersistentStorage=(env=process.env)=>(env.CAFE_STORAGE_BACKEND||'supabase')!=='upstash';
export const isStorageUnavailableError=error=>error instanceof StorageUnavailableError||error?.code==='CAFE_STORAGE_UNAVAILABLE';
export function throwIfPersistentStorage(error){if(requiresPersistentStorage())throw isStorageUnavailableError(error)?error:new StorageUnavailableError();}
export function rethrowStorageUnavailable(error){if(isStorageUnavailableError(error))throw error;}
export function storageFailureResponse(error){if(!isStorageUnavailableError(error))return null;return Response.json({error:'Café shared storage is temporarily unavailable. No change was confirmed.'},{status:503,headers:{'Cache-Control':'no-store'}});}
export function withStorageErrors(handler){return async(...args)=>{try{return await handler(...args);}catch(error){const response=storageFailureResponse(error);if(response)return response;throw error;}};}
