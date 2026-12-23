import assert from 'node:assert/strict';
import test from 'node:test';
import { providerStatement } from './gateway-billing.js';

test('billing restricts the monthly OpenAI invoice to the configured key across pages',async t=>{
  const slot={id:'ACCT',tenantId:'tenant',provider:'openai' as const,quota:10,priority:1};
  process.env.AI_GATEWAY_BILLING_TOKEN_ACCT='admin-fixture';
  process.env.AI_GATEWAY_BILLING_KEY_ID_ACCT='key-abc';
  let calls=0;
  const now=Date.UTC(2026,1,7);
  t.mock.method(globalThis,'fetch',async(url:URL,init:RequestInit)=>{
    assert.equal(new Headers(init.headers).get('Authorization'),'Bearer admin-fixture');
    assert.equal(url.origin,'https://api.openai.com');
    assert.equal(url.searchParams.get('api_key_ids'),'key-abc');
    assert.equal(url.searchParams.get('page'),calls?'cursor':null);
    assert.equal(url.searchParams.get('start_time'),String(Date.UTC(2026,1,1)/1000));
    calls++;
    return Response.json({data:[{results:[{api_key_id:'key-abc',amount:{currency:'usd',value:0.0005}}]}],
      has_more:calls===1,next_page:calls===1?'cursor':null});
  });
  assert.deepEqual(await providerStatement(slot,now),{spentMicros:1000,balanceMicros:null});
  assert.equal(calls,2);
});

test('operators supply a fixed HTTPS adapter, client input and invoice metadata never escape',async t=>{
  const slot={id:'CUSTOM',tenantId:'tenant',provider:'google' as const,quota:10,priority:1};
  process.env.AI_GATEWAY_BILLING_TOKEN_CUSTOM='read-only';
  process.env.AI_GATEWAY_BILLING_URL_CUSTOM='https://fixture.example/statement';
  let calls=0;
  t.mock.method(globalThis,'fetch',async(url:URL,init:RequestInit)=>{
    assert.equal(url.hostname,'fixture.example');
    assert.equal(init.redirect,'error');
    return Response.json({spentMicros:++calls===1?100:'bad',balanceMicros:200,internal:'private'});
  });
  assert.deepEqual(await providerStatement(slot,Date.now()),{spentMicros:100,balanceMicros:200});
  await assert.rejects(providerStatement(slot,Date.now()));
  process.env.AI_GATEWAY_BILLING_URL_CUSTOM='http://localhost/';
  await assert.rejects(providerStatement(slot,Date.now()));
  assert.equal(calls,2);
});
