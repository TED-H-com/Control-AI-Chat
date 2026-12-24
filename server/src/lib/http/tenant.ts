import type { MiddlewareHandler } from 'hono';
import type { Permission, RequestPrincipal, Role, TenantId } from '../../shared/types.js';
import { forTenant, type TenantDb } from '../db.js';
import { apiError } from './errors.js';

export interface TenantContext {
  /** Recheck the authenticated identity and route grants before committing a write. On success
   *  `principal` reads as the account's current roles and permissions. */
  readonly reauthorize?:()=>void;
  readonly gatewayAuthorized?:()=>boolean;
  readonly gatewayTools?:import('../../routes/gateway-tools.js').GatewayTools|undefined;
  readonly gatewayHistory?:readonly import('../providers/types.js').ChatMessage[];
  readonly gatewayGate?:'enforce'|'monitor'|'off';
  readonly pool?:import('../../routes/gateway-pool.js').GatewayPool|undefined;
  readonly principal: RequestPrincipal;
  readonly db: TenantDb;
  readonly requestId: string;
  readonly now: Date;
}
export type AppVariables = { requestId:string; verifiedClientIp:string; reauthenticate:()=>RequestPrincipal|null; principal:RequestPrincipal; tenant:TenantContext };
export type AuthResolver = (authorization:string|undefined) => Promise<RequestPrincipal|null>|RequestPrincipal|null;

/**
 * `currentPrincipal` re-reads the principal resolved when the request arrived (null once its session
 * has ended or its account no longer resolves), as `apiV1Authentication` does. Without it, a recheck
 * resolves the Authorization header again. Writes recheck synchronously inside their transactions,
 * so an asynchronous resolver needs `currentPrincipal` for its writes to be accepted.
 */
export function requireAuth(resolvePrincipal:AuthResolver,currentPrincipal?:(principal:RequestPrincipal)=>RequestPrincipal|null): MiddlewareHandler<{Variables:AppVariables}> {
  return async (c,next) => {
    const authorization = c.req.header('Authorization');
    const principal = await resolvePrincipal(authorization);
    if (!principal) return apiError(c,401,'UNAUTHENTICATED','Authentication required');
    const requestId = c.get('requestId') || crypto.randomUUID();
    // Writes recheck the caller synchronously inside their transactions. A resolver that can only
    // answer asynchronously cannot do that, so without `currentPrincipal` its recheck refuses
    // rather than reusing this answer.
    if (currentPrincipal) c.set('reauthenticate',()=>currentPrincipal(principal));
    else c.set('reauthenticate',()=>{
      const current = resolvePrincipal(authorization);
      if (current instanceof Promise) { current.catch(()=>undefined); return null; }
      return current;
    });
    c.set('principal',principal);
    c.set('tenant',{principal,db:forTenant({tenantId:principal.tenantId}),requestId,now:new Date()});
    await next();
  };
}
export function requireRole(...roles:readonly Role[]): MiddlewareHandler<{Variables:AppVariables}> {
  return async (c,next) => {
    const principal = c.get('principal');
    if (!principal || !roles.some(role => principal.roles.includes(role))) {
      return apiError(c,403,'FORBIDDEN','Insufficient role');
    }
    await next();
  };
}
export function requirePermission(permission:Permission): MiddlewareHandler<{Variables:AppVariables}> {
  return async (c,next) => {
    if (!c.get('principal')?.permissions.has(permission)) return apiError(c,403,'FORBIDDEN','Insufficient permission');
    await next();
  };
}
export function asTenantId(value:string): TenantId { return value as TenantId; }
