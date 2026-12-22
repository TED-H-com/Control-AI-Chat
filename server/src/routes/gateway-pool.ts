import { randomInt } from 'node:crypto';
import type Database from 'better-sqlite3';
import { ProviderRegistry } from '../lib/providers/registry.js';

type Vendor='openai'|'anthropic'|'google'|'xai';
export interface Upstream {id:string;provider:Vendor;tenantId:string;quota:number;priority:number}
export interface PoolGrant {tenantId:string;upstreams?:string[];strategy?:'priority'|'random'}

export function createPool(db:Database.Database,upstreams:Upstream[],revision=0){
  const slots=new Map<string,Upstream & {client:ReturnType<ProviderRegistry['get']>}>();
  const secrets=new Set<string>();
  for(const item of upstreams){
    const {id,provider,tenantId,quota,priority}=item;
    const secret=process.env['AI_GATEWAY_KEY_'+id]?.trim();
    if(typeof id!=='string'||!/^[A-Z0-9_]{1,64}$/.test(id)||slots.has(id)||!tenantId
      ||!['openai','anthropic','google','xai'].includes(provider)||!Number.isSafeInteger(quota)||quota<0
      ||!Number.isSafeInteger(priority)||!secret||secret.length<8||secrets.has(secret))throw new Error('Invalid gateway upstream');
    slots.set(id,{...item,client:new ProviderRegistry({[provider]:secret}).get(provider)});
    secrets.add(secret);
  }
  const claim=db.prepare(`INSERT INTO gateway_usage(tenant_id,upstream_id,used) VALUES (?,?,1)
    ON CONFLICT(tenant_id,upstream_id) DO UPDATE SET used=used+1 WHERE used<?`);
  return (grant:PoolGrant)=>{
    if(grant.upstreams===undefined)return undefined;
    if(!Array.isArray(grant.upstreams)||!grant.upstreams.length||new Set(grant.upstreams).size!==grant.upstreams.length
      ||!['priority','random'].includes(grant.strategy??'priority'))throw new Error('Invalid gateway pool');
    const allowed=grant.upstreams.map(id=>{
      const slot=slots.get(id);
      if(!slot||slot.tenantId!==grant.tenantId)throw new Error('Invalid gateway pool assignment');
      return slot;
    }).sort((a,b)=>a.priority-b.priority);
    return (model:string,keyId:string)=>{
      let exhausted=false;
      return {
        get exhausted(){return exhausted},
        accepts:(id:string,provider:string)=>model===id&&allowed.some(s=>s.provider===provider),
        acquire(id:string,provider:string){
          if(id!==model||!db.prepare(`SELECT 1 FROM gateway_keys k JOIN provider_config p ON p.tenant_id=k.tenant_id
            WHERE k.id=? AND k.tenant_id=? AND p.provider_key=? AND p.enabled=1
            AND coalesce((SELECT revision FROM gateway_settings WHERE tenant_id=k.tenant_id),0)=?`).get(keyId,grant.tenantId,provider,revision))
            throw new Error('Gateway access withdrawn');
          const candidates=allowed.filter(s=>s.provider===provider&&s.quota>0);
          while(candidates.length){
            const index=grant.strategy==='random'?randomInt(candidates.length):0;
            const slot=candidates.splice(index,1)[0]!;
            if(claim.run(grant.tenantId,slot.id,slot.quota).changes)return slot.client;
          }
          exhausted=true;
          throw new Error('Gateway quota exhausted');
        }
      };
    };
  };
}
export type GatewayPool=ReturnType<NonNullable<ReturnType<ReturnType<typeof createPool>>>>;
