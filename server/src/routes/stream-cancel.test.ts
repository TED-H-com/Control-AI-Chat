import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { createChatRoutes,type ChatPipelineServices } from './chat.js';
import type { RouteEnv } from './types.js';
import type { TenantContext } from '../lib/http/index.js';

for(const mode of ['replay','events','send']){
  test('cancelling '+mode+' body releases the producer and preserves terminal cleanup',async()=>{
    const app=new Hono<RouteEnv>();
    const tenant={principal:{permissions:new Set(['chat:use'])}} as unknown as TenantContext;
    app.use('*',async(c,next)=>{c.set('reauthenticate',()=>c.get('tenant')?.principal??null);c.set('tenant',tenant);await next()});
    let signal:AbortSignal|undefined;
    let started!:()=>void;
    const ready=new Promise<void>(resolve=>{started=resolve});
    const terminal:string[]=[];
    async function waiting(s:AbortSignal){
      signal=s;started();
      if(!s.aborted)await new Promise<void>(resolve=>s.addEventListener('abort',()=>resolve(),{once:true}));
    }
    const services={
      async createRun(){return {run:{id:'r'},assistant:{id:'a'},outboundText:'test',replay:mode==='replay'}},
      async getRun(){return {id:'r'}},
      async *replay(_t:unknown,_id:string,_after:number,s:AbortSignal){await waiting(s)},
      async gate(_t:unknown,_req:unknown,s:AbortSignal){await waiting(s);s.throwIfAborted()},
      async fail(){terminal.push('failed')},async audit(){terminal.push('audit')},
      async persistEvent(_t:unknown,_id:string,_n:number,event:{event:string}){terminal.push(event.event)}
    } as unknown as ChatPipelineServices;
    app.route('/',createChatRoutes(services));
    const res=mode==='events'?await app.request('/chat/runs/r/events'):await app.request('/chat/runs',{
      method:'POST',headers:{'Idempotency-Key':'cancel-test'},body:'{"content":"test"}'});
    assert.equal(res.status,200);
    await ready;
    await res.body!.cancel();
    assert.equal(signal?.aborted,true);
    await new Promise(resolve=>setImmediate(resolve));
    if(mode==='send')assert.deepEqual(terminal.slice(-3),['failed','audit','run.cancelled']);
  });
}
