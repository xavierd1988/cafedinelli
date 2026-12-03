import {NextResponse} from 'next/server.js';
import {makeMigrationGuard} from './lib/cafeMigrationControl.js';
const guard=makeMigrationGuard();
export async function proxy(request){
 if(process.env.MIGRATION_ENABLED!=='true')return NextResponse.next();
 return await guard(request)??NextResponse.next();
}
export const config={matcher:'/api/:path*'};
