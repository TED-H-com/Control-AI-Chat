import { createPool,type PoolGrant,type Upstream } from './gateway-pool.js';
import { createHash,randomBytes,randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { Hono } from 'hono';
import type { RequestPrincipal,TenantId,StreamEvent } from '../shared/api.js';
import type { TenantContext } from '../lib/http/index.js';
import { RateLimiter } from '../lib/governance/rateLimit.js';
import { governanceRateLimit } from '../lib/middleware/rate-limit.js';
import { createChatRoutes,type ChatPipelineServices } from './chat.js';
import type { RouteEnv } from './types.js';

interface Grant extends PoolGrant {id:string;tenantId:string;userId:string;models:string[];
  modules?:('models'|'chat')[];
  gate?:'enforce'|'monitor'|'off';
  monitor?:boolean;
  blocked?:boolean;
}
interface Options {
  db:Database.Database;
  chat:ChatPipelineServices;
  forTenant:(scope:{tenantId:TenantId})=>TenantContext['db'];
  principal:(user:string,tenant:string,session:string)=>RequestPrincipal|null;
  config:{grants:Grant[];upstreams?:Upstream[]};
}
type KeyRow={id:string;tenant_id:string;user_id:string;grant_id:string};
const digest=(token:string)=>createHash('sha256').update(token).digest('hex');
const error=(message:string)=>({error:{message,type:'gateway_error'}});

export function mountGateway(app:Hono<RouteEnv>,{db,chat,forTenant,principal,config}:Options){
  const createAssignment=createPool(db,config.upstreams??[]);
  const grants=new Map<string,Grant & {assignment:ReturnType<typeof createAssignment>}>();
  if(!Array.isArray(config.grants))throw new Error('Invalid gateway grants');
  for(const grant of config.grants){
    if((grant.modules!==undefined&&(!Array.isArray(grant.modules)||grant.modules.some(m=>m!=='chat'&&m!=='models')))
      ||(grant.monitor!==undefined&&typeof grant.monitor!=='boolean')
      ||(grant.blocked!==undefined&&typeof grant.blocked!=='boolean')
      ||(grant.gate!==undefined&&!['enforce','monitor','off'].includes(grant.gate))
      ||typeof grant.id!=='string'||!/^[\w.-]{1,64}$/.test(grant.id)||grants.has(grant.id)
      ||!grant.tenantId||!grant.userId||!Array.isArray(grant.models)||!grant.models.length
      ||grant.models.some(m=>typeof m!=='string'||!m.trim()))throw new Error('Invalid gateway grant');
    grants.set(grant.id,{...grant,assignment:createAssignment(grant)});
  }
  const owns=(g:Grant,p:RequestPrincipal)=>g.tenantId===p.tenantId&&g.userId===p.userId;
  const path='/api/v1/gateway/keys';
  app.use(path+'/*',async(c,next)=>{
    c.header('Cache-Control','no-store');
    if(!c.get('principal')?.permissions.has('chat:use'))return c.json(error('Sign in required'),403);
    await next();
  });
  app.get(path,c=>{
    const p=c.get('principal');
    const keys=db.prepare('SELECT id,grant_id AS grantId,created_at AS createdAt FROM gateway_keys WHERE tenant_id=? AND user_id=? ORDER BY created_at DESC').all(p.tenantId,p.userId);
    return c.json({keys,grants:[...grants.values()].filter(g=>!g.blocked&&owns(g,p)).map(({id,models})=>({id,models}))});
  });
  app.post(path,async c=>{
    const p=c.get('principal');
    const body=await c.req.json().catch(()=>null);
    const grant=grants.get(body?.grant);
    if(!grant||grant.blocked||!owns(grant,p))return c.json(error('Grant unavailable'),403);
    const id=randomUUID(),token='gw_'+randomBytes(32).toString('base64url');
    const result=db.prepare(`INSERT INTO gateway_keys(id,tenant_id,user_id,grant_id,digest,created_at)
      SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM gateway_keys WHERE tenant_id=? AND user_id=?)<20`)
      .run(id,p.tenantId,p.userId,grant.id,digest(token),Date.now(),p.tenantId,p.userId);
    if(!result.changes)return c.json(error('Revoke an existing key first'),409);
    return c.json({id,token},201);
  });
  app.delete(path+'/:id',c=>{
    const p=c.get('principal');
    db.prepare('DELETE FROM gateway_keys WHERE tenant_id=? AND user_id=? AND id=?').run(p.tenantId,p.userId,c.req.param('id'));
    return c.body(null,204);
  });

  const runs=new Hono<RouteEnv & {Bindings:{tenant:TenantContext}}>();
  runs.use('*',async(c,next)=>{
    const tenant=c.env.tenant;
    c.set('tenant',tenant);
    c.set('principal',tenant.principal);
    c.set('requestId',tenant.requestId);
    await next();
  });
  runs.use('*',governanceRateLimit(new RateLimiter(db)));
  runs.route('/',createChatRoutes(chat));
  runs.onError((_e,c)=>c.json(error('Chat unavailable'),502));
  const base='/api/gateway/v1';
  const auth=db.prepare<[string],KeyRow>('SELECT id,tenant_id,user_id,grant_id FROM gateway_keys WHERE digest=?');
  function authenticate(header:string|undefined){
    const token=/^Bearer (gw_[\w-]{43})$/i.exec(header??'')?.[1];
    const key=token&&auth.get(digest(token));
    if(!key)return null;
    const grant=grants.get(key.grant_id);
    const p=grant&&principal(key.user_id,key.tenant_id,key.id);
    return grant&&p?.permissions.has('chat:use')&&owns(grant,p)?{grant,p}:null;
  }
  const api=new Hono<{Variables:{access:NonNullable<ReturnType<typeof authenticate>>}}>();
  api.use('*',async(c,next)=>{
    c.header('Cache-Control','no-store');
    const access=authenticate(c.req.header('Authorization'));
    if(!access)return c.json(error('Invalid key'),401);
    const {grant,p}=access;
    const module=c.req.path===base+'/models'?'models':'chat';
    if(grant.blocked||(grant.modules&&!grant.modules.includes(module))){
      c.res=c.json(error('Access denied'),403);
    }else{
      c.set('access',access);
      await next();
    }
    if(grant.monitor!==false)console.info(JSON.stringify({event:'gateway.request',tenant:p.tenantId,
      key:p.sessionId,grant:grant.id,module,status:c.res.status}));
  });
  api.get('/models',c=>c.json({object:'list',data:c.get('access').grant.models.map(id=>({id,object:'model'}))}));
  api.post('/chat/completions',async c=>{
    const {grant,p}=c.get('access');
    const body=await c.req.json().catch(()=>null);
    if(!body||typeof body.model!=='string'||!Array.isArray(body.messages)||body.messages.length!==1
      ||body.messages[0]?.role!=='user'||typeof body.messages[0].content!=='string'
      ||(body.stream!==undefined&&body.stream!==false)||Object.keys(body).some(k=>!['model','messages','stream'].includes(k))){
      return c.json(error('Expected model and one user text message, non-streaming'),400);
    }
    if(!grant.models.includes(body.model))return c.json(error('Model unavailable'),403);
    const requestId=randomUUID();
    const pool=grant.assignment?.(body.model,p.sessionId);
    const tenant:TenantContext={pool,gatewayGate:grant.gate??'enforce',principal:p,db:forTenant({tenantId:p.tenantId}),requestId,now:new Date()};
    const response=await runs.request('/chat/runs',{method:'POST',signal:AbortSignal.any([c.req.raw.signal,AbortSignal.timeout(120000)]),
      headers:{'Content-Type':'application/json','Idempotency-Key':requestId},
      body:JSON.stringify({modelId:body.model,mode:'single',content:body.messages[0].content,clientRequestId:requestId})
    },{tenant});
    if(pool?.exhausted)return c.json(error('Gateway quota exhausted'),429);
    if(!response.ok){
      await response.body?.cancel();
      return c.json(error('Chat request refused'),response.status===429?429:response.status<500?422:502);
    }
    // Only a terminal completion releases text. Ignore raw deltas, traces and upstream errors.
    const frames=(await response.text()).split('\n\n');
    if(pool?.exhausted)return c.json(error('Gateway quota exhausted'),429);
    for(const frame of frames){
      if(frame.includes('\nevent: run.completed\n')){
        const data=JSON.parse(frame.split('\ndata: ')[1]!) as Extract<StreamEvent,{event:'run.completed'}>['data'];
        return c.json({id:'chatcmpl-'+data.runId,object:'chat.completion',created:Math.floor(Date.now()/1000),model:body.model,
          choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:data.message.content}}],
          usage:{prompt_tokens:data.usage.inputTokens,completion_tokens:data.usage.outputTokens,total_tokens:data.usage.totalTokens}});
      }
    }
    return frames.some(f=>f.includes('\nevent: gate.notice\n'))?c.json(error('Policy intervention required'),403):c.json(error('Chat failed'),502);
  });
  app.route(base,api);
}
