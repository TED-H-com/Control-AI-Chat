import {randomUUID} from 'node:crypto';
import Database from 'better-sqlite3';
import test from 'node:test';
import assert from 'node:assert/strict';
import {runMigrations} from '../../lib/migrations/index.js';
import {createIdentityService} from './service.js';
import {createAuditService,createTenantRetentionPolicy} from '../../lib/audit/index.js';
import {createIdentityAuditAdapter} from '../../integration-services.js';
import type {RouteRequest} from '../../routes/types.js';

test('registration stays closed by default and limits duplicate submissions without changing the waiting applicant',async()=>{
  const db=new Database(':memory:');db.pragma('foreign_keys=ON');runMigrations(db);
  const id=randomUUID(),previous=process.env.COMMUNITY_TENANT_SLUG;
  let now=1_800_000_000_000;
  const audit=createIdentityAuditAdapter(createAuditService({database:db,ipHmacKey:Buffer.alloc(32),transcriptKey:()=>Buffer.alloc(32),
    retentionPolicy:createTenantRetentionPolicy(db),now:()=>now}));
  const identity=createIdentityService({database:db,appOrigin:'https://app.example.org',jwtSecret:'x'.repeat(48),
    encryptionKey:{id:'one',key:Buffer.alloc(32)},recoveryPepper:'test',audit,now:()=>now});
  const invoke=(body:unknown=null)=>identity.execute(body?'auth.communityApply':'auth.community',{
    headers:new Headers({'X-Gateway-Client-IP':'192.0.2.1','User-Agent':'registration-test'}),
    params:{},query:{},rawBody:null,tenant:null,requestId:'reg',body
  } satisfies RouteRequest);
  try{
    delete process.env.COMMUNITY_TENANT_SLUG;
    db.prepare("INSERT INTO tenants(id,name,slug,status,created_at,updated_at) VALUES(?,'Team','team','active',?,?)").run(id,now,now);
    assert.deepEqual((await invoke())?.body,{enabled:false});
    process.env.COMMUNITY_TENANT_SLUG='team';
    assert.deepEqual((await invoke())?.body,{enabled:true});
    const input={email:'LIN+hello@Example.com',displayName:'Lin'};
    const submit=await invoke(input);
    assert.equal(submit?.status,202);
    for(let i=0;i<19;i++)assert.deepEqual(await invoke({...input,displayName:'Another'}),submit);
    assert.equal((await invoke(input))?.status,429);
    assert.deepEqual(db.prepare('SELECT tenant_id,display_name,email FROM community_registrations').all(),
      [{tenant_id:id,display_name:'Lin',email:'lin+hello@example.com'}]);
    assert.equal(db.prepare('SELECT count(*) FROM users').pluck().get(),0);
    now+=3_600_001;
    assert.deepEqual(await invoke(input),submit);
    for(const email of ['x@@mail.example','xx\r\nBcc: someone@other.test','a@example.com,d@example.net','ab..c@example.org']){
      assert.equal((await invoke({email,displayName:'Imposter'}))?.status,422);
    }
    db.exec("UPDATE tenants SET status='suspended'");
    assert.equal((await invoke(input))?.status,503);
    const application=db.prepare('SELECT id FROM community_registrations').pluck().get();
    assert.deepEqual(db.prepare(`SELECT actor_type,actor_id,actor_ip_hmac,actor_user_agent,target_type,target_id,metadata_json FROM audit_events
      WHERE tenant_id=? AND action='identity.registration_submitted'`).all(id),[
      {actor_type:'anonymous',actor_id:null,actor_ip_hmac:null,actor_user_agent:null,target_type:'registration',target_id:application,
        metadata_json:JSON.stringify({identityAction:'auth.registration_submitted'})}
    ]);
  }finally{
    db.close();
    if(previous===undefined)delete process.env.COMMUNITY_TENANT_SLUG;else process.env.COMMUNITY_TENANT_SLUG=previous;
  }
});

test('registration returns the same retryable failure and charges every attempt when auditing is unavailable',async t=>{
  const db=new Database(':memory:');db.pragma('foreign_keys=ON');runMigrations(db);
  const id=randomUUID(),user=randomUUID(),now=Date.now(),previous=process.env.COMMUNITY_TENANT_SLUG;
  t.after(()=>{
    db.close();
    if(previous===undefined)delete process.env.COMMUNITY_TENANT_SLUG;else process.env.COMMUNITY_TENANT_SLUG=previous;
  });
  process.env.COMMUNITY_TENANT_SLUG='team';
  db.prepare("INSERT INTO tenants(id,name,slug,status,created_at,updated_at) VALUES(?,'Team','team','active',?,?)").run(id,now,now);
  db.prepare("INSERT INTO users(id,tenant_id,email,display_name,password_hash,status,created_at,updated_at) VALUES(?,?,'known@example.test','A',?,'active',?,?)")
    .run(user,id,randomUUID(),now,now);
  const audit=createIdentityAuditAdapter(createAuditService({database:db,ipHmacKey:Buffer.alloc(32),transcriptKey:()=>Buffer.alloc(32),
    retentionPolicy:createTenantRetentionPolicy(db),now:()=>now}));
  const identity=createIdentityService({database:db,appOrigin:'https://app.example.org',jwtSecret:randomUUID(),
    encryptionKey:{id:'one',key:Buffer.alloc(32)},recoveryPepper:randomUUID(),audit,now:()=>now});
  const apply=(email:string)=>identity.execute('auth.communityApply',{
    headers:new Headers(),params:{},query:{},rawBody:null,tenant:null,requestId:'reg',body:{email,displayName:'Applicant'}
  });
  await apply('rejected@example.test');
  db.prepare("UPDATE community_registrations SET decision='reject',reviewer_id=?,reviewed_at=?").run(user,now);
  await apply('pending@example.test');
  db.exec("UPDATE audit_chain_heads SET status='broken'");
  for(const address of ['known','pending','rejected','new']){
    const result=await apply(address+'@example.test');
    assert.equal(result?.status,503);
    assert.deepEqual(result?.body,{error:{code:'SERVICE_UNAVAILABLE',message:'Registration is unavailable',requestId:'reg',retryable:true}});
  }
  assert.equal(db.prepare('SELECT attempts FROM registration_limits').pluck().get(),6);
  assert.equal(db.prepare('SELECT COUNT(*) FROM community_registrations').pluck().get(),2);
  assert.equal(db.prepare("SELECT COUNT(*) FROM audit_events WHERE action='identity.registration_submitted'").pluck().get(),2);
});
