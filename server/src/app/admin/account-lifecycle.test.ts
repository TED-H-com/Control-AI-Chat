import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createAdminAdapter, prepareAdminStatements } from './index.js';
import { prepareConsoleStatements } from './capabilities.js';
import { prepareAnalyticsStatements } from './analytics.js';
import { prepareNudgeStatements } from './nudges.js';
import { createDirectoryReader } from './directory.js';
import { runMigrations } from '../../lib/migrations/index.js';
import { forTenant } from '../../lib/db.js';
import type { AuditAppendInput, AuditService } from '../../lib/audit/index.js';
import { createSession } from '../../lib/identity/sessions.js';
import type { RouteRequest } from '../../routes/types.js';
import type { RequestPrincipal, Role, TenantId } from '../../shared/types.js';
import type { MailMessage } from '../../lib/email/mailer.js';
import { SETUP_LINK_TTL_MS } from '../../lib/identity/credential-links.js';
import { createIdentityService } from '../identity/service.js';

const AT = 1_700_000_000_000;
const jwtSecret = 'j'.repeat(32);

function fixture(failAudit = false, send?: (message?: MailMessage) => Promise<void>) {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  runMigrations(database);
  const tenantId = randomUUID() as TenantId;
  const userId = randomUUID();
  const memberId = randomUUID();
  const run = (sql: string, ...params: unknown[]) => database.prepare(sql).run(...params);
  run(`INSERT INTO tenants(id,slug,name,status,created_at,updated_at) VALUES(?,'acme','Acme','active',?,?)`, tenantId, AT, AT);
  run(`INSERT INTO tenant_settings(tenant_id,updated_at) VALUES(?,?)`, tenantId, AT);
  for (const [id, email, name] of [[userId, 'owner@example.test', 'Owner'], [memberId, 'member@example.test', 'Member']] as const) {
    run(`INSERT INTO users(id,tenant_id,email,display_name,password_hash,status,created_at,updated_at) VALUES(?,?,?,?,'hash','active',?,?)`, id, tenantId, email, name, AT, AT);
  }
  const roleIds = new Map<Role, string>();
  for (const key of ['owner', 'admin', 'compliance', 'member'] as const) {
    const roleId = randomUUID();
    roleIds.set(key, roleId);
    run(`INSERT INTO roles(id,tenant_id,key,name,is_system,created_at) VALUES(?,?,?,?,1,?)`, roleId, tenantId, key, key, AT);
  }
  run(`INSERT INTO user_roles(tenant_id,user_id,role_id,created_at) VALUES(?,?,?,?)`, tenantId, userId, roleIds.get('owner')!, AT);
  run(`INSERT INTO user_roles(tenant_id,user_id,role_id,created_at) VALUES(?,?,?,?)`, tenantId, memberId, roleIds.get('member')!, AT);

  const events: AuditAppendInput[] = [];
  const append = (input: AuditAppendInput) => {
    if (failAudit) throw new Error('forced audit failure');
    events.push(input);
    return { id: randomUUID(), tenantId, chainEpoch: 1, sequence: events.length, eventHash: 'a'.repeat(64), recordedAtMs: AT };
  };
  const audit = {
    append,
    transact: <T>(work: (tx: { append: typeof append }) => T) => database.transaction(() => work({ append })).immediate(),
    enqueue() { throw new Error('unused'); },
  } as unknown as AuditService;

  const adapter = createAdminAdapter({
    database,
    statements: prepareAdminStatements(database),
    console: prepareConsoleStatements(database),
    analytics: prepareAnalyticsStatements(database),
    nudges: prepareNudgeStatements(database),
    directory: createDirectoryReader(database, () => AT),
    audit,
    ...(send ? { mailer: { send } } : {}),
    now: () => AT,
    appOrigin: 'https://app.test',
    idempotencyHmacKey: Buffer.alloc(32, 1),
    invitationResponseEncryptionKey: Buffer.alloc(32, 2),
  });

  const tenantDb = forTenant({ tenantId });
  const request = (body: unknown, params: Record<string, string> = {}, roles: Role[] = ['owner']): RouteRequest => {
    const principal: RequestPrincipal = { userId, tenantId, membershipId: userId, sessionId: randomUUID(), roles, permissions: new Set() };
    return {
      tenant: { principal, db: tenantDb, requestId: randomUUID(), now: new Date(AT) },
      requestId: randomUUID(),
      params,
      query: {},
      headers: new Headers({ 'Idempotency-Key': randomUUID() }),
      body,
      rawBody: null,
    };
  };
  const openSession = (targetUserId: string, targetTenantId: TenantId = tenantId) => createSession(database, {
    userId: targetUserId,
    sessionId: randomUUID(),
    tenantId: targetTenantId,
    role: 'member',
    authMethods: ['password'],
    mfa: false,
    sessionVersion: 1,
    authMethod: 'password',
    jwtSecret,
    now: AT,
  });
  const count = (sql: string, ...params: unknown[]) => database.prepare(sql).pluck().get(...params) as number;
  const key=(owner=memberId)=>{
    const id=randomUUID();
    run('INSERT INTO gateway_keys VALUES(?,?,?,?,?,?)',id,tenantId,owner,'grant',randomUUID(),AT);
    return id;
  };
  return { database, adapter, request, openSession, key, count, events, tenantId, userId, memberId, allowAudit() { failAudit = false; } };
}

const withMatch = (request: RouteRequest, version: number): RouteRequest => {
  const headers = new Headers(request.headers);
  headers.set('If-Match', `"${version}"`);
  return { ...request, headers };
};

function reviewer(f:ReturnType<typeof fixture>,id:string,decision:'approve'|'reject'){
  const request=f.request({decision},{id});
  const session=f.openSession(f.userId);
  f.database.exec("INSERT OR IGNORE INTO permissions(key,description) VALUES('admin.users','Users')");
  f.database.prepare(`INSERT OR IGNORE INTO role_permissions(role_id,permission_key)
    SELECT id,'admin.users' FROM roles WHERE key='owner' AND tenant_id=?`).run(f.tenantId);
  return {...request,tenant:{...request.tenant!,principal:{...request.tenant!.principal,sessionId:session.id}}};
}

for(const revoke of [true,false]){
  test(`invitation delivery ${revoke?'leaves the link inactive after reviewer revocation':'activates the link for a current reviewer'}`,async t=>{
    const id=randomUUID(),previous=process.env.COMMUNITY_TENANT_SLUG;
    let sent=0,emailed='';
    const f=fixture(false,async(message?:MailMessage)=>{
      sent++;
      emailed=message!.text;
      if(revoke)f.database.prepare("UPDATE sessions SET revoked_at=?,revoke_reason='logout' WHERE user_id=?").run(AT,f.userId);
    });
    t.after(()=>{
      f.database.close();
      if(previous===undefined)delete process.env.COMMUNITY_TENANT_SLUG;else process.env.COMMUNITY_TENANT_SLUG=previous;
    });
    process.env.COMMUNITY_TENANT_SLUG='acme';
    f.database.prepare("INSERT INTO groups(id,tenant_id,name,is_system,created_at,updated_at) VALUES(?,?,'All',1,?,?)")
      .run(randomUUID(),f.tenantId,AT,AT);
    f.database.prepare(`INSERT INTO community_registrations(id,tenant_id,email,display_name,locale,requested_at,network_digest)
      VALUES(?,?,'new@example.test','Applicant','en',?,?)`).run(id,f.tenantId,AT,randomUUID());
    const result=await f.adapter.execute('admin.registrations.decide',reviewer(f,id,'approve'));
    assert.equal(sent,1);
    assert.equal(result.status,revoke?401:201);
    // A refused delivery is cleaned up like a failed one: the link is superseded and the application
    // can be retried at once instead of staying hidden behind the delivery window.
    assert.deepEqual(f.database.prepare('SELECT sent_at,delivery_until FROM community_registrations WHERE id=?').get(id),
      revoke?{sent_at:null,delivery_until:0}:{sent_at:AT,delivery_until:AT+SETUP_LINK_TTL_MS});
    assert.deepEqual(f.database.prepare('SELECT superseded_at,consumed_at FROM credential_links').all(),[{superseded_at:revoke?AT:null,consumed_at:null}]);
    assert.equal(f.events.length,1);
    const token=/https:\/\/app\.test\S*#([\w-]+)/u.exec(emailed)?.[1];
    assert.ok(token,'the email carries the setup link');
    const identity=createIdentityService({database:f.database,jwtSecret,encryptionKey:{id:'test',key:Buffer.alloc(32,1)},recoveryPepper:'pepper',
      appOrigin:'https://app.test',now:()=>AT+1,audit:{append(){}}});
    const redeem=identity.execute('auth.passwordReset',{tenant:null,requestId:'setup',params:{},query:{},headers:new Headers(),
      body:{token,password:'correct horse battery staple'},rawBody:null});
    if(revoke)await assert.rejects(redeem,{code:'CREDENTIAL_LINK_INVALID'});
    else assert.deepEqual((await redeem)?.body,{changed:true,purpose:'setup'});
    if(revoke){
      const listed=await f.adapter.execute('admin.registrations.list',f.request(undefined));
      assert.deepEqual((listed.body as {items:{id:string}[]}).items.map(item=>item.id),[id]);
    }
  });
}

test('registration rejection records the reviewer and application once without applicant data',async()=>{
  const f=fixture(),id=randomUUID(),previous=process.env.COMMUNITY_TENANT_SLUG;
  try{
    process.env.COMMUNITY_TENANT_SLUG=f.database.prepare('SELECT slug FROM tenants WHERE id=?').pluck().get(f.tenantId) as string;
    f.database.prepare('INSERT INTO community_registrations(id,tenant_id,email,display_name,locale,requested_at,network_digest) VALUES(?,?,?,?,?,?,?)')
      .run(id,f.tenantId,randomUUID(),randomUUID(),'en',AT,randomUUID());
    const request=reviewer(f,id,'reject');
    for(let i=0;i<2;i++)assert.equal((await f.adapter.execute('admin.registrations.decide',request)).status,204);
    assert.equal((await f.adapter.execute('admin.registrations.decide',reviewer(f,id,'reject'))).status,409);
    assert.deepEqual(f.events.map(e=>e.action),['admin.registration_rejected']);
    const [event]=f.events;
    assert.deepEqual(event?.target,{type:'registration',id});
    assert.equal(event?.actor.id,f.userId);
    assert.equal(event?.actor.sessionId,request.tenant!.principal.sessionId);
    assert.deepEqual(event?.metadata,{});
  }finally{
    if(previous===undefined)delete process.env.COMMUNITY_TENANT_SLUG;else process.env.COMMUNITY_TENANT_SLUG=previous;
    f.database.close();
  }
});

for (const operation of ['admin.users.update', 'admin.users.delete'] as const) {
  test(`${operation} permanently revokes only the affected user's program keys`,async()=>{
    const f=fixture(),ids=[f.key(),f.key()],other=f.key(f.userId);
    try{
      const suspend=operation==='admin.users.update',params={id:f.memberId};
      const request=withMatch(f.request(suspend?{status:'suspended'}:null,params),AT);
      await f.adapter.execute(operation,request);
      assert.equal(f.count('SELECT count(*) FROM gateway_keys WHERE user_id=?',f.memberId),0);
      await f.adapter.execute(operation,request);
      if(suspend){
        await f.adapter.execute(operation,withMatch(f.request({status:'active'},params),AT+1));
        assert.equal(f.database.prepare('SELECT status FROM users WHERE id=?').pluck().get(f.memberId),'active');
      }
      assert.deepEqual(f.database.prepare('SELECT id FROM gateway_keys').pluck().all(),[other]);
      const events=f.events.filter(e=>e.action==='identity.gateway_key_revoked');
      assert.deepEqual(events.map(e=>e.target.id).sort(),ids.sort());
      for(const event of events){
        assert.equal(event.target.type,'gateway_key');
        assert.equal(event.actor.id,f.userId);
        assert.equal(event.subjectUserId,f.memberId);
        assert.equal(event.context.requestId,request.requestId);
        assert.deepEqual(event.metadata,{reason:suspend?'admin_suspended':'admin_deprovisioned'});
      }
    }finally{f.database.close()}
  });

  test(`${operation} revokes all target sessions`, async () => {
    const f = fixture();
    try {
      const targetSessions = [f.openSession(f.memberId), f.openSession(f.memberId)];
      const priorRevoked = f.openSession(f.memberId);
      f.database.prepare('UPDATE sessions SET revoked_at=?,revoke_reason=? WHERE tenant_id=? AND id=?')
        .run(AT - 10, 'logout', f.tenantId, priorRevoked.id);
      const adminSession = f.openSession(f.userId);
      const foreignTenant = randomUUID() as TenantId;
      const foreignUser = randomUUID();
      f.database.prepare(`INSERT INTO tenants(id,slug,name,status,created_at,updated_at) VALUES(?,'other','Other','active',?,?)`).run(foreignTenant, AT, AT);
      f.database.prepare(`INSERT INTO users(id,tenant_id,email,display_name,password_hash,status,created_at,updated_at) VALUES(?,?,?,'Other','hash','active',?,?)`).run(foreignUser, foreignTenant, 'other@example.test', AT, AT);
      const foreignSession = f.openSession(foreignUser, foreignTenant);

      let version = AT;
      if (operation === 'admin.users.update') {
        await f.adapter.execute(operation, withMatch(f.request({ displayName: 'Renamed' }, { id: f.memberId }), version));
        assert.equal(f.count('SELECT count(*) FROM sessions WHERE tenant_id=? AND user_id=? AND revoked_at IS NULL', f.tenantId, f.memberId), 2);
        version += 1;
      }

      const result = await f.adapter.execute(
        operation,
        withMatch(f.request(operation === 'admin.users.update' ? { status: 'suspended' } : null, { id: f.memberId }), version),
      );
      assert.equal(result.status, operation === 'admin.users.delete' ? 204 : undefined);

      const reason = operation === 'admin.users.update' ? 'admin_suspended' : 'admin_deprovisioned';
      for (const session of targetSessions) {
        assert.deepEqual(
          f.database.prepare('SELECT revoked_at,revoke_reason FROM sessions WHERE tenant_id=? AND id=?').get(f.tenantId, session.id),
          { revoked_at: AT, revoke_reason: reason },
        );
      }
      assert.deepEqual(
        f.database.prepare('SELECT revoked_at,revoke_reason FROM sessions WHERE tenant_id=? AND id=?').get(f.tenantId, priorRevoked.id),
        { revoked_at: AT - 10, revoke_reason: 'logout' },
      );
      assert.equal(f.database.prepare('SELECT revoked_at FROM sessions WHERE tenant_id=? AND id=?').pluck().get(f.tenantId, adminSession.id), null);
      assert.equal(f.database.prepare('SELECT revoked_at FROM sessions WHERE tenant_id=? AND id=?').pluck().get(foreignTenant, foreignSession.id), null);

      if (operation === 'admin.users.update') {
        await f.adapter.execute(operation, withMatch(f.request({ status: 'active' }, { id: f.memberId }), version + 1));
        assert.equal(f.count('SELECT count(*) FROM sessions WHERE tenant_id=? AND user_id=? AND revoked_at IS NOT NULL', f.tenantId, f.memberId), 3);
      }
    } finally {
      f.database.close();
    }
  });
}

test('reactivating a previously suspended account discards legacy keys and preserves newly issued keys on profile edits',async()=>{
  const f=fixture(),params={id:f.memberId};
  try{
    f.database.prepare("UPDATE users SET status='suspended' WHERE id=?").run(f.memberId);
    const old=f.key();
    await f.adapter.execute('admin.users.update',withMatch(f.request({status:'active'},params),AT));
    assert.equal(f.count('SELECT count(*) FROM gateway_keys'),0);
    assert.equal(f.events.find(e=>e.action==='identity.gateway_key_revoked')?.target.id,old);
    const current=f.key();
    await f.adapter.execute('admin.users.update',withMatch(f.request({status:'active',locale:'ja'},params),AT+1));
    assert.deepEqual(f.database.prepare('SELECT id FROM gateway_keys').pluck().all(),[current]);
  }finally{f.database.close()}
});

for (const operation of ['admin.users.update', 'admin.users.delete'] as const) {
  test(`${operation} rolls back session revocation when auditing fails`, async () => {
    const f = fixture(true);
    try {
      const target = [f.openSession(f.memberId), f.openSession(f.memberId)];
      const other = f.openSession(f.userId);
      const key=f.key();
      const request = withMatch(f.request(operation === 'admin.users.update' ? { status: 'suspended' } : null, { id: f.memberId }), AT);

      await assert.rejects(f.adapter.execute(operation, request), /forced audit failure/u);
      assert.equal(f.count('SELECT count(*) FROM gateway_keys WHERE id=?',key),1);
      assert.deepEqual(
        f.database.prepare('SELECT status,deleted_at FROM users WHERE tenant_id=? AND id=?').get(f.tenantId, f.memberId),
        { status: 'active', deleted_at: null },
      );
      for (const session of target) {
        assert.deepEqual(
          f.database.prepare('SELECT revoked_at,revoke_reason FROM sessions WHERE tenant_id=? AND id=?').get(f.tenantId, session.id),
          { revoked_at: null, revoke_reason: null },
        );
      }

      f.allowAudit();
      await f.adapter.execute(operation, request);
      assert.equal(f.count('SELECT count(*) FROM gateway_keys WHERE id=?',key),0);
      const reason = operation === 'admin.users.update' ? 'admin_suspended' : 'admin_deprovisioned';
      for (const session of target) {
        assert.deepEqual(
          f.database.prepare('SELECT revoked_at,revoke_reason FROM sessions WHERE tenant_id=? AND id=?').get(f.tenantId, session.id),
          { revoked_at: AT, revoke_reason: reason },
        );
      }
      assert.equal(f.database.prepare('SELECT revoked_at FROM sessions WHERE tenant_id=? AND id=?').pluck().get(f.tenantId, other.id), null);
    } finally {
      f.database.close();
    }
  });
}
