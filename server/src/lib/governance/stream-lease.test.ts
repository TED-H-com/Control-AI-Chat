import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../db.js';
import { provisionTenant } from '../identity/tenant-provision.js';
import type { TenantId } from '../../shared/api.js';
import { RateLimiter } from './rateLimit.js';

test('stream heartbeats extend only their own lease, stale releases cannot decrement another worker',()=>{
  const tenantId=randomUUID() as TenantId,userId=randomUUID();
  provisionTenant(db,{tenantId,ownerUserId:userId,slug:'lease-'+userId.slice(0,8),tenantName:'Streaming',
    ownerEmail:'owner@'+userId+'.example',ownerDisplayName:'Owner',passwordHash:'unused',now:Date.now()});
  const first=new RateLimiter(db),second=new RateLimiter(db);
  const open=(worker:RateLimiter,now:number)=>worker.acquireStream(tenantId,userId,randomUUID(),
    {requestsPerMinute:60,requestBurst:10,concurrentStreams:2},now);
  const a=open(first,0),b=open(second,0);
  second.heartbeat(b.id,20000);
  const c=open(second,30001);
  first.releaseStream(a.id,30002);
  assert.throws(()=>open(first,30003),/Concurrent stream limit/);
  assert.throws(()=>first.heartbeat(a.id,30004));
  second.releaseStream(b.id,30005);
  second.releaseStream(c.id,30005);
  const d=open(first,30006);
  assert.throws(()=>first.heartbeat(d.id,60007));
});

import { Hono } from 'hono';
import { governanceRateLimit } from '../middleware/rate-limit.js';
import type { RouteEnv } from '../../routes/types.js';
import type { RequestPrincipal } from '../../shared/api.js';

test('warning confirmations renew a silent stream until cancelled',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const app=new Hono<RouteEnv>();
  app.use('*',async(c,next)=>{c.set('principal',{tenantId:'test',userId:'user'} as RequestPrincipal);await next()});
  let renewals=0,releases=0;
  const lease={id:'id',tenantId:'test',userId:'user',reservationId:'r',acquiredAt:0,heartbeatAt:0,expiresAt:30_000};
  app.use('*',governanceRateLimit({
    effectivePolicy:()=>({requestsPerMinute:1,requestBurst:1,concurrentStreams:1}),
    consumeRequest:()=>({allowed:true,remainingWholeTokens:0,retryAfterMs:0,limit:1}),
    acquireStream:()=>lease,heartbeat(){renewals++;return lease},releaseStream(){releases++}
  }));
  app.post('/gate/confirmations/:token',()=>new Response(new ReadableStream<Uint8Array>()));
  const response=await app.request('/gate/confirmations/fixture',{method:'POST'});
  t.mock.timers.tick(10_000);
  assert.equal(renewals,1);
  await response.body!.cancel();
  t.mock.timers.tick(10_000);
  assert.equal(renewals,1);
  assert.equal(releases,1);
});
