import type { MiddlewareHandler } from 'hono';
import type { RequestPrincipal, TenantId } from '../../shared/types.js';
import type { AppVariables } from '../http/index.js';
import type { TenantDb } from '../db.js';
import { csrfProtection, type CsrfOptions } from './csrf.js';

export interface ApiAuthenticationOptions {
  readonly resolvePrincipal:(cookie:string|undefined)=>RequestPrincipal|null;
  readonly tenantDatabase:(tenantId:TenantId)=>TenantDb;
  /**
   * Re-reads a principal resolved earlier in this request: null once its session has been revoked
   * or has expired, or its account no longer resolves. Without it, a recheck resolves the request
   * cookie again, which also verifies the access token again and so refuses a request that outlasts
   * the token although its session is still live.
   */
  readonly currentPrincipal?:(principal:RequestPrincipal)=>RequestPrincipal|null;
}

export function apiV1Authentication(options:ApiAuthenticationOptions):MiddlewareHandler<{Variables:AppVariables}> {
  return async(c,next)=>{
    if(c.req.header('Authorization'))
      return c.json({error:{code:'UNAUTHENTICATED',message:'Browser bearer authentication is not accepted',requestId:c.get('requestId'),retryable:false}},401);
    const cookie=c.req.header('Cookie'),principal=options.resolvePrincipal(cookie);
    // The access token is verified once, here. Later rechecks in this request ask whether the
    // session is still live and what the account may do now.
    const current=options.currentPrincipal;
    c.set('reauthenticate',principal&&current?()=>current(principal):()=>options.resolvePrincipal(cookie));
    if(principal){
      c.set('principal',principal);
      c.set('tenant',{principal,db:options.tenantDatabase(principal.tenantId),requestId:c.get('requestId'),now:new Date()});
    }
    await next();
  };
}

export function apiV1CsrfProtection(options:CsrfOptions):MiddlewareHandler<{Variables:AppVariables}> {
  return csrfProtection(options);
}
