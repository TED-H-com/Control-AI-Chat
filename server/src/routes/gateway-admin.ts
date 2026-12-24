import { providerStatement } from './gateway-billing.js';
import { randomUUID } from 'node:crypto';
import type { AuditService } from '../lib/audit/index.js';
import {auditKeyRevocation,gatewayAuditContext,type GatewayKey} from '../lib/gateway-keys.js';
import type Database from 'better-sqlite3';
import type { Hono } from 'hono';
import type { RequestPrincipal,TenantId } from '../shared/api.js';
import { apiError } from '../lib/http/index.js';
import type { RouteEnv } from './types.js';
import { readPendingMicros,readUsage,createPool,type PoolGrant,type Upstream } from './gateway-pool.js';

export interface Grant extends PoolGrant {id:string;tenantId:string;userId:string;models:string[];
  modules?:('models'|'chat'|'files'|'tools')[];
  gate?:'enforce'|'monitor'|'off';
  monitor?:boolean;
  blocked?:boolean;
}
export interface GatewayConfig {grants:Grant[];upstreams?:Upstream[];adminTenants?:string[]}
export interface GatewayAuth {
  principal:(user:string,tenant:string,session:string)=>RequestPrincipal|null;
  sessionActive:(tenantId:TenantId,userId:string,sessionId:string,at:number)=>boolean;
}

// Everything in a compiled grant that decides what its key may do: the holder, the modules, models
// and gate, the blocked flag, and the upstream slots with their quotas and limits. Logging is not.
function grantTerms(grant:Grant,upstreams:readonly Upstream[]):string{
  const sorted=(values:readonly string[]|undefined)=>values===undefined?null:[...values].sort();
  const slots=[...(grant.upstreams??[])].sort().map(id=>{
    const slot=upstreams.find(s=>s.id===id);
    return slot?[slot.id,slot.tenantId,slot.provider,slot.quota,slot.priority,slot.period??null,slot.tokenLimit??null,slot.costLimitMicros??null]:[id];
  });
  return JSON.stringify([grant.id,grant.tenantId,grant.userId,sorted(grant.models),sorted(grant.modules),grant.gate??'enforce',
    grant.blocked===true,grant.strategy??'priority',slots]);
}

function compile(db:Database.Database,config:GatewayConfig,revision=0){
  const createAssignment=createPool(db,config.upstreams??[],revision);
  const grants=new Map<string,Grant & {assignment:ReturnType<typeof createAssignment>;terms:string}>();
  if(!Array.isArray(config.grants))throw new Error('Invalid gateway grants');
  for(const grant of config.grants){
    if((grant.modules!==undefined&&(!Array.isArray(grant.modules)||grant.modules.some(m=>m!=='chat'&&m!=='models'&&m!=='files'&&m!=='tools')))
      ||(grant.monitor!==undefined&&typeof grant.monitor!=='boolean')
      ||(grant.blocked!==undefined&&typeof grant.blocked!=='boolean')
      ||(grant.gate!==undefined&&!['enforce','monitor','off'].includes(grant.gate))
      ||typeof grant.id!=='string'||!/^[\w.-]{1,64}$/.test(grant.id)||grants.has(grant.id)
      ||!grant.tenantId||!grant.userId||!Array.isArray(grant.models)||!grant.models.length
      ||grant.models.some(m=>typeof m!=='string'||!m.trim()))throw new Error('Invalid gateway grant');
    grants.set(grant.id,{...grant,assignment:createAssignment(grant),terms:grantTerms(grant,config.upstreams??[])});
  }
  return grants;
}

type Policy={grants:Grant[];upstreams:Upstream[]};
type Snapshot=Policy & {revision:number};

export function mountAdmin(app:Hono<RouteEnv>,db:Database.Database,config:GatewayConfig,audit:AuditService,{principal,sessionActive}:GatewayAuth){
  const defaults=compile(db,config);
  if(config.adminTenants!==undefined&&(!Array.isArray(config.adminTenants)||config.adminTenants.some(t=>typeof t!=='string'||!t)))throw new Error('Invalid gateway delegation');
  const delegated=new Set(config.adminTenants);
  const canManage=(p:RequestPrincipal)=>delegated.has(p.tenantId)&&p.roles.includes('owner');
  const settings=db.prepare<[string],{revision:number;policy:string}>('SELECT revision,policy FROM gateway_settings WHERE tenant_id=?');
  const slots=(tenantId:string)=>(config.upstreams??[]).filter(s=>s.tenantId===tenantId);
  const members=db.prepare<[string],{id:string;name:string}>("SELECT id,display_name name FROM users WHERE tenant_id=? AND deleted_at IS NULL AND status='active' ORDER BY name");
  const catalog=db.prepare<[string],{id:string;name:string;provider:string}>('SELECT id,display_name name,provider_key provider FROM model_catalog WHERE tenant_id=? AND enabled=1 ORDER BY name');
  const grantModels=db.prepare<[string],{id:string;provider:string}>('SELECT id,provider_key provider FROM model_catalog WHERE tenant_id=?');
  const keys=db.prepare('SELECT id,user_id userId,grant_id grantId FROM gateway_keys WHERE tenant_id=?');
  const cache=new Map<string,{revision:number;entries:ReturnType<typeof compile>}>();
  const allowedSlots=(tenantId:string,policy:Policy)=>{
    const registered=slots(tenantId);
    return policy.upstreams.every(s=>s.tenantId===tenantId&&registered.some(r=>r.id===s.id&&r.provider===s.provider));
  };
  function current(tenantId:string){
    const row=settings.get(tenantId);
    if(!row)return defaults;
    if(!delegated.has(tenantId))return new Map<string,never>();
    const cached=cache.get(tenantId);
    if(cached?.revision===row.revision)return cached.entries;
    const policy=JSON.parse(row.policy) as Policy;
    // Removing or reassigning an operator slot cannot give it to the old tenant.
    const entries=allowedSlots(tenantId,policy)?compile(db,policy,row.revision):new Map<string,never>();
    cache.set(tenantId,{revision:row.revision,entries});
    return entries;
  }
  function snapshot(tenantId:string){
    const row=settings.get(tenantId);
    const policy:Policy=row?JSON.parse(row.policy):{grants:config.grants.filter(g=>g.tenantId===tenantId),upstreams:[]};
    const upstreams=slots(tenantId).map(s=>policy.upstreams.find(o=>o.id===s.id&&o.provider===s.provider)??s);
    // Only the documented editable fields cross the operator/browser boundary.
    return {revision:row?.revision??0,tenantId,
      grants:policy.grants.map(({id,userId,models,modules,gate,monitor,blocked,strategy,upstreams})=>
        ({id,tenantId,userId,models,modules,gate,monitor,blocked,strategy,upstreams})),
      upstreams:upstreams.map(({id,provider,quota,priority,period,tokenLimit,costLimitMicros})=>
        ({id,tenantId,provider,quota,priority,period,tokenLimit,costLimitMicros})),
      usage:Object.fromEntries(upstreams.map(s=>[s.id,readUsage(db,s,Date.now())])),keys:keys.all(tenantId),
      users:members.all(tenantId),models:catalog.all(tenantId)};
  }
  function validate(tenantId:string,body:Snapshot){
    if(!Array.isArray(body.grants)||body.grants.length>500||!Array.isArray(body.upstreams)
      ||!allowedSlots(tenantId,body)||body.upstreams.length!==slots(tenantId).length)throw new Error();
    const users=new Set(members.all(tenantId).map(u=>u.id));
    // A grant may keep a model that was disabled later: dispatch still refuses it, and an unrelated
    // quota edit must not fail because of it.
    const models=grantModels.all(tenantId);
    for(const slot of body.upstreams){
      if(Object.keys(slot).some(k=>!['id','tenantId','provider','priority','quota','period','tokenLimit','costLimitMicros'].includes(k)))throw new Error();
    }
    for(const g of body.grants){
      if(g.tenantId!==tenantId||!users.has(g.userId)||!Array.isArray(g.upstreams)||!g.upstreams.length
        ||Object.keys(g).some(k=>!['id','tenantId','userId','modules','models','gate','blocked','monitor','strategy','upstreams'].includes(k))
        ||!g.models.every(id=>models.some(m=>m.id===id&&body.upstreams.some(s=>s.provider===m.provider&&g.upstreams!.includes(s.id)))))throw new Error();
    }
    const policy={grants:body.grants,upstreams:body.upstreams};
    compile(db,policy);
    return policy;
  }
  function checkOwner(actor:RequestPrincipal,at:number){
    const {tenantId,userId,sessionId}=actor;
    if(!sessionActive(tenantId,userId,sessionId,at))return 'unauthenticated';
    const owner=principal(userId,tenantId,sessionId);
    return owner&&canManage(owner)?null:'forbidden';
  }
  // The policy is validated only after the owner check, so a caller without access cannot use the
  // validation answer to learn which users or models exist.
  const save=(actor:RequestPrincipal,requestId:string,body:Snapshot)=>audit.transact(tx=>{
    const {tenantId,userId}=actor,at=Date.now(),revision=body.revision;
    const refusal=checkOwner(actor,at);
    if(refusal)return refusal;
    let policy:Policy;
    try{policy=validate(tenantId,body)}catch{return 'invalid'}
    if((settings.get(tenantId)?.revision??0)!==revision)return 'conflict';
    db.prepare(`INSERT INTO gateway_settings(tenant_id,revision,policy,author,updated_at) VALUES (?,1,?,?,?)
      ON CONFLICT(tenant_id) DO UPDATE SET revision=revision+1,policy=excluded.policy,author=excluded.author,updated_at=excluded.updated_at`)
      .run(tenantId,JSON.stringify(policy),userId,at);
    const revoked=db.prepare<[string,string],GatewayKey>(`DELETE FROM gateway_keys WHERE tenant_id=? AND NOT EXISTS (
      SELECT 1 FROM json_each(?) g WHERE g.value->>'id'=grant_id AND g.value->>'userId'=user_id)
      RETURNING id,user_id userId`).all(tenantId,JSON.stringify(policy.grants));
    tx.append({...gatewayAuditContext(actor,requestId,at),action:'admin.gateway_settings_changed',
      target:{type:'tenant',id:tenantId},metadata:{revision:revision+1}});
    for(const key of revoked)auditKeyRevocation(tx,actor,requestId,key,'grant_removed',at);
    return 'saved';
  });
  const path='/api/v1/gateway/admin';
  app.use(path+'/*',async(c,next)=>{
    c.header('Cache-Control','no-store');
    if(!c.get('principal')||!canManage(c.get('principal')))return c.json({error:{message:'Owner delegation required'}},403);
    await next();
  });
  app.get(path,c=>c.json(snapshot(c.get('principal').tenantId)));
  app.get(path+'/billing/:id',async c=>{
    const slot=slots(c.get('principal').tenantId).find(s=>s.id===c.req.param('id'));
    if(!slot)return c.json({error:{message:'Unknown upstream'}},404);
    const now=Date.now();
    try{
      const pendingMicros=readPendingMicros(slot,now);
      const localMicros=Math.max(0,readUsage(db,{...slot,period:'month'},now).costMicros-pendingMicros);
      const statement=await providerStatement(slot,now);
      if(!statement)return c.json({error:{message:'No billing connection'}},409);
      return c.json({...statement,localMicros,pendingMicros,differenceMicros:statement.spentMicros-localMicros,asOf:now});
    }catch{return c.json({error:{message:'Statement unavailable'}},502)}
  });
  app.put(path,async c=>{
    const actor=c.get('principal'),{tenantId}=actor;
    const body=await c.req.json<Snapshot>().catch(()=>null);
    if(!body||typeof body!=='object'||!Number.isSafeInteger(body.revision))return c.json({error:{message:'Invalid gateway policy'}},400);
    const result=save(actor,c.get('requestId')??randomUUID(),body);
    if(result==='unauthenticated')return apiError(c,401,'UNAUTHENTICATED','Authentication required');
    if(result==='forbidden')return c.json({error:{message:'Owner delegation required'}},403);
    if(result==='invalid')return c.json({error:{message:'Invalid gateway policy'}},400);
    if(result==='conflict')return c.json({error:{message:'Reload current policy'}},409);
    return c.json(snapshot(tenantId));
  });
  app.delete(`${path}/keys/:id`,c=>{
    const actor=c.get('principal');
    return audit.transact(tx=>{
      const at=Date.now(),refusal=checkOwner(actor,at);
      if(refusal==='unauthenticated')return apiError(c,401,'UNAUTHENTICATED','Authentication required');
      if(refusal==='forbidden')return c.json({error:{message:'Owner delegation required'}},403);
      const key=db.prepare<[string,string],GatewayKey>('DELETE FROM gateway_keys WHERE tenant_id=? AND id=? RETURNING id,user_id userId')
        .get(actor.tenantId,c.req.param('id'));
      if(key)auditKeyRevocation(tx,actor,c.get('requestId')??randomUUID(),key,'admin',at);
      return c.body(null,204);
    });
  });
  return {current,canManage};
}
