import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import Database from 'better-sqlite3';
import { forTenant } from '../../lib/db.js';
import { encryptSecret, generateTotpSecret, totp } from '../../lib/identity/mfa.js';
import { issueCredentialLinkInTransaction } from '../../lib/identity/credential-links.js';
import { hashPassword } from '../../lib/identity/password.js';
import { authorizeAccess, createSession } from '../../lib/identity/sessions.js';
import { runMigrations } from '../../lib/migrations/index.js';
import type { RouteRequest } from '../../routes/types.js';
import type { TenantId } from '../../shared/types.js';
import { createIdentityService, type IdentityAuditInput } from './service.js';
import { IdentityError } from '../../lib/identity/types.js';

const jwtSecret = 'j'.repeat(32);
const encryptionKey = { id: 'test', key: Buffer.alloc(32, 1) };
const currentPassword = 'current password';
const newPassword = 'replacement password';

async function fixture(mfa = false, failAuditAction: string | null = null) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  const now = Date.now();
  let time = now;
  const tenantId = randomUUID() as TenantId;
  const userId = randomUUID();
  const roleId = randomUUID();
  const events: IdentityAuditInput[] = [];
  const passwordHash = await hashPassword(currentPassword);
  db.prepare("INSERT INTO tenants(id,slug,name,status,created_at,updated_at) VALUES(?,?,?,'active',?,?)")
    .run(tenantId, tenantId, 'Synthetic', now, now);
  db.prepare("INSERT INTO users(id,tenant_id,email,display_name,password_hash,status,email_verified_at,created_at,updated_at) VALUES(?,?,?,'A',?,'active',?,?,?)")
    .run(userId, tenantId, 'user-a@example.test', passwordHash, now, now, now);
  db.prepare("INSERT INTO roles(id,tenant_id,key,name,is_system,created_at) VALUES(?,?,'member','Member',1,?)")
    .run(roleId, tenantId, now);
  db.prepare('INSERT INTO user_roles(tenant_id,user_id,role_id,created_at) VALUES(?,?,?,?)')
    .run(tenantId, userId, roleId, now);

  const open = (method: 'password' | 'mfa') => createSession(db, {
    userId,
    tenantId,
    sessionId: randomUUID(),
    role: 'member',
    authMethods: ['password'],
    mfa: method === 'mfa',
    sessionVersion: 1,
    authMethod: method,
    jwtSecret,
    now,
  });
  const a = open(mfa ? 'mfa' : 'password');
  const b = open('password');
  const priorRevoked = open('password');
  db.prepare('UPDATE sessions SET revoked_at=?,revoke_reason=? WHERE tenant_id=? AND id=?')
    .run(now - 1000, 'logout', tenantId, priorRevoked.id);

  const identity = createIdentityService({
    database: db,
    jwtSecret,
    appOrigin: 'https://app.test',
    encryptionKey,
    recoveryPepper: 'pepper',
    now: () => time,
    audit: {
      append(input) {
        if (failAuditAction && input.action === failAuditAction) throw new Error('audit unavailable');
        events.push(input);
      },
    },
  });

  const privateRequest = (body: unknown): RouteRequest => ({
    tenant: {
      principal: { tenantId, userId, membershipId: userId, sessionId: a.id, roles: ['member'], permissions: new Set() },
      db: forTenant({ tenantId }),
      requestId: 'test',
      now: new Date(now),
    },
    requestId: 'test',
    params: {},
    query: {},
    headers: new Headers(),
    body,
    rawBody: null,
  });
  const publicRequest = (body: unknown): RouteRequest => ({
    tenant: null,
    requestId: 'test',
    params: {},
    query: {},
    headers: new Headers(),
    body,
    rawBody: null,
  });
  const refreshRequest = (token: string): RouteRequest => ({
    tenant: null,
    requestId: 'test',
    params: {},
    query: {},
    headers: new Headers({ cookie: `__Host-refresh=${encodeURIComponent(token)}` }),
    body: {},
    rawBody: null,
  });
  const enableMfa = () => {
    const secret = generateTotpSecret();
    const sealed = encryptSecret(secret, encryptionKey);
    db.prepare('UPDATE users SET totp_secret_ciphertext=?,totp_enabled_at=? WHERE tenant_id=? AND id=?')
      .run(`${sealed.keyId}:${sealed.ciphertext}`, now, tenantId, userId);
    return secret;
  };
  const sessions = () => db.prepare('SELECT id,revoked_at,revoke_reason FROM sessions WHERE tenant_id=? AND user_id=? ORDER BY id').all(tenantId, userId);

  const keys=()=>db.prepare('SELECT id FROM gateway_keys WHERE tenant_id=? AND user_id=? ORDER BY id').pluck().all(tenantId,userId);
  const issueKeys=()=>{
    for(const grant of ['first','second'])db.prepare('INSERT INTO gateway_keys VALUES(?,?,?,?,?,?)').run(randomUUID(),tenantId,userId,grant,randomUUID(),now);
    return keys();
  };
  const advance = (ms: number) => { time += ms; };
  const login = () => identity.execute('auth.login', publicRequest({ email: 'user-a@example.test', password: currentPassword }));
  const change = () => identity.execute('auth.passwordChange', privateRequest({ currentPassword, newPassword }));
  const reset = () => {
    const { token } = db.transaction(() => issueCredentialLinkInTransaction(db, {
      tenantId, userId, purpose: 'reset', issuedByUserId: userId, lifetimeMs: 60_000, appOrigin: 'https://app.test', now,
    })).immediate();
    return identity.execute('auth.passwordReset', publicRequest({ token, password: newPassword }));
  };
  const expire = (id: string, at = now) => db.prepare('UPDATE sessions SET created_at=?,expires_at=? WHERE id=?').run(now - 1000, at, id);
  const revoke = () => db.prepare("UPDATE sessions SET revoked_at=?,revoke_reason='logout' WHERE id=?").run(now, a.id);
  return { advance, login, change, reset, revoke, expire, db, now, tenantId, userId, a, b, priorRevoked, identity, events, privateRequest, publicRequest, refreshRequest, enableMfa, sessions, keys, issueKeys };
}

for (const item of [
  { name: 'password change', operation: 'auth.passwordChange', reason: 'password_changed', action: 'auth.password_changed' },
  { name: 'MFA enrollment', operation: 'identity.mfaVerify', reason: 'mfa_enrolled', action: 'auth.mfa_enabled' },
  { name: 'MFA replacement', operation: 'identity.mfaVerify', reason: 'mfa_enrolled', action: 'auth.mfa_enabled' },
  { name: 'MFA removal', operation: 'identity.mfaDelete', reason: 'mfa_disabled', action: 'auth.mfa_disabled' },
] as const) {
  test(`${item.name} revokes other sessions but keeps the current session`, async () => {
    const f = await fixture(item.operation === 'identity.mfaDelete' || item.name === 'MFA replacement');
    try {
      const keys=f.issueKeys();
      let body: unknown = { currentPassword, newPassword };
      if (item.operation === 'identity.mfaVerify') {
        if (item.name === 'MFA replacement') f.enableMfa();
        const setup = await f.identity.execute('identity.mfaSetup', f.privateRequest({}));
        body = { code: totp((setup!.body as { secret: string }).secret, f.now) };
      } else if (item.operation === 'identity.mfaDelete') {
        f.enableMfa();
        body = {};
      }
      assert.equal(authorizeAccess(f.db, f.b.accessToken, jwtSecret).sid, f.b.id);
      assert.deepEqual(f.keys(),keys);
      const result = await f.identity.execute(item.operation, f.privateRequest(body));
      if(item.operation!=='auth.passwordChange'){
        assert.deepEqual(f.keys(),[]);
        const revoked=f.events.filter(e=>e.action==='auth.gateway_key_revoked');
        assert.deepEqual(revoked.map(e=>e.targetId).sort(),keys);
        for(const event of revoked){
          assert.equal(event.actorUserId,f.userId);
          assert.equal(event.actorSessionId,f.a.id);
          assert.deepEqual(event.metadata,{reason:item.reason});
        }
      }
      assert.throws(() => authorizeAccess(f.db, f.b.accessToken, jwtSecret), /revoked or expired/u, 'the other access token must be refused');
      assert.deepEqual(
        f.db.prepare('SELECT revoked_at,revoke_reason FROM sessions WHERE tenant_id=? AND id=?').get(f.tenantId, f.b.id),
        { revoked_at: f.now, revoke_reason: item.reason },
      );
      assert.deepEqual(
        f.db.prepare('SELECT revoked_at,revoke_reason FROM sessions WHERE tenant_id=? AND id=?').get(f.tenantId, f.priorRevoked.id),
        { revoked_at: f.now - 1000, revoke_reason: 'logout' },
        'already-revoked sessions must keep their original revocation reason',
      );
      await assert.rejects(f.identity.execute('auth.refresh', f.refreshRequest(f.b.refreshToken)), /session has expired/iu);
      assert.equal(authorizeAccess(f.db, f.a.accessToken, jwtSecret).sid, f.a.id);
      assert.ok((await f.identity.execute('auth.refresh', f.refreshRequest(f.a.refreshToken)))?.headers?.['Set-Cookie']);
      assert.deepEqual(f.events.find(event => event.action === item.action)?.metadata, { sessionsRevoked: 1 });
      if (item.operation === 'auth.passwordChange') assert.deepEqual(result?.body, { changed: true, sessionsRevoked: 1 });
      if (item.operation === 'identity.mfaDelete') assert.equal(result?.status, 204);
    } finally {
      f.db.close();
    }
  });
}

test('wrong password and TOTP code leave credentials and sessions unchanged', async () => {
  const f = await fixture();
  try {
    const before = f.sessions(),keys=f.issueKeys();
    const userBefore = f.db.prepare('SELECT password_hash,totp_enabled_at FROM users WHERE tenant_id=? AND id=?').get(f.tenantId, f.userId);
    await assert.rejects(
      f.identity.execute('auth.passwordChange', f.privateRequest({ currentPassword: 'incorrect password', newPassword })),
      /Current password is invalid/u,
    );
    const setup = await f.identity.execute('identity.mfaSetup', f.privateRequest({}));
    assert.ok(setup?.body);
    const enrollmentBefore = f.db.prepare('SELECT * FROM mfa_enrollments WHERE tenant_id=? AND user_id=?').get(f.tenantId, f.userId);
    for (const wrongCode of ['not-a-totp', 'AAAA-BBBB']) {
      await assert.rejects(f.identity.execute('identity.mfaVerify', f.privateRequest({ code: wrongCode })), /Invalid MFA code/u);
    }
    assert.deepEqual(f.db.prepare('SELECT * FROM mfa_enrollments WHERE tenant_id=? AND user_id=?').get(f.tenantId, f.userId), enrollmentBefore);
    assert.deepEqual(f.db.prepare('SELECT password_hash,totp_enabled_at FROM users WHERE tenant_id=? AND id=?').get(f.tenantId, f.userId), userBefore);
    assert.deepEqual(f.sessions(), before);
    assert.deepEqual(f.keys(),keys);
    assert.equal(authorizeAccess(f.db, f.a.accessToken, jwtSecret).sid, f.a.id);
    assert.equal(authorizeAccess(f.db, f.b.accessToken, jwtSecret).sid, f.b.id);
  } finally {
    f.db.close();
  }
});

test('MFA removal rolls back session revocation if auditing fails', async () => {
  const f = await fixture(true, 'auth.mfa_disabled');
  try {
    f.enableMfa();
    const before = f.sessions(),keys=f.issueKeys();
    const userBefore = f.db.prepare('SELECT totp_secret_ciphertext,totp_enabled_at FROM users WHERE tenant_id=? AND id=?').get(f.tenantId, f.userId);
    await assert.rejects(f.identity.execute('identity.mfaDelete', f.privateRequest({})), /audit unavailable/u);
    assert.deepEqual(f.keys(),keys);
    assert.deepEqual(f.sessions(), before);
    assert.deepEqual(f.db.prepare('SELECT totp_secret_ciphertext,totp_enabled_at FROM users WHERE tenant_id=? AND id=?').get(f.tenantId, f.userId), userBefore);
    assert.equal(authorizeAccess(f.db, f.b.accessToken, jwtSecret).sid, f.b.id);
  } finally {
    f.db.close();
  }
});

test('a second password change verified against the same current password is refused', async () => {
  const f = await fixture();
  try {
    const firstReplacement = 'first replacement password';
    const secondReplacement = 'second replacement password';
    const results = await Promise.allSettled([
      f.identity.execute('auth.passwordChange', f.privateRequest({ currentPassword, newPassword: firstReplacement })),
      f.identity.execute('auth.passwordChange', f.privateRequest({ currentPassword, newPassword: secondReplacement })),
    ]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    assert.equal(rejected.length, 1);
    assert.match((rejected[0]!.reason as Error).message, /Current password is invalid/u);
    assert.equal((rejected[0]!.reason as { code?: unknown }).code, 'INVALID_CREDENTIALS');

    const winner = results[0]!.status === 'fulfilled' ? firstReplacement : secondReplacement;
    const loser = results[0]!.status === 'fulfilled' ? secondReplacement : firstReplacement;
    assert.equal(f.events.filter(event => event.action === 'auth.password_changed').length, 1);
    const login = await f.identity.execute('auth.login', f.publicRequest({ email: 'user-a@example.test', password: winner }));
    assert.match(login?.headers?.['Set-Cookie'] ?? '', /__Host-session=/u);
    await assert.rejects(
      f.identity.execute('auth.login', f.publicRequest({ email: 'user-a@example.test', password: loser })),
      /Invalid email or password/u,
    );
    await assert.rejects(
      f.identity.execute('auth.login', f.publicRequest({ email: 'user-a@example.test', password: currentPassword })),
      /Invalid email or password/u,
    );
    assert.deepEqual(
      f.db.prepare('SELECT revoked_at,revoke_reason FROM sessions WHERE tenant_id=? AND id=?').get(f.tenantId, f.b.id),
      { revoked_at: f.now, revoke_reason: 'password_changed' },
    );
    assert.equal(authorizeAccess(f.db, f.a.accessToken, jwtSecret).sid, f.a.id);
  } finally {
    f.db.close();
  }
});

test('a password replaced during verification cannot issue a session or MFA challenge', async t => {
  const f = await fixture();
  t.after(() => f.db.close());
  const before = f.sessions();
  const original = f.db.prepare('SELECT password_hash FROM users').pluck().get();
  const hash = await hashPassword(newPassword);
  for (const mfa of [false, true]) {
    if (mfa) f.enableMfa();
    const pending = f.login();
    f.db.prepare('UPDATE users SET password_hash=?').run(hash);
    await assert.rejects(pending, { code: 'INVALID_CREDENTIALS' });
    assert.deepEqual(f.sessions(), before);
    assert.equal(f.db.prepare('SELECT COUNT(*) FROM mfa_login_challenges').pluck().get(), 0);
    f.db.prepare('UPDATE users SET password_hash=?').run(original);
  }
  assert.deepEqual(f.events, []);
});

test('sign-in applies MFA enabled while the password is being verified', async t => {
  const f = await fixture();
  t.after(() => f.db.close());
  const before = f.sessions(), pending = f.login();
  const secret = f.enableMfa();
  const result = await pending;
  const challenge = result?.body as { mfaRequired: boolean; mfaTicket: string };
  assert.equal(challenge.mfaRequired, true);
  assert.ok(!result?.headers?.['Set-Cookie']);
  f.db.exec("UPDATE tenants SET status='suspended'");
  await assert.rejects(f.identity.execute('auth.login', f.publicRequest({
    mfaTicket: challenge.mfaTicket, code: totp(secret, f.now),
  })), { code: 'MFA_INVALID' });
  assert.deepEqual(f.sessions(), before);
});

test('a failed sign-in audit rolls back the session and last login time', async t => {
  const f = await fixture(false, 'auth.login_succeeded');
  t.after(() => f.db.close());
  const before = f.sessions();
  await assert.rejects(f.login(), /audit unavailable/u);
  assert.deepEqual(f.sessions(), before);
  assert.equal(f.db.prepare('SELECT last_login_at FROM users').pluck().get(), null);
});

test('revoking the initiating session during password verification stops the change', async t => {
  const f = await fixture();
  t.after(() => f.db.close());
  const stored = f.db.prepare('SELECT password_hash FROM users').pluck().get();
  const pending = f.change();
  f.revoke();
  const before = f.sessions();
  await assert.rejects(pending, { code: 'UNAUTHENTICATED' });
  assert.ok(f.db.prepare('SELECT password_hash FROM users').pluck().get() === stored);
  assert.deepEqual(f.sessions(), before);
  assert.deepEqual(f.events, []);
});

for (const operation of ['identity.mfaSetup', 'identity.mfaVerify', 'identity.mfaDelete', 'identity.revokeOthers']) {
  test(`${operation} requires a live session and an active user and tenant`, async t => {
    const f = await fixture(true);
    t.after(() => f.db.close());
    if (operation === 'identity.mfaDelete') f.enableMfa();
    const setup = operation === 'identity.mfaVerify' && await f.identity.execute('identity.mfaSetup', f.privateRequest({}));
    const body = setup ? { code: totp((setup.body as { secret: string }).secret, f.now) } : {};
    const count = () => f.db.prepare('SELECT COUNT(*) FROM mfa_enrollments').pluck().get();
    const initial = count();
    const refuse = async () => {
      const before = f.sessions();
      await assert.rejects(f.identity.execute(operation, f.privateRequest(body)), { code: 'UNAUTHENTICATED' });
      assert.equal(count(), initial);
      assert.deepEqual(f.sessions(), before);
      assert.deepEqual(f.events, []);
    };
    f.db.exec("UPDATE users SET status='suspended'");
    await refuse();
    f.db.exec("UPDATE users SET status='active'; UPDATE tenants SET status='suspended'");
    await refuse();
    f.db.exec("UPDATE tenants SET status='active'");
    f.revoke();
    await refuse();
  });
}

for (const action of ['change', 'reset'] as const) {
  test(`password ${action} invalidates outstanding MFA sign-in challenges`, async t => {
    const f = await fixture();
    t.after(() => f.db.close());
    const secret = f.enableMfa();
    const { mfaTicket } = (await f.login())?.body as { mfaTicket: string };
    assert.ok(mfaTicket);
    await f[action]();
    const before = f.sessions();
    await assert.rejects(f.identity.execute('auth.login', f.publicRequest({ mfaTicket, code: totp(secret, f.now) })),
      { code: 'MFA_INVALID' });
    assert.equal(f.db.prepare('SELECT COUNT(*) FROM mfa_login_challenges').pluck().get(), 0);
    assert.deepEqual(f.sessions(), before);
  });
}

test('revoking one session rechecks the caller and commits with its audit record', async t => {
  const f = await fixture(false, 'auth.session_revoked');
  t.after(() => f.db.close());
  const target = (request: RouteRequest): RouteRequest => ({ ...request, params: { id: f.b.id } });
  const before = f.sessions();
  await assert.rejects(f.identity.execute('identity.revokeSession', target(f.privateRequest(undefined))), /audit unavailable/u);
  assert.deepEqual(f.sessions(), before);
  const base = target(f.privateRequest(undefined));
  let checks = 0;
  const lost: RouteRequest = { ...base, tenant: { ...base.tenant!, reauthorize() { checks++; assert.equal(f.db.inTransaction, true); throw new IdentityError('UNAUTHENTICATED', 'Authentication required'); } } };
  await assert.rejects(f.identity.execute('identity.revokeSession', lost), { code: 'UNAUTHENTICATED' });
  assert.equal(checks, 1);
  assert.deepEqual(f.sessions(), before);
});

test('updating the profile rechecks the caller inside its write transaction', async t => {
  const f = await fixture();
  t.after(() => f.db.close());
  const name = () => f.db.prepare('SELECT display_name,updated_at FROM users WHERE tenant_id=? AND id=?').get(f.tenantId, f.userId);
  const base = f.privateRequest({ displayName: 'Renamed' });
  const before = name();
  for (const code of ['UNAUTHENTICATED', 'FORBIDDEN'] as const) {
    let checks = 0;
    const lost: RouteRequest = { ...base, tenant: { ...base.tenant!, reauthorize() { checks++; assert.equal(f.db.inTransaction, true); throw new IdentityError(code, 'Refused'); } } };
    await assert.rejects(f.identity.execute('identity.updateMe', lost), { code });
    assert.equal(checks, 1);
    assert.deepEqual(name(), before);
  }
  let checks = 0;
  const live: RouteRequest = { ...base, tenant: { ...base.tenant!, reauthorize() { checks++; assert.equal(f.db.inTransaction, true); } } };
  f.advance(500);
  assert.deepEqual((await f.identity.execute('identity.updateMe', live))?.body, { id: f.userId, displayName: 'Renamed' });
  assert.equal(checks, 1);
  assert.deepEqual(name(), { display_name: 'Renamed', updated_at: f.now + 500 });
});

test('signing out other sessions rolls back all revocations if auditing fails', async t => {
  const f = await fixture(false, 'auth.sessions_revoked');
  t.after(() => f.db.close());
  const before = f.sessions();
  await assert.rejects(f.identity.execute('identity.revokeOthers', f.privateRequest({})), /audit unavailable/u);
  assert.deepEqual(f.sessions(), before);
});

test('password change uses the commit time to revoke and count other live sessions', async t => {
  const f = await fixture();
  t.after(() => f.db.close());
  f.db.prepare('UPDATE sessions SET revoked_at=NULL,revoke_reason=NULL WHERE id=?').run(f.priorRevoked.id);
  f.expire(f.priorRevoked.id, f.now + 500);
  const pending = f.change();
  f.advance(500);
  assert.deepEqual((await pending)?.body, { changed: true, sessionsRevoked: 1 });
  const revokedAt = f.db.prepare('SELECT revoked_at FROM sessions WHERE id=?').pluck();
  assert.equal(revokedAt.get(f.b.id), f.now + 500);
  assert.equal(revokedAt.get(f.priorRevoked.id), null);
});

test('sign-out and password reset leave expired sessions out of revocation counts', async t => {
  const f = await fixture();
  t.after(() => f.db.close());
  f.expire(f.b.id);
  assert.deepEqual((await f.identity.execute('identity.revokeOthers', f.privateRequest({})))?.body, { revoked: 0 });
  await f.reset();
  assert.deepEqual(f.events.map(event => event.metadata), [{ count: 0 }, { purpose: 'reset', sessionsRevoked: 1 }]);
  assert.equal(f.db.prepare('SELECT revoked_at FROM sessions WHERE id=?').pluck().get(f.b.id), null);
});
