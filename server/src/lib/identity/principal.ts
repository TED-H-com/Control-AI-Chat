import type Database from 'better-sqlite3';
import type { Permission, RequestPrincipal, Role, TenantId } from '../../shared/api.js';
import { ROLES, TENANT_PERMISSIONS, fromStorageKey } from '../../shared/permissions.js';
import { isSessionLive } from './sessions.js';

// A program key and a browser session both use the current account grants.
export function accountPrincipal(db:Database.Database,userId:string,tenantId:string,sessionId:string):RequestPrincipal|null {
  const rows=db.prepare<[string,string],{role:Role;permission_key:string|null}>(`
    SELECT r.key role,rp.permission_key FROM users u
    JOIN tenants t ON t.id=u.tenant_id
    JOIN user_roles ur ON ur.tenant_id=u.tenant_id AND ur.user_id=u.id
    JOIN roles r ON r.id=ur.role_id AND (r.tenant_id IS NULL OR r.tenant_id=ur.tenant_id)
    LEFT JOIN role_permissions rp ON rp.role_id=r.id
    WHERE u.tenant_id=? AND u.id=? AND u.deleted_at IS NULL AND u.status='active' AND t.status='active'`).all(tenantId,userId);
  const roles=[...new Set(rows.map(row=>row.role).filter(role=>ROLES.includes(role)))];
  if(!roles.length)return null;
  const permissions=new Set<Permission>();
  for(const {permission_key} of rows){
    if(!permission_key)continue;
    const permission=fromStorageKey(permission_key);
    if(TENANT_PERMISSIONS.includes(permission))permissions.add(permission);
  }
  return {userId,tenantId:tenantId as TenantId,membershipId:userId,sessionId,roles,permissions};
}

export function sessionPrincipal(db:Database.Database,actor:RequestPrincipal,at:number):RequestPrincipal|null {
  return isSessionLive(db,actor,at)?accountPrincipal(db,actor.userId,actor.tenantId,actor.sessionId):null;
}
