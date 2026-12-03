const phases=new Set(['configuration','connect','authorization','snapshot','begin','set-timeout','lock','read-stage','count-target','clear-staging','insert','verify-target','write-stage','commit','confirm-active','cleanup']);
export function migrationPhase(error,phase){if(error&&typeof error==='object')error.migrationPhase=phases.has(phase)?phase:'configuration';return error;}
export function safeMigrationFailure(error,phase='configuration'){
 const code=typeof error?.code==='string'&&/^[0-9A-Z]{5}$/.test(error.code)?error.code:['ETIMEDOUT','ECONNRESET','ECONNREFUSED','ENOTFOUND'].includes(error?.code)?error.code:error?.message==='Query read timeout'?'QUERY_TIMEOUT':'MIGRATION_CHECK_FAILED';
 return {event:'cafe.migration.failure',phase:phases.has(error?.migrationPhase)?error.migrationPhase:phases.has(phase)?phase:'configuration',code};
}
