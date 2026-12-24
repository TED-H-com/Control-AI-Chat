import { setTenantProviderCredential } from '../lib/providers/tenant-registry.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Hono } from 'hono';
import { db,forTenant } from '../lib/db.js';
import { provisionTenant } from '../lib/identity/tenant-provision.js';
import { totp } from '../lib/identity/mfa.js';
import { verifyAuditChain } from '../lib/audit/index.js';
import { provisionTestTenant } from '../test/tenant-fixture.js';
import type { RouteEnv } from './types.js';
import type { ChatPipelineServices } from './chat.js';
import type { RequestPrincipal,TenantId } from '../shared/api.js';
import { mountGateway } from './gateway.js';
import { config } from '../config.js';
import { createSession,revokeSession } from '../lib/identity/sessions.js';
import { apiV1Authentication } from '../lib/middleware/api-boundary.js';
import { audit,principal,resolvePrincipal,services,sessionActive } from '../integration-services.js';

function browserSession(tenantId:TenantId,userId:string,role:'owner'|'member'='owner'){
  return createSession(db,{tenantId,userId,role,sessionId:randomUUID(),authMethods:['password'],authMethod:'password',
    mfa:true,sessionVersion:1,jwtSecret:config.jwtSecret});
}
function browserPrincipal(tenantId:TenantId,userId:string,role:'owner'|'member'='owner'){
  return principal(userId,tenantId,browserSession(tenantId,userId,role).id)!;
}

test('the gateway session check binds the tenant, user, session and exact expiry',()=>{
  const tenant=provisionTestTenant(db,{name:'Gateway',email:randomUUID(),now:Date.now(),configured:false});
  const tenantId=tenant.tenantId as TenantId,userId=tenant.ownerUserId,{id}=browserSession(tenantId,userId);
  const expiry=db.prepare('SELECT expires_at FROM sessions WHERE id=?').pluck().get(id) as number;
  assert.ok(sessionActive(tenantId,userId,id,expiry-1));
  assert.equal(sessionActive(tenantId,userId,id,expiry),false);
  assert.equal(sessionActive(randomUUID() as TenantId,userId,id,expiry-1),false);
  assert.equal(sessionActive(tenantId,randomUUID(),id,expiry-1),false);
  assert.equal(sessionActive(tenantId,userId,randomUUID(),expiry-1),false);
});

for(const route of ['keys','admin'])for(const change of ['session revocation','session expiry','role removal']){
  test(`gateway ${route} write fails after ${change} during the body read`,async()=>{
    const tenant=provisionTestTenant(db,{name:'Gateway',email:randomUUID(),now:Date.now(),configured:false});
    const tenantId=tenant.tenantId as TenantId,userId=tenant.ownerUserId,session=browserSession(tenantId,userId);
    const app=new Hono<RouteEnv>();
    let authenticated=false,changed=false,checkedInTransaction=false;
    app.use('/api/v1/*',apiV1Authentication({resolvePrincipal,tenantDatabase:tenantId=>forTenant({tenantId})}));
    app.use('/api/v1/*',async(c,next)=>{authenticated=c.get('principal')?.sessionId===session.id;await next()});
    mountGateway(app,{db,audit,principal,chat:services.chat,forTenant,sessionActive(...args){
      checkedInTransaction=db.inTransaction;
      return sessionActive(...args);
    },config:{adminTenants:[tenantId],grants:[{id:'sdk',tenantId,userId,models:['m']}]}});
    const input=route==='keys'?{grant:'sdk'}:{revision:0,grants:[],upstreams:[]};
    // No prefetch. The route must start reading the body before the separate write commits.
    const body=new ReadableStream<Uint8Array>({pull(controller){
      assert.ok(authenticated);
      assert.equal(db.inTransaction,false);
      if(change==='session revocation')changed=revokeSession(db,tenantId,session.id,'user_revoked');
      else if(change==='session expiry')changed=db.prepare('UPDATE sessions SET expires_at=? WHERE id=?').run(Date.now(),session.id).changes===1;
      else changed=db.prepare('DELETE FROM user_roles WHERE tenant_id=? AND user_id=?').run(tenantId,userId).changes>0;
      controller.enqueue(new TextEncoder().encode(JSON.stringify(input)));
      controller.close();
    }},{highWaterMark:0});
    const init={method:route==='keys'?'POST':'PUT',headers:{Cookie:'__Host-session='+session.accessToken},body,duplex:'half' as const};
    const response=await app.request('/api/v1/gateway/'+route,init);
    assert.ok(changed);
    assert.ok(checkedInTransaction);
    assert.equal(response.status,change==='role removal'?403:401);
    if(response.status===401){
      assert.equal((await response.json() as {error:{code:string}}).error.code,'UNAUTHENTICATED');
      // A later request without a live session is refused by the route guard with 403, as in 1.0.1.
      const stale=await app.request('/api/v1/gateway/'+route,{headers:init.headers});
      assert.equal(stale.status,403);
    }
    assert.equal(db.prepare('SELECT 1 FROM gateway_keys WHERE tenant_id=?').get(tenantId),undefined);
    assert.equal(db.prepare('SELECT 1 FROM gateway_settings WHERE tenant_id=?').get(tenantId),undefined);
    assert.deepEqual(db.prepare(`SELECT action FROM audit_events WHERE tenant_id=?
      AND action IN ('identity.gateway_key_created','admin.gateway_settings_changed')`).all(tenantId),[]);
  });
}

test('program keys are shown once, checked against live permissions and revocable',async t=>{
  const tenantId=randomUUID() as TenantId,userId=randomUUID();
  provisionTenant(db,{tenantId,ownerUserId:userId,slug:'gateway-'+userId.slice(0,8),tenantName:'Gateway',
    ownerEmail:'owner@'+userId+'.example',ownerDisplayName:'Owner',passwordHash:'unused',now:Date.now()});
  const owner=browserPrincipal(tenantId,userId);
  let calls=0;
  const app=new Hono<RouteEnv>();
  app.use('/api/v1/*',async(c,next)=>{c.set('principal',owner);await next()});
  const chat={
    async createRun(_tenant:unknown,input:{fileIds?:string[]}){if(input.fileIds)assert.deepEqual(input.fileIds,['file-one']);return {run:{id:randomUUID()},assistant:{modelId:'m',provider:'openai'},outboundText:'hello'}},
    async gate(){return {action:'allow',decisionId:'d',effectiveText:'hello'}},
    async reserveBudget(){return {id:'r'}},async dispatchStarted(){},
    async *streamProvider(){calls++;yield {type:'text',text:'hello'};yield {type:'usage',inputTokens:2,outputTokens:1,costUsd:0}},
    async persistEvent(){},async complete(){return {content:'hello'}},async fail(){},async audit(){}
  } as unknown as ChatPipelineServices;
  mountGateway(app,{db,audit,chat,forTenant,principal,sessionActive,
    files:{async execute(op,request){
      assert.equal(op,'files.upload');
      assert.equal(request.tenant?.principal.userId,userId);
      assert.equal((request.body as {file:File}).file.name,'note.txt');
      return {status:202,body:{id:'file-one'}};
    }},config:{grants:[{id:'sdk',tenantId,userId,models:['m'],modules:['chat','files']}]}});
  const path='/api/v1/gateway/keys';
  const issued=await app.request(path,{method:'POST',body:JSON.stringify({grant:'sdk'})});
  assert.equal(issued.status,201);
  const {token,id}=await issued.json() as {token:string;id:string};
  const keyEvents=()=>db.prepare(`SELECT action,actor_id,subject_user_id,target_type,target_id,metadata_json FROM audit_events
    WHERE tenant_id=? AND target_id=? ORDER BY sequence`).all(tenantId,id);
  const target={actor_id:userId,subject_user_id:userId,target_type:'gateway_key',target_id:id};
  await t.test('key creation records the key ID without credential material',()=>{
    assert.deepEqual(keyEvents(),[{...target,action:'identity.gateway_key_created',metadata_json:'{}'}]);
  });
  assert.match(token,/^gw_/);
  assert.ok(!(await (await app.request(path)).text()).includes(token));
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM gateway_keys WHERE id=?').get(id)).includes(token));
  const send=(key:string,model='m',stream=false)=>app.request('/api/gateway/v1/chat/completions',{method:'POST',
    headers:{Authorization:'Bearer '+key},body:JSON.stringify({model,stream,messages:[{role:'user',content:'hello'}]})});
  assert.equal((await send('wrong')).status,401);
  assert.equal((await send(token,'unlisted')).status,403);
  const result=await send(token);
  assert.equal(result.status,200);
  const data=new FormData();
  data.set('file',new File(['hello'],'note.txt'));
  data.set('projectId',randomUUID());
  const uploaded=await app.request('/api/gateway/v1/files',{method:'POST',headers:{Authorization:'Bearer '+token},body:data});
  assert.equal(uploaded.status,202);
  const sse=await app.request('/api/gateway/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+token},
    body:JSON.stringify({model:'m',messages:[{role:'user',content:'hello'}],fileIds:['file-one'],stream:true})});
  assert.match(sse.headers.get('Content-Type')??'',/^text\/event-stream/);
  const chunks=(await sse.text()).trim().split('\n\n');
  assert.equal(chunks.pop(),'data: [DONE]');
  assert.match(chunks[0]!,/"role":"assistant"/);
  assert.match(chunks.at(-1)!,/"finish_reason":"stop"/);
  assert.ok(chunks.some(line=>line.includes('"content":"hello"')));
  assert.ok(chunks.at(-1)?.includes('"total_tokens":3'));
  assert.ok(chunks.every(line=>!line.includes('run.created')&&!line.includes(token)));
  assert.deepEqual((await result.json() as any).choices[0].message,{role:'assistant',content:'hello'});
  for(const stream of [false,true])await t.test(`masking does not turn a provider outage into a denial with stream=${stream}`,async sub=>{
    sub.mock.method(chat,'gate',async(_tenant:unknown,input:{direction:string;text:string})=>({
      action:input.direction==='outbound'?'mask':'allow',decisionId:'d',effectiveText:input.text
    }));
    sub.mock.method(chat,'streamProvider',async function*(){
      yield{type:'text',text:'a'.repeat(3000)};
      throw new Error('provider unavailable');
    });
    const response=await send(token,'m',stream);
    assert.equal(response.status,stream?200:502);
    const body=await response.text();
    if(stream)assert.match(body,/"content":"aaa/);
    assert.match(body,/"message":"Chat failed"/);
  });
  for(const action of ['block','warn','require_approval'])await t.test(`gateway denies policy stop ${action}`,async sub=>{
    sub.mock.method(chat,'gate',async()=>({action,decisionId:'d'}));
    assert.equal((await send(token)).status,403);
  });
  for(const blocked of [true,false])await t.test(`streaming returns HTTP ${blocked?403:502} before output`,async sub=>{
    if(blocked)sub.mock.method(chat,'gate',async()=>({action:'block',decisionId:'d'}));
    else sub.mock.method(chat,'streamProvider',async function*(){throw new Error('provider unavailable')});
    const response=await send(token,'m',true);
    assert.equal(response.status,blocked?403:502);
    assert.deepEqual(await response.json(),{error:{type:'gateway_error',message:blocked?'Policy intervention required':'Chat failed'}});
  });
  db.prepare("UPDATE users SET status='suspended' WHERE tenant_id=? AND id=?").run(tenantId,userId);
  assert.equal((await send(token)).status,401);
  await t.test('a stale principal cannot issue a key while suspended',async()=>{
    assert.equal((await app.request(path,{method:'POST',body:JSON.stringify({grant:'sdk'})})).status,403);
  });
  db.prepare("UPDATE users SET status='active' WHERE tenant_id=? AND id=?").run(tenantId,userId);
  assert.equal((await app.request(path+'/'+id,{method:'DELETE'})).status,204);
  assert.equal((await send(token)).status,401);
  assert.equal(calls,2);
  await t.test('repeated self revocation records one event',async()=>{
    assert.equal((await app.request(path+'/'+id,{method:'DELETE'})).status,204);
    assert.deepEqual(keyEvents().slice(1),[{...target,action:'identity.gateway_key_revoked',metadata_json:'{"reason":"self"}'}]);
  });
});

test('issued keys stay invalid after account reactivation and MFA enrollment',async()=>{
  const now=Date.now(),userId=randomUUID();
  const tenant=provisionTestTenant(db,{name:'Lifecycle',email:randomUUID(),now,configured:false});
  const tenantId=tenant.tenantId as TenantId,owner=principal(tenant.ownerUserId,tenantId,randomUUID())!;
  db.prepare("INSERT INTO users(id,tenant_id,email,display_name,password_hash,status,created_at,updated_at) VALUES(?,?,?,?,'unused','active',?,?)")
    .run(userId,tenantId,randomUUID(),userId,now,now);
  db.prepare("INSERT INTO user_roles(tenant_id,user_id,role_id,created_at) SELECT tenant_id,?,id,? FROM roles WHERE tenant_id=? AND key='member'")
    .run(userId,now,tenantId);
  let member=browserPrincipal(tenantId,userId,'member');
  const app=new Hono<RouteEnv>();
  app.use('/api/v1/*',async(c,next)=>{c.set('principal',member);await next()});
  mountGateway(app,{db,audit,principal,sessionActive,chat:services.chat,forTenant,config:{grants:[{id:'sdk',userId,tenantId,models:['m'],monitor:false}]}});
  const issue=async()=>{
    const response=await app.request('/api/v1/gateway/keys',{method:'POST',body:JSON.stringify({grant:'sdk'})});
    assert.equal(response.status,201);
    const {id,token}=await response.json() as {id:string;token:string};
    const status=async()=>(await app.request('/api/gateway/v1/models',{headers:{Authorization:'Bearer '+token}})).status;
    assert.equal(await status(),200);
    return {id,status};
  };
  const request=(actor:RequestPrincipal,body:unknown)=>{
    const requestId=randomUUID();
    return {requestId,tenant:{principal:actor,db:forTenant({tenantId}),requestId,now:new Date()},
      headers:new Headers(),params:{id:userId},query:{},rawBody:null,body};
  };
  const first=await issue();
  for(const status of ['suspended','active']){
    const version=db.prepare('SELECT updated_at FROM users WHERE id=?').pluck().get(userId);
    const change=request(owner,{status});
    change.headers.set('If-Match','"'+version+'"');
    change.headers.set('Idempotency-Key',randomUUID());
    assert.equal((await services.execute('admin.users.update',change)).status??200,200);
    assert.equal(await first.status(),401);
  }
  member=browserPrincipal(tenantId,userId,'member');
  const next=await issue();
  const setup=await services.execute('identity.mfaSetup',request(member,{}));
  assert.equal(await next.status(),200);
  await services.execute('identity.mfaVerify',request(member,{code:totp((setup.body as {secret:string}).secret)}));
  assert.equal(await next.status(),401);
  assert.deepEqual(db.prepare(`SELECT actor_id,subject_user_id,target_id FROM audit_events WHERE tenant_id=?
    AND action='identity.gateway_key_revoked' ORDER BY sequence`).all(tenantId),[
    {actor_id:owner.userId,subject_user_id:userId,target_id:first.id},
    {actor_id:userId,subject_user_id:userId,target_id:next.id}
  ]);
  assert.equal(verifyAuditChain(db,tenantId).valid,true);
});

test('real governed run uses the granted provider pool and atomically exhausts priority slots',async t=>{
  const tenantId=randomUUID() as TenantId,userId=randomUUID();
  provisionTenant(db,{tenantId,ownerUserId:userId,slug:'pool-'+userId.slice(0,8),tenantName:'Gateway',
    ownerEmail:'owner@'+userId+'.example',ownerDisplayName:'Owner',passwordHash:'unused',now:Date.now()});
  setTenantProviderCredential(db,{tenantId,provider:"openai",secret:"unused-fixture-key",key:new Uint8Array(32)});
  const model=db.prepare("SELECT id FROM model_catalog WHERE tenant_id=? AND provider_key='openai' AND enabled=1 LIMIT 1").pluck().get(tenantId) as string;
  assert.ok(model);
  const app=new Hono<RouteEnv>();
  const owner=browserPrincipal(tenantId,userId);
  app.use('/api/v1/*',async(c,next)=>{c.set('principal',owner);await next()});
  process.env.AI_GATEWAY_KEY_TOOL='test-tool-credential';
  const seen:string[]=[],payloads:string[]=[];
  t.mock.method(globalThis,'fetch',async(_input:unknown,init:RequestInit)=>{
    payloads.push(String(init.body));
    seen.push(new Headers(init.headers).get('authorization')!);
    if(JSON.parse(String(init.body)).tools?.length&&!String(init.body).includes('Sunny')){
      return new Response([
        {type:'response.output_item.added',output_index:0,item:{type:'function_call',name:'weather',call_id:'call_abc'}},
        {type:'response.function_call_arguments.delta',output_index:0,delta:'{"city":"Taipei"}'},
        {type:'response.completed',response:{usage:{input_tokens:9,output_tokens:8}}}
      ].map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
    }
    return new Response('data: {"type":"response.output_text.delta","output_index":0,"delta":"hi"}\n\ndata: {"type":"response.completed","response":{"id":"fixture","usage":{"input_tokens":8,"output_tokens":6}}}\n\n',
      {headers:{'Content-Type':'text/event-stream'}});
  });
  const upstreams=['SECOND','FIRST','OTHER'].map((id,i)=>({id,provider:'openai' as const,tenantId,quota:1,priority:[2,1,0][i]!}));
  for(const {id} of upstreams)process.env['AI_GATEWAY_KEY_'+id]='test-fixture-'+id;
  mountGateway(app,{db,audit,principal,sessionActive,chat:services.chat,forTenant,config:{upstreams,
    grants:[{id:'pool',tenantId,userId,models:[model],upstreams:['SECOND','FIRST'],strategy:'priority'}]}});
  const issued=await app.request('/api/v1/gateway/keys',{method:'POST',body:'{"grant":"pool"}'});
  const {token}=await issued.json() as {token:string};
  const send=(stream=false)=>app.request('/api/gateway/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+token},
    body:JSON.stringify({model,stream,messages:[{role:'system',content:'Be concise'},{role:'user',content:'Earlier turn'},{role:'assistant',content:'Earlier answer'},{role:'user',content:'Hello world'}]})});
  const first=await send();
  assert.equal(first.status,200,await first.text());
  assert.match(payloads[0]!,/Earlier turn/);
  assert.match(payloads[0]!,/Earlier answer/);
  assert.match(payloads[0]!,/Be concise/);
  const rest=await Promise.all([send(),send()]);
  assert.deepEqual(rest.map(r=>r.status).sort(),[200,429]);
  await t.test('streaming returns HTTP 429 JSON on pool exhaustion',async()=>{
    const response=await send(true);
    assert.equal(response.status,429);
    assert.deepEqual(await response.json(),{error:{type:'gateway_error',message:'Gateway quota exhausted'}});
  });
  assert.deepEqual(seen,['Bearer test-fixture-FIRST','Bearer test-fixture-SECOND']);
  assert.ok(!(await (await app.request('/api/v1/gateway/keys')).text()).includes('FIRST'));
  const logs:string[]=[];
  t.mock.method(console,'info',(record:unknown)=>{logs.push(String(record))});
  const policyId=randomUUID(),detectorId=randomUUID(),now=Date.now();
  db.prepare("INSERT INTO policies(id,tenant_id,name,created_at,updated_at) VALUES(?,?,'Gateway policy',?,?)").run(policyId,tenantId,now,now);
  db.prepare("INSERT INTO detector_definitions(id,tenant_id,key,kind,config_json,config_sha256,created_at,updated_at) VALUES(?,?,?,'keyword','{}',?,?,?)")
    .run(detectorId,tenantId,'gateway-'+detectorId,'b'.repeat(64),now,now);
  db.prepare(`INSERT INTO policy_rules(id,tenant_id,policy_id,detector_id,scope_type,scope_id,direction,action,severity,config_json,enabled,priority,created_at,updated_at)
    VALUES(?,?,?,?,'tenant',NULL,'outbound','block','high',?,1,900,?,?)`)
    .run(randomUUID(),tenantId,policyId,detectorId,JSON.stringify({terms:['restricted']}),now,now);
  const controlled=new Hono<RouteEnv>();
  controlled.use('/api/v1/*',async(c,next)=>{c.set('principal',owner);await next()});
  const common={tenantId,userId,models:[model],upstreams:['OTHER'],strategy:'random' as const};
  mountGateway(controlled,{db,audit,principal,sessionActive,chat:services.chat,forTenant,config:{upstreams,grants:[
    {...common,id:'deny',blocked:true},{...common,id:'list',modules:['models']},
    {...common,id:'strict',modules:['chat'],monitor:true},{...common,id:'observe',gate:'monitor',monitor:false}
  ]}});
  async function request(grant:string){
    const key=await controlled.request('/api/v1/gateway/keys',{method:'POST',body:JSON.stringify({grant})});
    if(key.status!==201)return key.status;
    const {token}=await key.json() as {token:string};
    return (await controlled.request('/api/gateway/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+token},
      body:JSON.stringify({model,messages:[{role:'user',content:'restricted'}]})})).status;
  }
  assert.equal(await request('deny'),403);
  assert.equal(await request('list'),403);
  assert.equal(await request('strict'),403);
  assert.equal(seen.length,2);
  assert.equal(await request('observe'),200);
  assert.equal(seen.length,3);
  const events=logs.filter(line=>line.includes('gateway.request'));
  assert.ok(events.some(line=>line.includes('strict')));
  assert.ok(!events.some(line=>/observe|restricted|gw_|test-fixture/.test(line)));
  const toolApp=new Hono<RouteEnv>();
  toolApp.use('/api/v1/*',async(c,next)=>{c.set('principal',owner);await next()});
  mountGateway(toolApp,{db,audit,principal,sessionActive,chat:services.chat,forTenant,config:{
    upstreams:[{id:'TOOL',provider:'openai',tenantId,quota:10,priority:1}],
    grants:[{id:'fn',tenantId,userId,models:[model],upstreams:['TOOL'],modules:['chat','tools']}]}});
  const issueFn=await toolApp.request('/api/v1/gateway/keys',{method:'POST',body:'{"grant":"fn"}'});
  const fnToken=(await issueFn.json() as {token:string}).token;
  const ask=(messages:unknown[],stream=false)=>toolApp.request('/api/gateway/v1/chat/completions',{method:'POST',
    headers:{Authorization:'Bearer '+fnToken},body:JSON.stringify({model,messages,stream,
      tools:[{type:'function',function:{name:'weather',parameters:{type:'object'}}}]})});
  const question={role:'user',content:'Weather?'};
  const fnResponse=await ask([question]);
  assert.equal(fnResponse.status,200);
  const message=(await fnResponse.json() as any).choices[0].message;
  assert.equal(message.tool_calls[0].function.name,'weather');
  assert.equal(message.tool_calls[0].function.arguments,'{"city":"Taipei"}');
  const reply=await ask([question,message,{role:'tool',tool_call_id:'call_abc',content:'Sunny'}]);
  assert.equal(reply.status,200);
  assert.match(payloads.at(-1)!,/Sunny/);
  const streamed=await ask([question],true);
  assert.match(await streamed.text(),/"finish_reason":"tool_calls"/);
  for(const reason of ['length','content_filter','unknown'])for(const stream of [false,true]){
    await t.test(`gateway reports ${reason} with stream=${stream}`,async sub=>{
      const frames:unknown[]=[{type:'response.output_text.delta',delta:'partial'}];
      if(reason!=='unknown')frames.push({type:'response.incomplete',response:{incomplete_details:{reason:reason==='length'?'max_output_tokens':reason}}});
      sub.mock.method(globalThis,'fetch',async()=>new Response(frames.map(frame=>'data: '+JSON.stringify(frame)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}}));
      const response=await toolApp.request('/api/gateway/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+fnToken},
        body:JSON.stringify({model,messages:[question],stream})});
      assert.equal(response.status,reason==='unknown'&&!stream?502:200);
      const body=await response.text();
      if(reason==='unknown'){
        assert.match(body,/"message":"Chat failed"/);
        assert.doesNotMatch(body,/"finish_reason":"stop"/);
      }else assert.match(body,new RegExp('"finish_reason":"'+reason+'"'));
      if(stream)assert.ok(body.trim().endsWith('data: [DONE]'));
    });
  }
  await t.test('an interrupted tool call bills accumulated arguments without provider usage',async sub=>{
    const frames=[
      {type:'response.output_item.added',output_index:0,item:{type:'function_call',name:'weather',call_id:'call_partial'}},
      {type:'response.function_call_arguments.delta',output_index:0,delta:'x'.repeat(3000)},
      {type:'response.failed'}
    ];
    sub.mock.method(globalThis,'fetch',async()=>new Response(frames.map(frame=>'data: '+JSON.stringify(frame)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}}));
    const tokens=()=>db.prepare("SELECT tokens FROM gateway_windows WHERE tenant_id=? AND upstream_id='TOOL' AND window='lifetime'").pluck().get(tenantId) as number;
    const before=tokens();
    assert.equal((await ask([question])).status,502);
    assert.ok(tokens()-before>=1000,`only ${tokens()-before} tokens settled`);
  });
  delete process.env.AI_GATEWAY_KEY_TOOL;
  for(const {id} of upstreams)delete process.env['AI_GATEWAY_KEY_'+id];
});

test('delegated tenant owners rotate assignments with revision checks and cannot transfer live tokens',async t=>{
  const tenantId=randomUUID() as TenantId,userId=randomUUID();
  provisionTenant(db,{tenantId,ownerUserId:userId,slug:'admin-'+userId.slice(0,8),tenantName:'Gateway',
    ownerEmail:'owner@'+userId+'.example',ownerDisplayName:'Owner',passwordHash:'unused',now:Date.now()});
  const owner=browserPrincipal(tenantId,userId);
  let actor=owner;
  process.env.AI_GATEWAY_KEY_ADMIN='fake-credential-admin';
  const upstream={id:'ADMIN',tenantId,provider:'openai' as const,priority:1,quota:5};
  function mount(adminTenants:string[]){
    const app=new Hono<RouteEnv>();
    app.use('/api/v1/*',async(c,next)=>{c.set('principal',actor);await next()});
    mountGateway(app,{db,audit,chat:services.chat,principal,sessionActive,forTenant,config:{adminTenants,grants:[],upstreams:[upstream]}});
    return app;
  }
  const path='/api/v1/gateway/admin';
  const app=mount([tenantId]);
  assert.equal((await mount([]).request(path)).status,403);
  actor={...owner,roles:['member']};
  assert.equal((await app.request(path)).status,403);
  actor=owner;
  const snapshot=await (await app.request(path)).json() as any;
  assert.equal(snapshot.users[0].id,userId);
  assert.ok(!JSON.stringify(snapshot).includes('fake-credential'));
  const model=snapshot.models.find((m:any)=>m.provider==='openai').id;
  const grant={id:'example',tenantId,userId,models:[model],upstreams:['ADMIN'],modules:['chat','models']};
  const save=(grants:unknown[],revision=0,upstreams:unknown[]=[upstream])=>app.request(path,{method:'PUT',
    body:JSON.stringify({grants,revision,upstreams})});
  assert.equal((await save([{...grant,userId:randomUUID()}])).status,400);
  assert.equal((await save([{...grant,upstreams:undefined}])).status,400);
  assert.equal((await save([grant],0,[{...upstream,id:'OTHER'}])).status,400);
  assert.equal((await save([grant])).status,200);
  assert.equal((await save([])).status,409);
  const keys='/api/v1/gateway/keys';
  const issued=await mount([tenantId]).request(keys,{method:'POST',body:'{"grant":"example"}'});
  assert.equal(issued.status,201);
  const {token,id}=await issued.json() as {token:string;id:string};
  const models=()=>app.request('/api/gateway/v1/models',{headers:{Authorization:'Bearer '+token}});
  assert.equal((await models()).status,200);
  assert.equal((await save([{...grant,blocked:true}],1)).status,200);
  assert.equal((await models()).status,403);
  assert.equal((await save([],2)).status,200);
  assert.equal((await save([grant],3)).status,200);
  assert.equal((await models()).status,401);
  await t.test('only successful policy changes are audited',()=>{
    const settings=db.prepare(`SELECT actor_id,target_id,metadata_json FROM audit_events
      WHERE tenant_id=? AND action='admin.gateway_settings_changed' ORDER BY sequence`).all(tenantId);
    assert.deepEqual(settings,[1,2,3,4].map(revision=>({actor_id:userId,target_id:tenantId,metadata_json:JSON.stringify({revision})})));
  });
  await t.test('grant removal records each revocation',()=>{
    assert.deepEqual(db.prepare(`SELECT actor_id,subject_user_id,target_id,metadata_json FROM audit_events
      WHERE tenant_id=? AND action='identity.gateway_key_revoked'`).all(tenantId),[
      {actor_id:userId,subject_user_id:userId,target_id:id,metadata_json:'{"reason":"grant_removed"}'}
    ]);
  });
  await t.test('delegated revocation records the owner and the affected user once',async()=>{
    const member=randomUUID(),key=randomUUID();
    db.prepare("INSERT INTO users(id,tenant_id,email,display_name,password_hash,status,created_at,updated_at) VALUES(?,?,?,?,'unused','active',?,?)")
      .run(member,tenantId,randomUUID(),member,Date.now(),Date.now());
    db.prepare('INSERT INTO gateway_keys VALUES(?,?,?,?,?,?)').run(key,tenantId,member,'other',randomUUID(),Date.now());
    assert.equal((await app.request(keys+'/'+key,{method:'DELETE'})).status,204);
    assert.ok(db.prepare('SELECT 1 FROM gateway_keys WHERE id=?').get(key));
    for(let i=0;i<2;i++)assert.equal((await app.request(path+'/keys/'+key,{method:'DELETE'})).status,204);
    assert.deepEqual(db.prepare(`SELECT actor_id,subject_user_id,metadata_json FROM audit_events
      WHERE tenant_id=? AND action='identity.gateway_key_revoked' AND target_id=?`).all(tenantId,key),[
      {actor_id:userId,subject_user_id:member,metadata_json:'{"reason":"admin"}'}
    ]);
  });
  await t.test('a disabled grant model stays unavailable while a quota edit preserves its key',async sub=>{
    setTenantProviderCredential(db,{tenantId,provider:'openai',secret:randomUUID(),key:new Uint8Array(32)});
    const other=snapshot.models.find((m:any)=>m.provider==='openai'&&m.id!==model).id;
    const both={...grant,models:[model,other]};
    assert.equal((await save([both],4)).status,200);
    const key=await app.request(keys,{method:'POST',body:JSON.stringify({grant:grant.id})});
    const {token}=await key.json() as {token:string};
    const send=(model:string)=>app.request('/api/gateway/v1/chat/completions',{method:'POST',
      headers:{Authorization:'Bearer '+token},body:JSON.stringify({model,messages:[{role:'user',content:'hello'}]})});
    const dispatch=sub.mock.method(globalThis,'fetch',async()=>new Response('data: {"type":"response.output_text.delta","delta":"hi"}\n\ndata: {"type":"response.completed"}\n\n',{headers:{'Content-Type':'text/event-stream'}}));
    assert.equal((await send(model)).status,200);
    db.prepare('UPDATE model_catalog SET enabled=0 WHERE tenant_id=? AND id=?').run(tenantId,model);
    assert.equal((await send(model)).status,422);
    assert.equal(dispatch.mock.callCount(),1);
    assert.equal((await save([{...both,models:[other,randomUUID()]}],5)).status,400);
    const saved=await save([both],5,[{...upstream,quota:6}]);
    assert.equal(saved.status,200);
    assert.equal((await send(model)).status,422);
    assert.equal((await send(other)).status,200);
    assert.equal(dispatch.mock.callCount(),2);
  });
  await t.test('a failed audit rolls back the gateway revision and key removal',async()=>{
    const before=db.prepare('SELECT id FROM gateway_keys WHERE tenant_id=?').pluck().all(tenantId);
    assert.ok(before.length);
    db.prepare("UPDATE audit_chain_heads SET status='broken' WHERE tenant_id=?").run(tenantId);
    app.onError((_error,c)=>c.body(null,500));
    assert.equal((await save([],6)).status,500);
    assert.equal(db.prepare('SELECT revision FROM gateway_settings WHERE tenant_id=?').pluck().get(tenantId),6);
    assert.deepEqual(db.prepare('SELECT id FROM gateway_keys WHERE tenant_id=?').pluck().all(tenantId),before);
  });
});

import { createPool,readUsage } from './gateway-pool.js';

test('in-flight allowances count across keys, settle once against dispatch time and reset at UTC boundaries',async t=>{
  const tenantId=randomUUID() as TenantId,userId=randomUUID(),id='LIMIT';
  provisionTenant(db,{tenantId,ownerUserId:userId,slug:'limit-'+userId.slice(0,8),tenantName:'Quota',
    ownerEmail:'owner@'+userId+'.example',ownerDisplayName:'Owner',passwordHash:'unused',now:Date.now()});
  setTenantProviderCredential(db,{tenantId,provider:"openai",secret:"unused-fixture-key",key:new Uint8Array(32)});
  process.env.AI_GATEWAY_KEY_LIMIT='quota-test-fixture';
  const slot={id,tenantId,priority:1,provider:'openai' as const,quota:2,period:'day' as const,tokenLimit:20,costLimitMicros:50};
  let now=Date.parse('2026-01-31T23:59:59Z');
  const bind=createPool(db,[slot],0,()=>now)({tenantId,upstreams:[id]})!;
  const issue=()=>{
    const key=randomUUID();
    db.prepare('INSERT INTO gateway_keys VALUES(?,?,?,?,?,?)').run(key,tenantId,userId,'g',randomUUID().repeat(2).slice(0,64),now);
    return bind('m',key);
  };
  const claim=(tokens:number,cost:number)=>{
    const pool=issue();
    pool.acquire('m','openai',{reservedTotalTokens:tokens,reservedCostMicros:cost});
    return pool;
  };
  const first=claim(15,40);
  assert.throws(()=>claim(6,1),/quota/);
  assert.throws(()=>claim(1,11),/quota/);
  first.settle(2,3);
  first.settle(0,0);
  const second=claim(18,47);
  assert.throws(()=>claim(0,0),/quota/);
  const prior=now;
  now+=1000;
  second.settle(8,10);
  assert.deepEqual(readUsage(db,slot,prior),{used:2,tokens:10,costMicros:13});
  assert.equal(readUsage(db,slot,now).used,0);
  claim(10,20).settle(1,2);
  assert.equal(readUsage(db,{...slot,period:'month'},now).used,1);
  assert.equal(readUsage(db,{...slot,period:'lifetime'},now).used,3);
  await t.test('monthly billing snapshots pending and settled costs before fetching the statement',async sub=>{
    const app=new Hono<RouteEnv>(),owner=browserPrincipal(tenantId,userId);
    app.use('/api/v1/*',async(c,next)=>{c.set('principal',owner);await next()});
    mountGateway(app,{db,audit,chat:services.chat,principal,sessionActive,forTenant,config:{adminTenants:[tenantId],grants:[],upstreams:[slot]}});
    sub.mock.method(Date,'now',()=>now);
    process.env.AI_GATEWAY_BILLING_TOKEN_LIMIT=randomUUID();
    process.env.AI_GATEWAY_BILLING_KEY_ID_LIMIT=id;
    sub.after(()=>{delete process.env.AI_GATEWAY_BILLING_TOKEN_LIMIT;delete process.env.AI_GATEWAY_BILLING_KEY_ID_LIMIT});
    const pending=claim(5,40);
    sub.mock.method(globalThis,'fetch',async()=>{
      pending.settle(2,7);
      return Response.json({data:[],has_more:false});
    });
    const snapshot=async()=>{
      const response=await app.request('/api/v1/gateway/admin/billing/'+id);
      assert.equal(response.status,200);
      const {asOf,localMicros,pendingMicros,differenceMicros}=await response.json() as any;
      return {asOf,localMicros,pendingMicros,differenceMicros};
    };
    assert.deepEqual(await snapshot(),{asOf:now,localMicros:2,pendingMicros:40,differenceMicros:-2});
    assert.deepEqual(await snapshot(),{asOf:now,localMicros:9,pendingMicros:0,differenceMicros:-9});
  });
});

for(const scope of ['user','group'] as const){
  test('gateway stops at the '+scope+' budget before dispatch and shares user throttles across keys',async t=>{
    const now=Date.now();
    t.mock.method(Date,'now',()=>now);
    const tenantId=randomUUID() as TenantId,userId=randomUUID(),scopeId=scope==='user'?userId:randomUUID();
    provisionTenant(db,{tenantId,ownerUserId:userId,slug:'cap-'+userId.slice(0,8),tenantName:'Budget',
      ownerEmail:'owner@'+userId+'.example',ownerDisplayName:'Owner',passwordHash:'unused',now});
    if(scope==='group'){
      db.prepare("INSERT INTO groups(id,tenant_id,name,is_system,created_at,updated_at) VALUES(?,?,'Team',0,?,?)").run(scopeId,tenantId,now,now);
      db.prepare("INSERT INTO group_members(tenant_id,group_id,user_id,source,created_at) VALUES(?,?,?,'manual',?)").run(tenantId,scopeId,userId,now);
    }
    db.prepare("INSERT INTO budgets(id,tenant_id,scope_type,scope_id,period,metric,hard_limit,timezone,created_at,updated_at) VALUES(?,?,?,?,'daily','tokens',5,'UTC',?,?)")
      .run(randomUUID(),tenantId,scope,scopeId,now,now);
    db.prepare('UPDATE tenant_settings SET requests_per_minute=1 WHERE tenant_id=?').run(tenantId);
    setTenantProviderCredential(db,{tenantId,provider:"openai",secret:"unused-fixture-key",key:new Uint8Array(32)});
    const model=db.prepare("SELECT id FROM model_catalog WHERE tenant_id=? AND provider_key='openai' AND enabled=1 LIMIT 1").pluck().get(tenantId) as string;
    const app=new Hono<RouteEnv>();
    const owner=browserPrincipal(tenantId,userId);
    app.use('/api/v1/*',async(c,next)=>{c.set('principal',owner);await next()});
    process.env.AI_GATEWAY_KEY_CAP='fixture-no-dispatch';
    const fetch=t.mock.method(globalThis,'fetch',async()=>{throw new Error('must not dispatch')});
    mountGateway(app,{db,audit,principal,sessionActive,chat:services.chat,forTenant,config:{
      grants:[{id:'cap',userId,tenantId,models:[model],upstreams:['CAP']}],
      upstreams:[{id:'CAP',tenantId,provider:'openai',priority:1,quota:5}]}});
    async function send(stream=false){
      const key=await app.request('/api/v1/gateway/keys',{method:'POST',body:'{"grant":"cap"}'});
      const {token}=await key.json() as {token:string};
      return app.request('/api/gateway/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+token},
        body:JSON.stringify({model,stream,messages:[{role:'user',content:'Please prepare a simple meeting agenda for the entire week.'}]})});
    }
    const first=await send(scope==='user');
    assert.equal(first.status,429);
    assert.match(await first.text(),/budget/i);
    const second=await send(true);
    assert.equal(second.status,429);
    assert.ok(Number(second.headers.get('retry-after'))>0);
    assert.equal(fetch.mock.callCount(),0);
    assert.equal(db.prepare('SELECT count(*) FROM gateway_windows WHERE tenant_id=?').pluck().get(tenantId),0);
  });
}

test('a key revoked during preflight cannot dispatch on the default provider',async()=>{
  const tenantId=randomUUID() as TenantId,userId=randomUUID();
  provisionTenant(db,{tenantId,ownerUserId:userId,slug:'revoke-'+userId.slice(0,8),tenantName:'Gateway',
    ownerEmail:'owner@'+userId+'.example',ownerDisplayName:'Owner',passwordHash:'unused',now:Date.now()});
  const app=new Hono<RouteEnv>();
  const owner=browserPrincipal(tenantId,userId);
  app.use('/api/v1/*',async(c,next)=>{c.set('principal',owner);await next()});
  let dispatched=false;
  const chat={
    async createRun(){return {run:{id:randomUUID()},assistant:{modelId:'m',provider:'openai'},outboundText:'test'}},
    async gate(){
      db.prepare('DELETE FROM gateway_keys WHERE tenant_id=?').run(tenantId);
      return {action:'allow',decisionId:'d',effectiveText:'test'};
    },
    async reserveBudget(){return {id:'r'}},async dispatchStarted(){},
    async *streamProvider(){dispatched=true;yield {type:'usage',inputTokens:1,outputTokens:1,costUsd:0}},
    async persistEvent(){},async complete(){return {content:'test'}},async fail(){},async audit(){}
  } as unknown as ChatPipelineServices;
  const grant={id:'revoke',tenantId,userId,models:['m'],secret:'unexpected-server-value'};
  mountGateway(app,{db,audit,principal,sessionActive,chat,forTenant,config:{grants:[grant],adminTenants:[tenantId]}});
  const issued=await app.request('/api/v1/gateway/keys',{method:'POST',body:'{"grant":"revoke"}'});
  const {token}=await issued.json() as {token:string};
  const reply=await app.request('/api/gateway/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+token},
    body:JSON.stringify({model:'m',messages:[{role:'user',content:'test'}]})});
  assert.equal(dispatched,false);
  assert.equal(reply.status,401);
  assert.deepEqual(await reply.json(),{error:{message:'Invalid key',type:'gateway_error'}});
  assert.doesNotMatch(await (await app.request('/api/v1/gateway/admin')).text(),/unexpected-server-value/);
});
