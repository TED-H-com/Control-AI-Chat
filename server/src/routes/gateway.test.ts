import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Hono } from 'hono';
import { db,forTenant } from '../lib/db.js';
import { provisionTenant } from '../lib/identity/tenant-provision.js';
import type { RouteEnv } from './types.js';
import type { ChatPipelineServices } from './chat.js';
import type { RequestPrincipal,TenantId } from '../shared/api.js';
import { mountGateway } from './gateway.js';

test('program keys are shown once, checked against live permissions and revocable',async()=>{
  const tenantId=randomUUID() as TenantId,userId=randomUUID();
  provisionTenant(db,{tenantId,ownerUserId:userId,slug:'gateway-'+userId.slice(0,8),tenantName:'Gateway',
    ownerEmail:'owner@gateway.example',ownerDisplayName:'Owner',passwordHash:'unused',now:Date.now()});
  const owner:RequestPrincipal={tenantId,userId,membershipId:userId,sessionId:randomUUID(),roles:['owner'],permissions:new Set(['chat:use'])};
  let active=true,calls=0;
  const app=new Hono<RouteEnv>();
  app.use('/api/v1/*',async(c,next)=>{c.set('principal',owner);await next()});
  const chat={
    async createRun(){return {run:{id:randomUUID()},assistant:{modelId:'m',provider:'openai'},outboundText:'hello'}},
    async gate(){return {action:'allow',decisionId:'d',effectiveText:'hello'}},
    async reserveBudget(){return {id:'r'}},async dispatchStarted(){},
    async *streamProvider(){calls++;yield {type:'text',text:'hello'};yield {type:'usage',inputTokens:2,outputTokens:1,costUsd:0}},
    async persistEvent(){},async complete(){return {content:'hello'}},async fail(){},async audit(){}
  } as unknown as ChatPipelineServices;
  mountGateway(app,{db,chat,forTenant,principal:()=>active?owner:null,
    config:{grants:[{id:'sdk',tenantId,userId,models:['m']}]}});
  const path='/api/v1/gateway/keys';
  const issued=await app.request(path,{method:'POST',body:JSON.stringify({grant:'sdk'})});
  assert.equal(issued.status,201);
  const {token,id}=await issued.json() as {token:string;id:string};
  assert.match(token,/^gw_/);
  assert.ok(!(await (await app.request(path)).text()).includes(token));
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM gateway_keys WHERE id=?').get(id)).includes(token));
  const send=(key:string,model='m')=>app.request('/api/gateway/v1/chat/completions',{method:'POST',
    headers:{Authorization:'Bearer '+key},body:JSON.stringify({model,messages:[{role:'user',content:'hello'}]})});
  assert.equal((await send('wrong')).status,401);
  assert.equal((await send(token,'unlisted')).status,403);
  const result=await send(token);
  assert.equal(result.status,200);
  assert.deepEqual((await result.json() as any).choices[0].message,{role:'assistant',content:'hello'});
  active=false;
  assert.equal((await send(token)).status,401);
  active=true;
  assert.equal((await app.request(path+'/'+id,{method:'DELETE'})).status,204);
  assert.equal((await send(token)).status,401);
  assert.equal(calls,1);
});
