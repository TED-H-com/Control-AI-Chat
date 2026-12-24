import { RateLimiter } from '../lib/governance/rateLimit.js';
import { GovernanceError } from '../lib/governance/errors.js';
// Streaming admission: a completion request is answered with an HTTP status until there is output to send.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Hono } from 'hono';
import { db,forTenant } from '../lib/db.js';
import { provisionTenant } from '../lib/identity/tenant-provision.js';
import { audit,principal } from '../integration-services.js';
import type { RouteEnv } from './types.js';
import type { ChatPipelineServices } from './chat.js';
import type { TenantId } from '../shared/api.js';
import { mountGateway } from './gateway.js';

async function completions(overrides:Partial<ChatPipelineServices>){
  const tenantId=randomUUID() as TenantId,userId=randomUUID();
  provisionTenant(db,{tenantId,ownerUserId:userId,slug:'stream-'+userId.slice(0,8),tenantName:'Gateway',
    ownerEmail:'owner@'+userId+'.example',ownerDisplayName:'Owner',passwordHash:'unused',now:Date.now()});
  const owner=principal(userId,tenantId,randomUUID())!,app=new Hono<RouteEnv>();
  app.use('/api/v1/*',async(c,next)=>{c.set('principal',owner);await next()});
  const chat={
    async createRun(){return {run:{id:randomUUID()},assistant:{modelId:'m',provider:'openai'},outboundText:'hello'}},
    async gate(_tenant:unknown,{text}:{text:string}){return {action:'allow',decisionId:'d',effectiveText:text}},
    async reserveBudget(){return {id:'r'}},async dispatchStarted(){},
    async persistEvent(){},async complete(){return {content:''}},async fail(){},async audit(){},...overrides
  } as unknown as ChatPipelineServices;
  mountGateway(app,{db,audit,chat,forTenant,principal,sessionActive:()=>true,config:{grants:[{id:'sdk',tenantId,userId,models:['m']}]}});
  const issued=await app.request('/api/v1/gateway/keys',{method:'POST',body:'{"grant":"sdk"}'});
  const {token}=await issued.json() as {token:string};
  return (stream:boolean)=>app.request('/api/gateway/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+token},
    body:JSON.stringify({model:'m',messages:[{role:'user',content:'hello'}],stream})});
}
const frames=async(response:Response)=>(await response.text()).trim().split('\n\n').map(frame=>frame.slice(6));

for(const finishReason of ['unknown','error'] as const)test('a reply that ends as '+finishReason+' without output is refused before the stream opens',async()=>{
  const send=await completions({async *streamProvider(){yield {type:'usage',inputTokens:2,outputTokens:0,costUsd:0,finishReason}}});
  const plain=await send(false),stream=await send(true);
  assert.equal(plain.status,502);
  assert.equal(stream.status,502);
  assert.match(stream.headers.get('content-type')??'',/^application\/json/);
  assert.deepEqual(await stream.json(),await plain.json());
});

test('an empty reply that finished normally still streams to completion',async()=>{
  const send=await completions({async *streamProvider(){yield {type:'usage',inputTokens:2,outputTokens:0,costUsd:0,finishReason:'stop'}}});
  const stream=await send(true);
  assert.equal(stream.status,200);
  const sent=await frames(stream);
  assert.equal(sent.pop(),'[DONE]');
  const final=JSON.parse(sent.pop()!);
  assert.equal(final.choices[0].finish_reason,'stop');
  assert.deepEqual(final.usage,{prompt_tokens:2,completion_tokens:0,total_tokens:2});
});

test('a failure after the first output stays inside the open stream',async()=>{
  const send=await completions({async *streamProvider(){yield {type:'text',text:'x'.repeat(3000)};throw new Error('provider failed')}});
  const plain=await send(false),stream=await send(true);
  assert.equal(plain.status,502);
  assert.equal(stream.status,200);
  const sent=await frames(stream);
  assert.equal(sent.pop(),'[DONE]');
  assert.equal(JSON.parse(sent.pop()!).error.message,'Chat failed');
  assert.ok(sent.some(frame=>JSON.parse(frame).choices?.[0]?.delta?.content));
});

test('a consumer that cannot read the run is answered with a gateway error in both formats',async()=>{
  // The run never produces a frame the gateway can use: the provider stream itself rejects.
  const send=await completions({async *streamProvider(){throw new Error('provider failed')}});
  const plain=await send(false),stream=await send(true);
  assert.equal(plain.status,502);
  assert.equal(stream.status,502);
  assert.deepEqual(await stream.json(),await plain.json());
});

for(const stream of [false,true])test('a lost lease before first output returns a retry interval, stream='+stream,async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  t.mock.method(RateLimiter.prototype,'heartbeat',()=>{throw new GovernanceError('resource_not_found','expired')});
  let started!:()=>void,finish!:()=>void;
  const ready=new Promise<void>(resolve=>{started=resolve});
  const wait=new Promise<void>(resolve=>{finish=resolve});
  const send=await completions({async *streamProvider(){started();await wait;yield {type:'text',text:'unused'}}});
  const pending=send(stream);
  await ready;
  t.mock.timers.tick(10_000);
  finish();
  const response=await pending;
  assert.equal(response.status,429);
  assert.equal(response.headers.get('Retry-After'),'1');
});
