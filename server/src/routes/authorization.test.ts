import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Hono } from 'hono';
import { config } from '../config.js';
import { audit, principal, resolvePrincipal, services, sessionActive } from '../integration-services.js';
import { db, forTenant } from '../lib/db.js';
import { handleRequestError } from '../lib/http/index.js';
import { createSession, revokeSession } from '../lib/identity/sessions.js';
import { apiV1Authentication } from '../lib/middleware/api-boundary.js';
import { requestSizeLimit } from '../lib/middleware/body-limit.js';
import type { TenantId } from '../shared/types.js';
import { provisionTestTenant } from '../test/tenant-fixture.js';
import { mountGateway } from './gateway.js';
import { createV1Routes, type RouteEnv } from './index.js';

function fixture() {
  const now = Date.now();
  const tenant = provisionTestTenant(db, { name: 'Team', email: randomUUID(), now, configured: false });
  const tenantId = tenant.tenantId as TenantId, userId = tenant.ownerUserId, member = randomUUID();
  const role = (key: string) => db.prepare('SELECT id FROM roles WHERE tenant_id=? AND key=?').pluck().get(tenantId, key);
  db.prepare(`INSERT INTO users(id,tenant_id,email,display_name,password_hash,status,email_verified_at,created_at,updated_at)
    VALUES(?,?,?,'Member',?,'active',?,?,?)`).run(member, tenantId, randomUUID(), randomUUID(), now, now, now);
  db.prepare('INSERT INTO user_roles(tenant_id,user_id,role_id,created_at) VALUES(?,?,?,?)').run(tenantId, member, role('member'), now);
  const session = createSession(db, { tenantId, userId, role: 'owner', sessionId: randomUUID(), authMethods: ['password'],
    authMethod: 'password', mfa: true, sessionVersion: 1, jwtSecret: config.jwtSecret });
  const headers = { Cookie: '__Host-session=' + session.accessToken, 'Idempotency-Key': randomUUID(), 'If-Match': '"' + now + '"' };
  const app = new Hono<RouteEnv>();
  let resolutions = 0;
  app.use('*', async (c, next) => { c.set('requestId', randomUUID()); await next(); });
  app.use('/api/*', requestSizeLimit());
  app.use('/api/v1/*', apiV1Authentication({
    resolvePrincipal(cookie) { resolutions++; return resolvePrincipal(cookie); },
    tenantDatabase: id => forTenant({ tenantId: id }),
  }));
  mountGateway(app, { db, audit, principal, sessionActive, chat: services.chat, files: services, forTenant,
    config: { adminTenants: [tenantId], grants: [{ id: 'sdk', tenantId, userId, models: ['m'], modules: ['chat','files'], monitor: false }] } });
  app.route('/api/v1', createV1Routes(services));
  app.onError(handleRequestError);

  async function send(method: string, path: string, input: unknown, between: () => void) {
    const bytes = new TextEncoder().encode(JSON.stringify(input));
    const split = Math.floor(bytes.length / 2);
    let started = false, changed = false;
    // With no prefetch, the second pull happens only after the handler consumes the first chunk.
    const body = new ReadableStream<Uint8Array>({ pull(controller) {
      if (!started) {
        started = true;
        controller.enqueue(bytes.slice(0, split));
        return;
      }
      assert.equal(resolutions, 1);
      assert.equal(db.inTransaction, false);
      between();
      changed = true;
      controller.enqueue(bytes.slice(split));
      controller.close();
    } }, { highWaterMark: 0 });
    const init = { method, body, duplex: 'half' as const, headers: { ...headers,
      'Content-Type': 'application/json', 'Content-Length': String(bytes.length) } };
    const response = await app.request('/api/v1' + path, init);
    assert.ok(changed);
    return response;
  }
  const demote = (key = 'member') => db.prepare('UPDATE user_roles SET role_id=? WHERE tenant_id=? AND user_id=?').run(role(key), tenantId, userId);
  const revoke = () => assert.ok(revokeSession(db, tenantId, session.id, 'logout'));
  const memberRole = () => db.prepare('SELECT r.key FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.tenant_id=? AND ur.user_id=?').pluck().get(tenantId, member);
  const snapshot = () => ({
    role: memberRole(),
    version: db.prepare('SELECT updated_at FROM users WHERE id=?').pluck().get(member),
    providers: db.prepare('SELECT credential_source,updated_at,credential_ciphertext IS NULL AS empty FROM provider_config WHERE tenant_id=? ORDER BY id').all(tenantId),
    counts: Object.fromEntries(['credential_links', 'gateway_keys', 'gateway_settings', 'audit_events', 'idempotency_records', 'audit_exports', 'project_files']
      .map(table => [table, db.prepare('SELECT COUNT(*) FROM ' + table + ' WHERE tenant_id=?').pluck().get(tenantId)])),
  });
  return { app, headers, tenantId, send, memberRole, member, revoke, demote, snapshot, resolutions: () => resolutions };
}

type Fixture = ReturnType<typeof fixture>;
const writes: [string, number, (f: Fixture) => Promise<Response>][] = [
  ['user role', 403, f => f.send('PATCH', '/admin/users/' + f.member, { role: 'admin' }, f.demote)],
  ['compliance assignment', 403, f => f.send('PATCH', '/admin/users/' + f.member, { role: 'compliance' }, () => f.demote('admin'))],
  ['credential link', 401, f => f.send('POST', '/admin/users/' + f.member + '/credential-link', { deliver: false }, f.revoke)],
  ['provider credential', 403, f => f.send('PUT', '/admin/providers/openai/credential', { apiKey: randomUUID() }, f.demote)],
  ['gateway settings', 401, f => f.send('PUT', '/gateway/admin', { revision: 0, grants: [], upstreams: [] }, f.revoke)],
  ['gateway key', 401, f => f.send('POST', '/gateway/keys', { grant: 'sdk' }, f.revoke)],
  ['chat run', 401, f => f.send('POST', '/chat/runs', { content: 'Hello', clientRequestId: randomUUID() }, f.revoke)],
];
for (const [route, status, write] of writes) {
  test(`${route} refuses lost authority between body chunks without writing or auditing`, async () => {
    const f = fixture(), before = f.snapshot();
    const response = await write(f);
    assert.equal(response.status, status);
    assert.equal((await response.json() as { error: { code: string } }).error.code, status === 403 ? 'FORBIDDEN' : 'UNAUTHENTICATED');
    assert.deepEqual(f.snapshot(), before);
  });
}

test('a live owner can change a role and a bodyless read authenticates just once', async () => {
  const f = fixture();
  const response = await f.send('PATCH', '/admin/users/' + f.member, { role: 'admin' }, () => {});
  assert.equal(response.status, 200);
  assert.equal(f.memberRole(), 'admin');
  const before = f.resolutions();
  assert.equal((await f.app.request('/api/v1/auth/me', { headers: f.headers })).status, 200);
  assert.equal(f.resolutions(), before + 1);
  assert.equal((await f.app.request('/api/v1/gateway/keys')).status, 403);
  assert.equal((await f.app.request('/api/v1/gateway/admin')).status, 403);
});

for (const path of ['files', 'chat/completions']) {
  test(`gateway ${path} refuses a key revoked while the body is being read`, async () => {
    const f = fixture();
    const issued = await f.app.request('/api/v1/gateway/keys', {
      method: 'POST', headers: f.headers, body: JSON.stringify({ grant: 'sdk' }),
    });
    assert.equal(issued.status, 201);
    const { id, token } = await issued.json() as { id: string; token: string };
    const data = new FormData();
    data.set('file', new File(['content'], 'document.txt'));
    const source = new Response(path === 'files' ? data : JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'Hello' }] }));
    const bytes = new Uint8Array(await source.arrayBuffer());
    let started = false, revoked = false;
    const body = new ReadableStream<Uint8Array>({ pull(controller) {
      if (!started) {
        started = true;
        controller.enqueue(bytes.slice(0, 1));
        return;
      }
      revoked = db.prepare('DELETE FROM gateway_keys WHERE tenant_id=? AND id=?').run(f.tenantId, id).changes === 1;
      controller.enqueue(bytes.slice(1));
      controller.close();
    } }, { highWaterMark: 0 });
    const init = { method: 'POST', body, duplex: 'half' as const, headers: {
      Authorization: 'Bearer ' + token, 'Content-Length': String(bytes.length), 'Content-Type': source.headers.get('Content-Type')!,
    } };
    const before = f.snapshot();
    const response = await f.app.request('/api/gateway/v1/' + path, init);
    assert.ok(revoked);
    assert.equal(response.status, 401);
    const after = f.snapshot();
    assert.deepEqual(after, { ...before, counts: { ...before.counts, gateway_keys: 0 } });
  });
}
