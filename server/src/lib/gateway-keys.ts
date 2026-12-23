import type Database from 'better-sqlite3';
import type {RequestPrincipal,TenantId} from '../shared/api.js';
import type {AuditTransaction} from './audit/index.js';
import type {TenantDb} from './db.js';

export interface GatewayKey {id:string;userId:string}

// Call inside the account or MFA transaction. Only deleted rows produce audit events.
export function revokeUserGatewayKeys(db:Database.Database,tenant:TenantDb,userId:string,record:(key:GatewayKey)=>void){
  const revoke=db.prepare<[TenantId,string],GatewayKey>('DELETE FROM gateway_keys WHERE tenant_id=? AND user_id=? RETURNING id,user_id userId');
  for(const key of tenant.all(revoke,userId))record(key);
}

export function gatewayAuditContext(actor:RequestPrincipal,requestId:string,at:number){
  return {tenantId:actor.tenantId,outcome:'success',
    actor:{type:'user',id:actor.userId,sessionId:actor.sessionId,ip:null,userAgent:null,authMethod:null},
    context:{requestId,traceId:null,source:'http',occurredAtMs:at}} as const;
}

export function auditKeyRevocation(tx:AuditTransaction,actor:RequestPrincipal,requestId:string,key:GatewayKey,reason:string,at:number){
  tx.append({...gatewayAuditContext(actor,requestId,at),action:'identity.gateway_key_revoked',subjectUserId:key.userId,
    target:{type:'gateway_key',id:key.id},metadata:{reason}});
}
