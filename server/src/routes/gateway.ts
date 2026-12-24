import { GatewayTools,toolHistory } from './gateway-tools.js';
import { mountAdmin,type GatewayAuth,type GatewayConfig,type Grant } from './gateway-admin.js';
import { createHash,randomBytes,randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { Hono } from 'hono';
import type { RequestPrincipal,TenantId,StreamEvent } from '../shared/api.js';
import type { ChatMessage } from '../lib/providers/types.js';
import { IdentityError } from '../lib/identity/types.js';
import { apiError,type TenantContext } from '../lib/http/index.js';
import type { AuditService } from '../lib/audit/index.js';
import {auditKeyRevocation,gatewayAuditContext,type GatewayKey} from '../lib/gateway-keys.js';
import { RateLimiter } from '../lib/governance/rateLimit.js';
import { governanceRateLimit,StreamLeaseLost } from '../lib/middleware/rate-limit.js';
import { createChatRoutes,type ChatPipelineServices } from './chat.js';
import { mountDefinitions } from './http.js';
import { routeDefinitions } from './catalog.js';
import type { RouteEnv,RouteServices } from './types.js';

interface Options extends GatewayAuth {
  db:Database.Database;
  audit:AuditService;
  chat:ChatPipelineServices;
  files?:RouteServices;
  forTenant:(scope:{tenantId:TenantId})=>TenantContext['db'];
  config:GatewayConfig;
}
type KeyRow={id:string;tenant_id:string;user_id:string;grant_id:string};
const digest=(token:string)=>createHash('sha256').update(token).digest('hex');
const error=(message:string)=>({error:{message,type:'gateway_error'}});

export function mountGateway(app:Hono<RouteEnv>,{db,audit,chat,files,forTenant,principal,sessionActive,config}:Options){
  const {current,canManage}=mountAdmin(app,db,config,audit,{principal,sessionActive});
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
    return c.json({keys,canManage:canManage(p),grants:[...current(p.tenantId).values()].filter(g=>!g.blocked&&owns(g,p)).map(({id,models})=>({id,models}))});
  });
  app.post(path,async c=>{
    const p=c.get('principal');
    const body=await c.req.json().catch(()=>null);
    return audit.transact(tx=>{
      const at=Date.now();
      if(!sessionActive(p.tenantId,p.userId,p.sessionId,at))return apiError(c,401,'UNAUTHENTICATED','Authentication required');
      const grant=current(p.tenantId).get(body?.grant);
      if(!grant||grant.blocked||!owns(grant,p)||!principal(p.userId,p.tenantId,p.sessionId)?.permissions.has('chat:use'))
        return c.json(error('Grant unavailable'),403);
      const id=randomUUID(),token='gw_'+randomBytes(32).toString('base64url');
      const result=db.prepare(`INSERT INTO gateway_keys(id,tenant_id,user_id,grant_id,digest,created_at)
        SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM gateway_keys WHERE tenant_id=? AND user_id=?)<20`)
        .run(id,p.tenantId,p.userId,grant.id,digest(token),at,p.tenantId,p.userId);
      if(!result.changes)return c.json(error('Revoke an existing key first'),409);
      tx.append({...gatewayAuditContext(p,c.get('requestId')??randomUUID(),at),action:'identity.gateway_key_created',
        subjectUserId:p.userId,target:{type:'gateway_key',id},metadata:{}});
      return c.json({id,token},201);
    });
  });
  app.delete(`${path}/:id`,c=>{
    const p=c.get('principal');
    return audit.transact(tx=>{
      const at=Date.now();
      if(!sessionActive(p.tenantId,p.userId,p.sessionId,at))return apiError(c,401,'UNAUTHENTICATED','Authentication required');
      if(!principal(p.userId,p.tenantId,p.sessionId)?.permissions.has('chat:use'))return c.json(error('Sign in required'),403);
      const key=db.prepare<[string,string,string],GatewayKey>('DELETE FROM gateway_keys WHERE tenant_id=? AND user_id=? AND id=? RETURNING id,user_id userId')
        .get(p.tenantId,p.userId,c.req.param('id'));
      if(key)auditKeyRevocation(tx,p,c.get('requestId')??randomUUID(),key,'self',at);
      return c.body(null,204);
    });
  });

  const runs=new Hono<RouteEnv & {Bindings:{tenant:TenantContext;reauthenticate:()=>RequestPrincipal|null}}>();
  runs.use('*',async(c,next)=>{
    const tenant=c.env.tenant;
    c.set('reauthenticate',c.env.reauthenticate);
    c.set('tenant',tenant);
    c.set('principal',tenant.principal);
    c.set('requestId',tenant.requestId);
    await next();
  });
  runs.use('*',governanceRateLimit(new RateLimiter(db)));
  runs.route('/',createChatRoutes(chat));
  if(files){
    const uploads=new Hono<RouteEnv>();
    mountDefinitions(uploads,files,routeDefinitions.filter(d=>d.operation==='files.upload'));
    runs.route('/',uploads);
  }
  runs.onError((e,c)=>{
    if(e instanceof IdentityError&&e.code==='UNAUTHENTICATED')return c.json(error('Invalid key'),401);
    if(e instanceof IdentityError&&e.code==='FORBIDDEN')return c.json(error('Access denied'),403);
    return c.json(error('Chat unavailable'),502);
  });
  const base='/api/gateway/v1';
  const auth=db.prepare<[string],KeyRow>('SELECT id,tenant_id,user_id,grant_id FROM gateway_keys WHERE digest=?');
  function authenticate(header:string|undefined){
    const token=/^Bearer (gw_[\w-]{43})$/i.exec(header??'')?.[1];
    const key=token&&auth.get(digest(token));
    if(!key)return null;
    const grant=current(key.tenant_id).get(key.grant_id);
    const p=grant&&principal(key.user_id,key.tenant_id,key.id);
    if(!grant||!p?.permissions.has('chat:use')||!owns(grant,p))return null;
    // A policy save recompiles every grant in the tenant, so the live grant is compared by what it
    // allows rather than by object identity. A missing key or grant, or a new holder, means the key
    // no longer authenticates; any other change to the grant's terms refuses the request.
    const reauthenticate=()=>{
      if(!db.prepare('SELECT 1 FROM gateway_keys WHERE tenant_id=? AND id=? AND user_id=? AND grant_id=?')
        .get(key.tenant_id,key.id,key.user_id,key.grant_id))return null;
      const live=current(key.tenant_id).get(key.grant_id);
      if(!live||live.tenantId!==key.tenant_id||live.userId!==key.user_id)return null;
      const actor=principal(key.user_id,key.tenant_id,key.id);
      if(!actor?.permissions.has('chat:use'))return null;
      if(live.terms!==grant.terms)throw new IdentityError('FORBIDDEN','Access denied');
      return actor;
    };
    return {grant,p,reauthenticate};
  }
  // Rechecks a key from a route handler, answering in the gateway envelope.
  function recheck(reauthenticate:()=>RequestPrincipal|null):RequestPrincipal|{status:401|403;message:string}{
    try{return reauthenticate()??{status:401,message:'Invalid key'}}
    catch(e){if(e instanceof IdentityError&&e.code==='FORBIDDEN')return {status:403,message:'Access denied'};throw e}
  }
  const isRefusal=(r:RequestPrincipal|{status:401|403;message:string}):r is {status:401|403;message:string}=>'status' in r;
  // Uploads run through the browser file route; its refusals are answered in the gateway envelope.
  async function gatewayFileResponse(response:Response):Promise<Response>{
    if(response.ok)return response;
    const status=response.status;
    if(status===401||status===403){
      await response.body?.cancel();
      return Response.json(error(status===401?'Invalid key':'Access denied'),{status,headers:{'Cache-Control':'no-store'}});
    }
    const body=await response.json().catch(()=>null) as {error?:{message?:unknown}}|null;
    const message=typeof body?.error?.message==='string'?body.error.message:'File upload refused';
    const headers=new Headers({'Cache-Control':'no-store'}),retry=response.headers.get('Retry-After');
    if(status===429&&retry)headers.set('Retry-After',retry);
    return Response.json(error(message),{status,headers});
  }
  const api=new Hono<{Variables:{access:NonNullable<ReturnType<typeof authenticate>>}}>();
  api.use('*',async(c,next)=>{
    c.header('Cache-Control','no-store');
    const access=authenticate(c.req.header('Authorization'));
    if(!access)return c.json(error('Invalid key'),401);
    const {grant,p}=access;
    const module=c.req.path===base+'/models'?'models':c.req.path===base+'/files'?'files':'chat';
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
  api.post('/files',async c=>{
    const {grant,reauthenticate}=c.get('access');
    if(!files||!grant.modules?.includes('files'))return c.json(error('File uploads unavailable'),403);
    const requestId=randomUUID();
    const type=c.req.header('Content-Type')??'';
    if(!/^multipart\/form-data;/i.test(type))return c.json(error('Expected multipart form data'),400);
    const body=await c.req.arrayBuffer(),checked=recheck(reauthenticate);
    if(isRefusal(checked))return c.json(error(checked.message),checked.status);
    const p=checked;
    const tenant:TenantContext={principal:p,db:forTenant({tenantId:p.tenantId}),requestId,now:new Date()};
    return gatewayFileResponse(await runs.request('/files',{method:'POST',signal:c.req.raw.signal,
      headers:{'Content-Type':type,'Idempotency-Key':requestId},body},{tenant,reauthenticate}));
  });
  api.post('/chat/completions',async c=>{
    const {grant,reauthenticate}=c.get('access');
    const body=await c.req.json().catch(()=>null);
    const checked=recheck(reauthenticate);
    if(isRefusal(checked))return c.json(error(checked.message),checked.status);
    const p=checked;
    if(!body||typeof body.model!=='string'||!Array.isArray(body.messages)||body.messages.length<1||body.messages.length>128
      ||(body.stream!==undefined&&typeof body.stream!=='boolean')||Object.keys(body).some(k=>!['model','messages','stream','fileIds','tools','tool_choice'].includes(k))){
      return c.json(error('Expected a model and up to 128 text messages ending with a user message'),400);
    }
    if(!grant.models.includes(body.model))return c.json(error('Model unavailable'),403);
    if(body.fileIds!==undefined){
      if(!grant.modules?.includes('files')||!p.permissions.has('file:read'))return c.json(error('Attachments unavailable'),403);
      if(!Array.isArray(body.fileIds)||body.fileIds.length>10||body.fileIds.some((id:unknown)=>typeof id!=='string'||!id))return c.json(error('Invalid file IDs'),400);
    }
    let tools:GatewayTools|undefined;
    if(body.tools!==undefined||body.tool_choice!==undefined||body.messages.some((m:{role?:string})=>m?.role==='tool')){
      if(!grant.modules?.includes('tools'))return c.json(error('Tools unavailable'),403);
      try{
        if(!['none','auto'].includes(body.tool_choice??'auto'))throw new Error();
        if(body.tools!==undefined&&body.tool_choice!=='none')tools=new GatewayTools(body.tools);
        body.messages=toolHistory(body.messages);
      }catch{return c.json(error('Invalid tool definition or result'),400)}
    }
    if(body.messages.at(-1)?.role!=='user')return c.json(error('Expected a user message or tool result'),400);
    const gatewayHistory:ChatMessage[]=[];
    if(tools)gatewayHistory.push({role:'system',content:[{type:'text',text:tools.schema}]});
    let characters=0;
    for(const [i,message] of body.messages.entries()){
      if(!message||typeof message.content!=='string'||!message.content.trim()
        ||!['system','developer','user','assistant'].includes(message.role)
        ||(i>0&&(message.role==='system'||message.role==='developer'))
        ||Object.keys(message).some(k=>k!=='role'&&k!=='content')
        ||(characters+=message.content.length)>100_000)return c.json(error('Invalid chat history'),400);
      if(i<body.messages.length-1)gatewayHistory.push({role:message.role,content:[{type:'text',text:message.content}]});
    }
    const requestId=randomUUID();
    // Losing file:read refuses attachments; it does not invalidate the key.
    const chatPrincipal=()=>{
      const actor=reauthenticate();
      if(actor&&body.fileIds!==undefined&&!actor.permissions.has('file:read'))throw new IdentityError('FORBIDDEN','Access denied');
      return actor;
    };
    // The last check before dispatch answers like the others: a key that no longer authenticates is
    // refused as such, and lost access as a refusal, rather than both reading as a policy block.
    const gatewayAuthorized=()=>{if(!chatPrincipal())throw new IdentityError('UNAUTHENTICATED','Invalid key');return true};
    // Recheck the grant under the pool claim lock. Unrelated settings revisions are harmless.
    const pool=grant.assignment?.(body.model,p.sessionId,gatewayAuthorized);
    const tenant:TenantContext={gatewayAuthorized,gatewayTools:tools,gatewayHistory,pool,gatewayGate:grant.gate??'enforce',principal:p,db:forTenant({tenantId:p.tenantId}),requestId,now:new Date()};
    const disconnect=new AbortController();
    const signal=AbortSignal.any([disconnect.signal,c.req.raw.signal,AbortSignal.timeout(120000)]);
    const response=await runs.request('/chat/runs',{method:'POST',signal,
      headers:{'Content-Type':'application/json','Idempotency-Key':requestId},
      body:JSON.stringify({modelId:body.model,mode:'single',fileIds:body.fileIds,content:body.messages.at(-1).content,clientRequestId:requestId})
    },{tenant,reauthenticate:chatPrincipal});
    if(!response.ok||!response.body){
      await response.body?.cancel();
      if(response.status===401)return c.json(error('Invalid key'),401);
      if(response.status===403)return c.json(error('Access denied'),403);
      const retry=response.headers.get('Retry-After');
      if(response.status===429&&retry)c.header('Retry-After',retry);
      return c.json(error('Chat request refused'),response.status===429?429:response.status<500?422:502);
    }
    let leaseLost=false;
    const reader=response.body.getReader();
    const cancelReader=()=>{void reader.cancel().catch(()=>{})};
    if(signal.aborted)cancelReader();
    else signal.addEventListener('abort',cancelReader,{once:true});
    function release(){signal.removeEventListener('abort',cancelReader);reader.releaseLock()}
    const decoder=new TextDecoder();
    const meta={id:'chatcmpl-'+requestId,created:Math.floor(Date.now()/1000),model:body.model};
    type Completed=Extract<StreamEvent,{event:'run.completed'}>['data'];
    let completion:Completed|undefined,denied=false,budget=false,lost:401|403|undefined;
    async function consume(emit?:(data:unknown)=>void,untilOutput=false){
      // The internal chat route emits one complete SSE frame per enqueue.
      for(;;){
        const item=await reader.read().catch(reason=>{
          if(reason instanceof StreamLeaseLost)leaseLost=true;
          throw reason;
        });
        if(item.done)break;
        const frame=decoder.decode(item.value);
        const event=frame.match(/\nevent: ([^\n]+)\n/)?.[1];
        if(!event)continue;
        const data=JSON.parse(frame.split('\ndata: ')[1]!);
        if(event==='run.status'&&(data.status==='awaiting_confirmation'||data.status==='awaiting_approval'))denied=true;
        if(event==='run.failed'&&data.error.code==='BUDGET_HARD_LIMIT')budget=true;
        if(event==='run.failed'&&data.error.code==='GATE_BLOCKED')denied=true;
        if(event==='run.failed'&&data.error.code==='UNAUTHENTICATED')lost=401;
        if(event==='run.failed'&&data.error.code==='FORBIDDEN')lost=403;
        if(event==='run.completed')completion=data as Completed;
        if(event==='assistant.delta')emit?.({content:data.text});
        if(untilOutput&&(event==='assistant.delta'||completion))break;
      }
      return completion;
    }
    function finish({finishReason}:Completed){
      if(finishReason==='unknown'||finishReason==='error')return null;
      if(tools?.calls.size)return 'tool_calls';
      return finishReason==='length'||finishReason==='content_filter'?finishReason:'stop';
    }
    function usage({usage:u}:Completed){
      return {prompt_tokens:u.inputTokens,completion_tokens:u.outputTokens,total_tokens:u.totalTokens};
    }
    // A run can fail for another reason after access was withdrawn, for example because no model is
    // left for the holder. The key is checked again so that failure answers as the refusal it is.
    function withdrawn(){
      if(lost)return;
      try{if(!chatPrincipal())lost=401}
      catch(e){if(e instanceof IdentityError&&e.code==='FORBIDDEN')lost=403}
    }
    function failure(){
      if(leaseLost)return error('Stream lease expired');
      withdrawn();
      if(lost)return error(lost===401?'Invalid key':'Access denied');
      if(budget)return error('Budget limit exceeded');
      return pool?.exhausted?error('Gateway quota exhausted'):denied?error('Policy intervention required'):error('Chat failed');
    }
    function refused(){
      if(leaseLost)return c.json(failure(),429,{'Retry-After':'1'});
      const answer=failure(),status=lost??(budget||pool?.exhausted?429:denied?403:502);
      const retry=response.headers.get('Retry-After');
      if(status===429&&retry)c.header('Retry-After',retry);
      return c.json(answer,status);
    }
    if(body.stream){
      let first:unknown;
      // Commit the event stream only once there is output or a usable completion, so a request that
      // fails before producing anything is answered with an HTTP status instead of an in-stream error.
      try{
        const result=await consume(delta=>{first=delta},true);
        if(!first&&(!result||!finish(result))){release();return refused()}
      }catch{disconnect.abort();release();return refused()}
      const encoder=new TextEncoder();
      let cancelled=false;
      return new Response(new ReadableStream<Uint8Array>({
        async start(controller){
          const send=(value:unknown)=>{
            if(!cancelled)controller.enqueue(encoder.encode('data: '+(value==='[DONE]'?value:JSON.stringify(value))+'\n\n'));
          };
          const chunk=(delta:unknown,done?:Completed)=>send({...meta,object:'chat.completion.chunk',
            choices:[{index:0,delta,finish_reason:done?finish(done):null}],...(done?{usage:usage(done)}:{})});
          try{
            chunk({role:'assistant'});
            if(first)chunk(first);
            const result=await consume(delta=>chunk(delta));
            if(result&&finish(result)){
              if(tools?.calls.size)chunk({tool_calls:[...tools.calls.values()].map((call,index)=>({...call,index}))});
              chunk({},result);
            }
            else send(failure());
          }catch{disconnect.abort();send(error('Chat failed'))}
          finally{
            if(!cancelled){send('[DONE]');controller.close()}
            release();
          }
        },
        cancel(){cancelled=true;disconnect.abort()}
      }),{headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'}});
    }
    try{
      const result=await consume();
      if(!result||!finish(result))return refused();
      return c.json({...meta,object:'chat.completion',choices:[{index:0,finish_reason:finish(result),
        message:{role:'assistant',content:result.message.content,...(tools?.calls.size?{tool_calls:[...tools.calls.values()]}:{})}}],usage:usage(result)});
    }catch{disconnect.abort();return refused()}
    finally{release()}
  });
  app.route(base,api);
}
