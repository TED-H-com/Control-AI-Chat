import { normalizeBounded } from '../../lib/unicode.js';
import {createHmac,randomUUID} from 'node:crypto';
import type Database from 'better-sqlite3';
import type {RouteRequest,RouteResult} from '../../routes/types.js';
import {LOCALES,type TenantId} from '../../shared/api.js';
import {normalizeEmail} from '../../lib/identity/password.js';

const hour=3_600_000,day=24*hour;
export const APPLICATION_TTL_MS=30*day;
const headers={'Cache-Control':'no-store',Pragma:'no-cache'};

// Target selection is controlled only by the operator. No client slug or tenant ID is accepted.
export function registrationTarget(db:Database.Database):TenantId|null{
  const slug=process.env.COMMUNITY_TENANT_SLUG?.trim();
  if(!slug)return null;
  return db.prepare<[string],{id:TenantId}>("SELECT id FROM tenants WHERE slug=? AND status='active'").get(slug)?.id??null;
}

export function communityRegistration(db:Database.Database,request:RouteRequest,clock:()=>number,pepper:string,apply:boolean,
  record:(tenantId:TenantId,id:string)=>void):RouteResult{
  const target=registrationTarget(db);
  if(!apply)return {headers,body:{enabled:target!==null}};
  const error=(status:number,code:string,message:string):RouteResult=>({status,headers,
    body:{error:{code,message,requestId:request.requestId,retryable:status>=429}}});
  const unavailable=()=>error(503,'SERVICE_UNAVAILABLE','Registration is unavailable');
  if(!target)return unavailable();
  const input=request.body as Record<string,unknown>|null;
  const email=typeof input?.email==='string'?normalizeEmail(input.email):'';
  const name=typeof input?.displayName==='string'?normalizeBounded(input.displayName,'NFC').trim():'';
  const [local,domain]=email.split('@');
  if(email.length>254||!local||!domain||local.length>64||local.startsWith('.')||local.endsWith('.')||local.includes('..')||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(email)||
    !name||name.length>100||/[\p{Cc}\p{Cf}]/u.test(name))
    return error(422,'VALIDATION_ERROR','Enter a name and a valid email address');
  const locale=LOCALES.find(value=>value===input?.locale)??'en';
  const ip=request.headers.get('X-Gateway-Client-IP')??'unknown';
  const network=createHmac('sha256',pepper).update('community:'+ip).digest('hex');
  // An audit failure must still consume an attempt.
  const allowed=db.transaction(()=>{
    const at=clock();
    db.prepare('DELETE FROM registration_limits WHERE network_digest IN (SELECT network_digest FROM registration_limits WHERE expires_at<=? LIMIT 64)').run(at);
    return db.prepare(`INSERT INTO registration_limits(network_digest,attempts,expires_at) VALUES(?,1,?)
      ON CONFLICT(network_digest) DO UPDATE SET attempts=CASE WHEN expires_at<=? THEN 1 ELSE attempts+1 END,
      expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END
      WHERE expires_at<=? OR attempts<20 RETURNING attempts`).get(network,at+hour,at,at,at);
  }).immediate();
  if(!allowed)return error(429,'RATE_LIMITED','Try again later');

  const duplicate=Symbol('duplicate registration');
  const submit=db.transaction((at:number)=>{
    const id=randomUUID();
    // Try the append before checking the address. A duplicate rolls back this savepoint
    // so the log contains only applications that were actually created.
    record(target,id);
    // Reclaim this mailbox even when a bulk expiry exceeds the bounded sweep.
    db.prepare('DELETE FROM community_registrations WHERE tenant_id=? AND email=? AND decision IS NULL AND requested_at<=?')
      .run(target,email,at-APPLICATION_TTL_MS);
    const inserted=db.prepare(`INSERT INTO community_registrations(id,tenant_id,email,display_name,locale,requested_at,network_digest)
      SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM users WHERE tenant_id=? AND email=?)
      AND NOT EXISTS(SELECT 1 FROM community_registrations WHERE tenant_id=? AND email=? AND reviewed_at>?)
      ON CONFLICT(tenant_id,email) WHERE decision IS NULL DO NOTHING`)
      .run(id,target,email,name,locale,at,network,target,email,target,email,at-day);
    if(!inserted.changes)throw duplicate;
  });
  try{
    db.transaction(()=>{
      const at=clock();
      if(registrationTarget(db)!==target)throw new Error('Registration target changed');
      try{submit(at)}catch(error){if(error!==duplicate)throw error}
      // Expire old applications even when the current address was already registered.
      db.prepare(`DELETE FROM community_registrations WHERE id IN (
        SELECT a.id FROM community_registrations a WHERE coalesce(a.reviewed_at,a.requested_at)<=?
          AND NOT EXISTS(SELECT 1 FROM users u WHERE u.tenant_id=a.tenant_id AND u.id=a.invited_user_id
            AND u.status='invited' AND u.deleted_at IS NULL)
        LIMIT 64)`).run(at-APPLICATION_TTL_MS);
    }).immediate();
  }catch{
    return unavailable();
  }
  return {status:202,headers,body:{accepted:true}};
}
