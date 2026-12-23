import assert from 'node:assert/strict';
import test from 'node:test';
import {createRegistrationWrites} from './CommunityRegistrations.js';

test('a retryable refresh retires a lost approval key only after the request finishes',async t=>{
  const writes=createRegistrationWrites(),keys:string[]=[];
  t.mock.method(globalThis,'fetch',async(_path:string,init:RequestInit)=>{
    keys.push(new Headers(init.headers).get('Idempotency-Key')!);
    throw new Error('response lost');
  });
  const approve=()=>writes.decide('one','approve');
  const pending=approve();
  writes.refresh([{id:'one',retry:1}]);
  await Promise.all([assert.rejects(pending),assert.rejects(approve())]);
  writes.refresh([{id:'one',retry:0}]);
  await assert.rejects(approve());
  assert.equal(new Set(keys).size,1);
  writes.refresh([{id:'one',retry:1}]);
  await assert.rejects(approve());
  assert.notEqual(keys.at(-1),keys[0]);
});

test('a non-2xx invitation response retires its key even when the queue cannot refresh',async t=>{
  const writes=createRegistrationWrites(),keys:string[]=[];
  t.mock.method(globalThis,'fetch',async(_path:string,init:RequestInit)=>{
    keys.push(new Headers(init.headers).get('Idempotency-Key')!);
    return Response.json({error:{message:'failed'}},{status:409});
  });
  for(let i=0;i<2;i++)await assert.rejects(writes.decide('one','approve'));
  assert.notEqual(keys[0],keys[1]);
});
