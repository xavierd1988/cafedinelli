import {cafePoolOptions} from '../lib/supabaseStore.js';

// Large snapshot verification is operator-only; API request budgets stay unchanged.
export function cafeOperatorPoolOptions(value,options={}){
 return {...cafePoolOptions(value,options),statement_timeout:60000,query_timeout:90000,application_name:'cafedinelli-migration'};
}
