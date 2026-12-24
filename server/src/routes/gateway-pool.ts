import { randomInt } from 'node:crypto';
import type Database from 'better-sqlite3';
import { ProviderRegistry } from '../lib/providers/registry.js';

type Vendor='openai'|'anthropic'|'google'|'xai';
export interface Upstream {id:string;provider:Vendor;tenantId:string;quota:number;priority:number;
  period?:'day'|'month'|'lifetime';tokenLimit?:number;costLimitMicros?:number;
}
export interface PoolGrant {tenantId:string;upstreams?:string[];strategy?:'priority'|'random'}

type Usage={used:number;tokens:number;costMicros:number};
type Allowance={reservedTotalTokens:number;reservedCostMicros:number};
function windows(now:number){
  const date=new Date(now).toISOString();
  return {lifetime:'lifetime',month:date.slice(0,7),day:date.slice(0,10)};
}
// Reservations belong to the UTC month of dispatch, even if settlement crosses midnight.
const pending=new Map<string,number>();
const pendingKey=(slot:Upstream,now:number)=>JSON.stringify([slot.tenantId,slot.id,windows(now).month]);
export function readPendingMicros(slot:Upstream,now:number):number{
  return pending.get(pendingKey(slot,now))??0;
}
export function readUsage(db:Database.Database,slot:Upstream,now:number):Usage{
  return db.prepare<[string,string,string],Usage>(`SELECT used,tokens,cost_micros costMicros FROM gateway_windows
    WHERE tenant_id=? AND upstream_id=? AND window=?`).get(slot.tenantId,slot.id,windows(now)[slot.period??'lifetime'])
    ??{used:0,tokens:0,costMicros:0};
}

export function createPool(db:Database.Database,upstreams:Upstream[],revision=0,clock=Date.now){
  const slots=new Map<string,Upstream & {client:ReturnType<ProviderRegistry['get']>}>();
  const secrets=new Set<string>();
  for(const item of upstreams){
    const {id,provider,tenantId,quota,priority}=item;
    const secret=process.env['AI_GATEWAY_KEY_'+id]?.trim();
    if(typeof id!=='string'||!/^[A-Z0-9_]{1,64}$/.test(id)||slots.has(id)||!tenantId
      ||!['openai','anthropic','google','xai'].includes(provider)||!Number.isSafeInteger(quota)||quota<0
      ||(item.period!==undefined&&!['day','month','lifetime'].includes(item.period))
      ||[item.tokenLimit,item.costLimitMicros].some(n=>n!==undefined&&(!Number.isSafeInteger(n)||n<0))
      ||!Number.isSafeInteger(priority)||!secret||secret.length<8||secrets.has(secret))throw new Error('Invalid gateway upstream');
    slots.set(id,{...item,client:new ProviderRegistry({[provider]:secret}).get(provider)});
    secrets.add(secret);
  }
  const increment=db.prepare(`INSERT INTO gateway_windows VALUES(?,?,?,1,?,?)
    ON CONFLICT(tenant_id,upstream_id,window) DO UPDATE SET used=used+1,
    tokens=tokens+excluded.tokens,cost_micros=cost_micros+excluded.cost_micros`);
  const adjust=db.prepare(`UPDATE gateway_windows SET tokens=tokens+?,cost_micros=cost_micros+?
    WHERE tenant_id=? AND upstream_id=? AND window=?`);
  const authorize=db.prepare(`SELECT 1 FROM gateway_keys k JOIN provider_config p ON p.tenant_id=k.tenant_id
    WHERE k.id=? AND k.tenant_id=? AND p.provider_key=? AND p.enabled=1`);
  const settingsRevision=db.prepare<[string],number>('SELECT coalesce((SELECT revision FROM gateway_settings WHERE tenant_id=?),0)').pluck();
  const claim=db.transaction((slot:Upstream,keyId:string,allowance:Allowance,authorized?:()=>boolean)=>{
    // A caller that can re-check its own grant does so here, under the write lock, so a settings save
    // that leaves the grant as it was does not withdraw it. Without one, any newer revision does.
    if(!authorize.get(keyId,slot.tenantId,slot.provider)
      ||(authorized?!authorized():settingsRevision.get(slot.tenantId)!==revision))throw new Error('Gateway access withdrawn');
    const now=clock(),usage=readUsage(db,slot,now);
    const {reservedTotalTokens:tokens,reservedCostMicros:cost}=allowance;
    if(usage.used>=slot.quota||tokens>(slot.tokenLimit??Infinity)-usage.tokens
      ||cost>(slot.costLimitMicros??Infinity)-usage.costMicros)return;
    const periods=Object.values(windows(now));
    for(const period of periods)increment.run(slot.tenantId,slot.id,period,tokens,cost);
    return {key:pendingKey(slot,now),cost,settle:db.transaction((actualTokens:number,actualCost:number)=>{
      for(const period of periods)adjust.run(actualTokens-tokens,actualCost-cost,slot.tenantId,slot.id,period);
    })};
  });
  return (grant:PoolGrant)=>{
    if(grant.upstreams===undefined)return undefined;
    if(!Array.isArray(grant.upstreams)||!grant.upstreams.length||new Set(grant.upstreams).size!==grant.upstreams.length
      ||!['priority','random'].includes(grant.strategy??'priority'))throw new Error('Invalid gateway pool');
    const allowed=grant.upstreams.map(id=>{
      const slot=slots.get(id);
      if(!slot||slot.tenantId!==grant.tenantId)throw new Error('Invalid gateway pool assignment');
      return slot;
    }).sort((a,b)=>a.priority-b.priority);
    return (model:string,keyId:string,authorized?:()=>boolean)=>{
      let exhausted=false;
      let adjustment:((tokens:number,cost:number)=>void)|undefined;
      return {
        get exhausted(){return exhausted},
        accepts:(id:string,provider:string)=>model===id&&allowed.some(s=>s.provider===provider),
        settle(tokens:number,cost:number){
          adjustment?.(tokens,cost);
          adjustment=undefined;
        },
        acquire(id:string,provider:string,allowance:Allowance){
          if(id!==model||adjustment)throw new Error('Invalid gateway dispatch');
          const candidates=allowed.filter(s=>s.provider===provider&&s.quota>0);
          while(candidates.length){
            const index=grant.strategy==='random'?randomInt(candidates.length):0;
            const slot=candidates.splice(index,1)[0]!;
            const reserved=claim.immediate(slot,keyId,allowance,authorized);
            if(!reserved)continue;
            const {key,cost,settle}=reserved;
            pending.set(key,(pending.get(key)??0)+cost);
            adjustment=(tokens,actual)=>{
              settle(tokens,actual);
              const remaining=(pending.get(key)??0)-cost;
              if(remaining>0)pending.set(key,remaining);
              else pending.delete(key);
            };
            return slot.client;
          }
          exhausted=true;
          throw new Error('Gateway quota exhausted');
        }
      };
    };
  };
}
export type GatewayPool=ReturnType<NonNullable<ReturnType<ReturnType<typeof createPool>>>>;
