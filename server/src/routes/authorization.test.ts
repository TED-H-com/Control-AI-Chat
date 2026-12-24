import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { Hono } from 'hono';
import { config } from '../config.js';
import { audit, currentPrincipal, principal, resolvePrincipal, services, sessionActive } from '../integration-services.js';
import { db, forTenant } from '../lib/db.js';
import { handleRequestError, requireAuth, type AppVariables } from '../lib/http/index.js';
import { createSession, revokeSession } from '../lib/identity/sessions.js';
import { apiV1Authentication } from '../lib/middleware/api-boundary.js';
import { requestSizeLimit } from '../lib/middleware/body-limit.js';
import type { RequestPrincipal } from '../shared/api.js';
import type { TenantId } from '../shared/types.js';
import { provisionTestTenant } from '../test/tenant-fixture.js';
import { mountGateway } from './gateway.js';
import { refreshTenant } from './http.js';
import { createV1Routes, type RouteEnv } from './index.js';

process.env.AI_GATEWAY_KEY_AUTHZ = 'authorization-upstream-fixture';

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
  const memberSession = createSession(db, { tenantId, userId: member, role: 'member', sessionId: randomUUID(), authMethods: ['password'],
    authMethod: 'password', mfa: true, sessionVersion: 1, jwtSecret: config.jwtSecret });
  const headers = { Cookie: '__Host-session=' + session.accessToken, 'Idempotency-Key': randomUUID(), 'If-Match': '"' + now + '"' };
  const model = db.prepare("SELECT id FROM model_catalog WHERE tenant_id=? AND provider_key='openai' AND enabled=1 ORDER BY id LIMIT 1").pluck().get(tenantId) as string;
  const upstream = { id: 'AUTHZ', tenantId, provider: 'openai' as const, quota: 100, priority: 1 };
  const app = new Hono<RouteEnv>();
  let resolutions = 0, principalCalls = 0;
  // Test hooks: one runs after browser authentication and before the gateway browser routes, the
  // other on each live grant lookup of the program-key routes.
  const hooks: { authenticated?: () => void; principal?: (call: number) => void; resolve?: () => void } = {};
  app.use('*', async (c, next) => { c.set('requestId', randomUUID()); await next(); });
  app.use('/api/*', requestSizeLimit());
  app.use('/api/v1/*', apiV1Authentication({
    resolvePrincipal(cookie) { resolutions++; hooks.resolve?.(); return resolvePrincipal(cookie); },
    currentPrincipal(resolved) { resolutions++; hooks.resolve?.(); return currentPrincipal(resolved); },
    tenantDatabase: id => forTenant({ tenantId: id }),
  }));
  app.use('/api/v1/gateway/*', async (_c, next) => { hooks.authenticated?.(); await next(); });
  mountGateway(app, { db, audit, sessionActive, chat: services.chat, files: services, forTenant,
    principal(...args) { hooks.principal?.(++principalCalls); return principal(...args); },
    config: { adminTenants: [tenantId], grants: [{ id: 'sdk', tenantId, userId, models: [model], modules: ['chat','files'], monitor: false }], upstreams: [upstream] } });
  app.route('/api/v1', createV1Routes(services));
  app.onError(handleRequestError);

  async function send(method: string, path: string, input: unknown, between: () => void, as: Record<string, string> = {}) {
    const bytes = new TextEncoder().encode(JSON.stringify(input));
    const split = Math.floor(bytes.length / 2);
    let started = false, changed = false;
    const authenticated = resolutions;
    // With no prefetch, the second pull happens only after the handler consumes the first chunk.
    const body = new ReadableStream<Uint8Array>({ pull(controller) {
      if (!started) {
        started = true;
        controller.enqueue(bytes.slice(0, split));
        return;
      }
      assert.equal(resolutions, authenticated + 1);
      assert.equal(db.inTransaction, false);
      between();
      changed = true;
      controller.enqueue(bytes.slice(split));
      controller.close();
    } }, { highWaterMark: 0 });
    const init = { method, body, duplex: 'half' as const, headers: { ...headers, ...as,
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
  const owner = (method: string, path: string, input?: unknown) => app.request('/api/v1' + path, { method,
    headers: { ...headers, 'Idempotency-Key': randomUUID(), 'Content-Type': 'application/json' }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
  const project = (ownerId = userId) => {
    const id = randomUUID();
    db.prepare("INSERT INTO projects(tenant_id,id,owner_user_id,name,instructions,created_at,updated_at) VALUES(?,?,?,?,'',?,?)").run(tenantId, id, ownerId, 'Uploads ' + id, now, now);
    return id;
  };
  async function issueKey() {
    const issued = await owner('POST', '/gateway/keys', { grant: 'sdk' });
    assert.equal(issued.status, 201);
    return await issued.json() as { id: string; token: string };
  }
  async function configureProvider() {
    assert.equal((await owner('PUT', '/admin/providers/openai/credential', { apiKey: 'sk-authorization-fixture-' + randomUUID() })).status, 200);
  }
  // Saves a delegated policy with the program-key grant on the configured upstream, plus whatever
  // other grants the test supplies.
  const grant = (extra: Record<string, unknown> = {}) => ({ id: 'sdk', tenantId, userId, models: [model], modules: ['chat', 'files'], upstreams: ['AUTHZ'], monitor: false, ...extra });
  async function savePolicy(grants: unknown[]) {
    const revision = (db.prepare('SELECT revision FROM gateway_settings WHERE tenant_id=?').pluck().get(tenantId) as number | undefined) ?? 0;
    const saved = await owner('PUT', '/gateway/admin', { revision, grants, upstreams: [upstream] });
    assert.equal(saved.status, 200);
  }
  const uploadForm = (projectId?: string) => {
    const data = new FormData();
    data.set('file', new File(['Quarterly planning notes'], 'notes.txt', { type: 'text/plain' }));
    if (projectId) data.set('projectId', projectId);
    return new Response(data);
  };
  const chatRequest = (extra: Record<string, unknown> = {}) => new Response(JSON.stringify({ model, messages: [{ role: 'user', content: 'Hello' }], ...extra }),
    { headers: { 'Content-Type': 'application/json' } });
  // Sends a program-key request whose body arrives in two chunks, running `between` after the
  // handler has consumed the first one.
  async function gateway(path: string, token: string, source: Response, between: () => void | Promise<void> = () => {}) {
    const bytes = new Uint8Array(await source.arrayBuffer());
    let started = false, ran = false;
    const body = new ReadableStream<Uint8Array>({ async pull(controller) {
      if (!started) {
        started = true;
        controller.enqueue(bytes.slice(0, 1));
        return;
      }
      await between();
      ran = true;
      controller.enqueue(bytes.slice(1));
      controller.close();
    } }, { highWaterMark: 0 });
    const response = await app.request('/api/gateway/v1/' + path, { method: 'POST', body, duplex: 'half', headers: {
      Authorization: 'Bearer ' + token, 'Content-Length': String(bytes.length), 'Content-Type': source.headers.get('Content-Type')!,
    } } as RequestInit);
    assert.ok(ran);
    return response;
  }
  const withoutPermission = (permission: string, key = 'owner') => db.prepare('DELETE FROM role_permissions WHERE role_id=? AND permission_key=?').run(role(key), permission);
  return { app, headers, tenantId, userId, send, memberRole, member, memberSession, revoke, demote, snapshot, resolutions: () => resolutions, role,
    hooks, model, owner, project, issueKey, configureProvider, grant, savePolicy, uploadForm, chatRequest, gateway, withoutPermission, session };
}

// A provider stream for the default and pooled OpenAI paths.
const providerStream = async () => new Response('data: {"type":"response.output_text.delta","delta":"hi"}\n\ndata: {"type":"response.completed"}\n\n',
  { headers: { 'Content-Type': 'text/event-stream' } });

type Fixture = ReturnType<typeof fixture>;
const writes: [string, number, (f: Fixture) => Promise<Response>][] = [
  ['user role', 403, f => f.send('PATCH', '/admin/users/' + f.member, { role: 'admin' }, f.demote)],
  ['compliance assignment', 403, f => f.send('PATCH', '/admin/users/' + f.member, { role: 'compliance' }, () => f.demote('admin'))],
  ['credential link', 401, f => f.send('POST', '/admin/users/' + f.member + '/credential-link', { deliver: false }, f.revoke)],
  ['provider credential', 403, f => f.send('PUT', '/admin/providers/openai/credential', { apiKey: randomUUID() }, f.demote)],
  ['gateway settings', 401, f => f.send('PUT', '/gateway/admin', { revision: 0, grants: [], upstreams: [] }, f.revoke)],
  ['gateway key', 401, f => f.send('POST', '/gateway/keys', { grant: 'sdk' }, f.revoke)],
  ['chat run', 401, f => f.send('POST', '/chat/runs', { modelId: f.model, mode: 'single', content: 'Hello', clientRequestId: randomUUID() }, f.revoke)],
];
for (const [route, status, write] of writes) {
  test(`${route} refuses lost authority between body chunks without writing or auditing`, async t => {
    const f = fixture();
    if (route === 'chat run') {
      await f.configureProvider();
      t.mock.method(globalThis, 'fetch', providerStream);
      const control = await f.send('POST', '/chat/runs', { modelId: f.model, mode: 'single', content: 'Hello', clientRequestId: randomUUID() }, () => {},
        { 'Idempotency-Key': randomUUID() });
      assert.equal(control.status, 200);
      await control.text();
    }
    const before = f.snapshot();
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
  test(`gateway ${path} succeeds when unchanged and refuses a key revoked while the body is being read`, async t => {
    const f = fixture();
    await f.configureProvider();
    t.mock.method(globalThis, 'fetch', providerStream);
    const projectId = f.project();
    const source = () => path === 'files' ? f.uploadForm(projectId) : f.chatRequest();
    const control = await f.issueKey();
    const accepted = await f.gateway(path, control.token, source());
    assert.equal(accepted.status, path === 'files' ? 202 : 200);
    if (path === 'chat/completions') assert.equal((await accepted.json() as { choices: { message: { content: string } }[] }).choices[0]!.message.content, 'hi');
    const { id, token } = await f.issueKey();
    const before = f.snapshot();
    const response = await f.gateway(path, token, source(), () => {
      assert.equal(db.prepare('DELETE FROM gateway_keys WHERE tenant_id=? AND id=?').run(f.tenantId, id).changes, 1);
    });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: { message: 'Invalid key', type: 'gateway_error' } });
    const after = f.snapshot();
    assert.deepEqual(after, { ...before, counts: { ...before.counts, gateway_keys: before.counts.gateway_keys as number - 1 } });
  });

  test(`an unrelated gateway policy save does not fail an in-flight ${path} request`, async t => {
    const f = fixture();
    await f.configureProvider();
    const dispatch = t.mock.method(globalThis, 'fetch', providerStream);
    const other = { id: 'other', tenantId: f.tenantId, userId: f.member, models: [f.model], modules: ['chat'], upstreams: ['AUTHZ'] };
    await f.savePolicy([f.grant(), other]);
    const { token } = await f.issueKey();
    const projectId = f.project();
    let saved: Response | undefined;
    const response = await f.gateway(path, token, path === 'files' ? f.uploadForm(projectId) : f.chatRequest(), async () => {
      saved = await f.owner('PUT', '/gateway/admin', { revision: 1, grants: [f.grant(), { ...other, blocked: true }],
        upstreams: [{ id: 'AUTHZ', tenantId: f.tenantId, provider: 'openai', quota: 100, priority: 1 }] });
    });
    assert.equal(saved?.status, 200);
    assert.equal(db.prepare('SELECT revision FROM gateway_settings WHERE tenant_id=?').pluck().get(f.tenantId), 2);
    assert.equal(response.status, path === 'files' ? 202 : 200);
    if (path === 'chat/completions') assert.equal(dispatch.mock.callCount(), 1);
    else assert.equal(db.prepare('SELECT COUNT(*) FROM project_files WHERE tenant_id=? AND project_id=?').pluck().get(f.tenantId, projectId), 1);
  });

  test(`blocking the grant refuses an in-flight ${path} request with 403`, async t => {
    const f = fixture();
    await f.configureProvider();
    const dispatch = t.mock.method(globalThis, 'fetch', providerStream);
    await f.savePolicy([f.grant()]);
    const { token } = await f.issueKey();
    const projectId = f.project();
    const before = f.snapshot();
    const response = await f.gateway(path, token, path === 'files' ? f.uploadForm(projectId) : f.chatRequest(), () => {
      db.prepare("UPDATE gateway_settings SET revision=revision+1,policy=json_set(policy,'$.grants[0].blocked',json('true')) WHERE tenant_id=?").run(f.tenantId);
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: { message: 'Access denied', type: 'gateway_error' } });
    assert.equal(dispatch.mock.callCount(), 0);
    const after = f.snapshot();
    assert.deepEqual(after.counts, { ...before.counts, gateway_settings: 1 });
  });
  test(`gateway ${path} refuses a key holder who loses chat access while its write transaction is open`, async t => {
    const f = fixture();
    await f.configureProvider();
    const dispatch = t.mock.method(globalThis, 'fetch', providerStream);
    const projectId = f.project();
    const { token } = await f.issueKey();
    const before = f.snapshot();
    let changed = false;
    // Access goes at the first lookup made under the write lock: the file commit or the run claim.
    f.hooks.principal = () => { if (!changed && db.inTransaction) { changed = true; f.withoutPermission('chat.use'); } };
    const response = await f.gateway(path, token, path === 'files' ? f.uploadForm(projectId) : f.chatRequest());
    assert.ok(changed);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: { message: 'Invalid key', type: 'gateway_error' } });
    assert.equal(dispatch.mock.callCount(), 0);
    assert.deepEqual(f.snapshot().counts, before.counts);
  });
}

test('gateway file refusals answer in the gateway envelope', async () => {
  const f = fixture();
  const { token } = await f.issueKey();
  const missingProject = await f.gateway('files', token, f.uploadForm());
  assert.equal(missingProject.status, 422);
  assert.deepEqual(await missingProject.json(), { error: { message: 'projectId is required', type: 'gateway_error' } });
  assert.equal(missingProject.headers.get('X-API-Version'), null);
  f.withoutPermission('file.write');
  const projectId = f.project();
  const forbidden = await f.gateway('files', token, f.uploadForm(projectId));
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), { error: { message: 'Access denied', type: 'gateway_error' } });
  assert.equal(db.prepare('SELECT COUNT(*) FROM project_files WHERE tenant_id=?').pluck().get(f.tenantId), 0);
});

test('losing file:read during a chat completion with attachments answers 403, not 401', async t => {
  const f = fixture();
  await f.configureProvider();
  const dispatch = t.mock.method(globalThis, 'fetch', providerStream);
  const { token } = await f.issueKey();
  const uploaded = await f.gateway('files', token, f.uploadForm(f.project()));
  assert.equal(uploaded.status, 202);
  const { id: fileId } = await uploaded.json() as { id: string };
  // Lookups: key authentication, the recheck after the body read, then the chat route's own recheck.
  let calls = 0;
  f.hooks.principal = () => { if (++calls === 3) f.withoutPermission('file.read'); };
  const before = f.snapshot();
  const response = await f.gateway('chat/completions', token, f.chatRequest({ fileIds: [fileId] }));
  assert.ok(calls >= 3);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: { message: 'Access denied', type: 'gateway_error' } });
  assert.equal(dispatch.mock.callCount(), 0);
  assert.deepEqual(f.snapshot().counts, before.counts);
});

for (const [change, status, message] of [['revoked', 401, 'Invalid key'], ['without file:read', 403, 'Access denied']] as const) for (const stream of [false, true]) {
  test(`a ${stream ? 'streamed' : 'buffered'} chat completion whose key is ${change} after its run is created is refused before dispatch with ${status}`, async t => {
    const f = fixture();
    await f.configureProvider();
    const dispatch = t.mock.method(globalThis, 'fetch', providerStream);
    const { id, token } = await f.issueKey();
    const uploaded = await f.gateway('files', token, f.uploadForm(f.project()));
    assert.equal(uploaded.status, 202);
    const { id: fileId } = await uploaded.json() as { id: string };
    // The run claim is the lookup made under the write lock and the next one is the check before
    // dispatch. A hook runs after its own lookup has found the key, so a key deleted during the claim's
    // lookup is gone, with the claim committed, by the time of the dispatch check.
    let claimed = false, changed = false;
    f.hooks.principal = () => {
      if (changed) return;
      if (change === 'revoked' && db.inTransaction) {
        changed = true;
        db.prepare('DELETE FROM gateway_keys WHERE tenant_id=? AND id=?').run(f.tenantId, id);
      } else if (change !== 'revoked') {
        if (db.inTransaction) claimed = true;
        else if (claimed) { changed = true; f.withoutPermission('file.read'); }
      }
    };
    const response = await f.gateway('chat/completions', token, f.chatRequest({ fileIds: [fileId], ...(stream ? { stream: true } : {}) }));
    assert.ok(changed);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: { message, type: 'gateway_error' } });
    assert.equal(dispatch.mock.callCount(), 0);
  });
}

for (const [change, status, message] of [['loses its account access', 401, 'Invalid key'], ['loses file:read', 403, 'Access denied']] as const) for (const stream of [false, true]) {
  test(`a ${stream ? 'streamed' : 'buffered'} chat completion whose holder ${change} as its budget is reserved answers ${status}, not 502`, async t => {
    const f = fixture();
    await f.configureProvider();
    const dispatch = t.mock.method(globalThis, 'fetch', providerStream);
    const { token } = await f.issueKey();
    let fileIds: string[] | undefined;
    if (change === 'loses file:read') {
      const uploaded = await f.gateway('files', token, f.uploadForm(f.project()));
      assert.equal(uploaded.status, 202);
      fileIds = [(await uploaded.json() as { id: string }).id];
    }
    const reserve = services.chat.reserveBudget;
    let withdrawn = false;
    // Access is withdrawn after the run is created and its prompt checked, and the reservation then
    // fails for a reason of its own: no model is left for the holder, or the attachment changed.
    t.mock.method(services.chat, 'reserveBudget', function (this: unknown, ...args: Parameters<typeof reserve>) {
      withdrawn = true;
      if (fileIds) {
        f.withoutPermission('file.read');
        db.prepare("UPDATE project_files SET original_name='renamed.txt' WHERE tenant_id=? AND id=?").run(f.tenantId, fileIds[0]);
      } else {
        db.prepare('DELETE FROM user_roles WHERE tenant_id=? AND user_id=?').run(f.tenantId, f.userId);
        db.prepare('DELETE FROM group_members WHERE tenant_id=? AND user_id=?').run(f.tenantId, f.userId);
      }
      return reserve.apply(this, args);
    });
    const response = await f.gateway('chat/completions', token, f.chatRequest({ ...(fileIds ? { fileIds } : {}), ...(stream ? { stream: true } : {}) }));
    assert.ok(withdrawn);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: { message, type: 'gateway_error' } });
    assert.equal(dispatch.mock.callCount(), 0);
  });
}

// Browser lookups: authentication, the recheck after the body is read, then the write transaction's recheck.
test('a promotion before the write transaction rechecks lets the write finish', async () => {
  const f = fixture();
  let calls = 0;
  f.hooks.resolve = () => { if (++calls === 3) db.prepare('UPDATE user_roles SET role_id=? WHERE tenant_id=? AND user_id=?').run(f.role('admin'), f.tenantId, f.member); };
  const response = await f.send('POST', '/projects', { name: 'Planning' }, () => {}, { Cookie: '__Host-session=' + f.memberSession.accessToken });
  assert.equal(calls, 3);
  assert.equal(response.status, 201);
  const project = await response.json() as { id: string };
  assert.equal(db.prepare('SELECT owner_user_id FROM projects WHERE tenant_id=? AND id=?').pluck().get(f.tenantId, project.id), f.member);
});

test('a demotion before the write transaction rechecks still refuses an action the old role allowed', async () => {
  const f = fixture(), before = f.snapshot();
  let calls = 0;
  f.hooks.resolve = () => { if (++calls === 3) f.demote('admin'); };
  const response = await f.send('PATCH', '/admin/users/' + f.member, { role: 'compliance' }, () => {});
  assert.equal(calls, 3);
  assert.equal(response.status, 403);
  assert.deepEqual(f.snapshot(), before);
});

for (const [route, path, removePermission] of [
  ['own program key', '/gateway/keys/', (f: Fixture) => f.withoutPermission('chat.use')],
  ['administered program key', '/gateway/admin/keys/', (f: Fixture) => f.demote('admin')],
] as const) {
  test(`revoking an ${route} rechecks the session and access inside its write`, async () => {
    for (const [change, status] of [['revoke', 401], ['remove', 403], [null, 204]] as const) {
      const f = fixture();
      const { id } = await f.issueKey();
      f.hooks.authenticated = () => { if (change === 'revoke') f.revoke(); else if (change === 'remove') removePermission(f); };
      const response = await f.app.request('/api/v1' + path + id, { method: 'DELETE', headers: { ...f.headers, 'Idempotency-Key': randomUUID() } });
      assert.equal(response.status, status, String(change));
      assert.equal(db.prepare('SELECT COUNT(*) FROM gateway_keys WHERE tenant_id=? AND id=?').pluck().get(f.tenantId, id), change ? 1 : 0);
      assert.equal(db.prepare("SELECT COUNT(*) FROM audit_events WHERE tenant_id=? AND action='identity.gateway_key_revoked'").pluck().get(f.tenantId), change ? 0 : 1);
    }
  });
}

test('a write without a body rechecks the session inside its write transaction', async () => {
  for (const revoke of [true, false]) {
    const f = fixture();
    const created = await f.owner('POST', '/admin/groups', { name: 'Reviewers ' + randomUUID() });
    assert.equal(created.status, 201);
    const { item } = await created.json() as { item: { id: string; version: number } };
    let calls = 0;
    f.hooks.resolve = () => { if (++calls === 3 && revoke) f.revoke(); };
    const response = await f.app.request('/api/v1/admin/groups/' + item.id, { method: 'DELETE',
      headers: { ...f.headers, 'Idempotency-Key': randomUUID(), 'If-Match': `"${item.version}"` } });
    assert.equal(calls, 3);
    assert.equal(response.status, revoke ? 401 : 204);
    assert.equal(db.prepare('SELECT deleted_at IS NULL FROM groups WHERE tenant_id=? AND id=?').pluck().get(f.tenantId, item.id), revoke ? 1 : 0);
  }
});

test('a profile update rechecks the session and the profile permission inside its write transaction', async () => {
  for (const [change, status] of [['revoke', 401], ['remove', 403], [null, 200]] as const) {
    const f = fixture();
    let calls = 0;
    f.hooks.resolve = () => { if (++calls === 3) { if (change === 'revoke') f.revoke(); else if (change === 'remove') f.withoutPermission('profile.write'); } };
    const response = await f.send('PATCH', '/identity/me', { displayName: 'Renamed' }, () => {});
    assert.equal(calls, 3, String(change));
    assert.equal(response.status, status, String(change));
    assert.equal(db.prepare('SELECT display_name FROM users WHERE tenant_id=? AND id=?').pluck().get(f.tenantId, f.userId) === 'Renamed', change === null);
  }
});

test('revoking another session rechecks the session and the session permission inside its write transaction', async () => {
  for (const [change, status] of [['revoke', 401], ['remove', 403], [null, 204]] as const) {
    const f = fixture();
    const other = createSession(db, { tenantId: f.tenantId, userId: f.userId, role: 'owner', sessionId: randomUUID(), authMethods: ['password'],
      authMethod: 'password', mfa: true, sessionVersion: 1, jwtSecret: config.jwtSecret });
    let calls = 0;
    f.hooks.resolve = () => { if (++calls === 3) { if (change === 'revoke') f.revoke(); else if (change === 'remove') f.withoutPermission('session.manage'); } };
    const response = await f.app.request('/api/v1/identity/sessions/' + other.id, { method: 'DELETE', headers: { ...f.headers, 'Idempotency-Key': randomUUID() } });
    assert.equal(calls, 3, String(change));
    assert.equal(response.status, status, String(change));
    assert.equal(db.prepare('SELECT revoked_at IS NULL FROM sessions WHERE tenant_id=? AND id=?').pluck().get(f.tenantId, other.id), change ? 1 : 0);
  }
});

test('a warning confirmation rechecks the session before it is processed', async () => {
  const f = fixture();
  let calls = 0;
  f.hooks.resolve = () => { if (++calls === 2) f.revoke(); };
  const response = await f.app.request('/api/v1/gate/confirmations/not-a-token', { method: 'POST', headers: f.headers });
  assert.equal(calls, 2);
  assert.equal(response.status, 401);
});

test('routes mounted behind requireAuth recheck writes through the same resolver', async () => {
  const caller: RequestPrincipal = { tenantId: randomUUID() as TenantId, userId: randomUUID(), membershipId: randomUUID(), sessionId: randomUUID(),
    roles: ['member'], permissions: new Set(['chat:use']) };
  let current: RequestPrincipal | null = caller, during = () => {};
  const app = (resolve: () => Promise<RequestPrincipal | null> | RequestPrincipal | null) => {
    const mounted = new Hono<{ Variables: AppVariables }>();
    mounted.onError(handleRequestError);
    mounted.use('*', requireAuth(resolve));
    mounted.post('/write', c => {
      const tenant = refreshTenant(c, 'chat:use');
      if (tenant instanceof Response) return tenant;
      during();
      tenant.reauthorize?.();
      return c.json({ ok: true }, 201);
    });
    return mounted;
  };
  const write = async (resolve: () => Promise<RequestPrincipal | null> | RequestPrincipal | null) => (await app(resolve).request('/write', { method: 'POST' })).status;
  assert.equal(await write(() => current), 201);
  during = () => { current = null; };
  assert.equal(await write(() => current), 401, 'a session ended before the write commits is refused');
  during = () => {}; current = caller;
  assert.equal(await write(() => current && { ...current, permissions: new Set() }), 403);
  assert.equal(await write(async () => current), 401, 'a resolver that can only answer asynchronously cannot vouch for a write');
});

// The access token lives ten minutes and the session thirty days.
const pastAccessToken = 11 * 60_000, pastSession = 31 * 24 * 60 * 60_000;
function advanceClock(t: TestContext, by: number) {
  const real = Date.now.bind(Date);
  t.mock.method(Date, 'now', () => real() + by);
}
const chatRun = (f: Fixture, content = 'Hello') => ({ modelId: f.model, mode: 'single', content, clientRequestId: randomUUID() });

test('the server rechecks browser requests against the session row, as this fixture does', () => {
  const server = readFileSync(new URL('../index.ts', import.meta.url), 'utf8');
  assert.match(server, /apiV1Authentication\(\{[^}]*\bcurrentPrincipal\b[^}]*\}\)/);
});

test('a write whose access token expires after the request arrived completes while the session is live', async t => {
  const f = fixture();
  const response = await f.send('POST', '/projects', { name: 'Planning' }, () => advanceClock(t, pastAccessToken));
  assert.equal(response.status, 201);
  const project = await response.json() as { id: string };
  assert.equal(db.prepare('SELECT owner_user_id FROM projects WHERE tenant_id=? AND id=?').pluck().get(f.tenantId, project.id), f.userId);
});

test('a browser chat run whose access token expires after the request arrived streams to completion', async t => {
  const f = fixture();
  await f.configureProvider();
  t.mock.method(globalThis, 'fetch', providerStream);
  const response = await f.send('POST', '/chat/runs', chatRun(f), () => advanceClock(t, pastAccessToken));
  assert.equal(response.status, 200);
  const events = await response.text();
  assert.match(events, /event: run\.completed/);
  assert.doesNotMatch(events, /event: run\.failed/);
});

test('a confirmed run resumed after the access token expired streams to completion while the session is live', async t => {
  const f = fixture();
  await f.configureProvider();
  t.mock.method(globalThis, 'fetch', providerStream);
  const policyId = randomUUID(), detectorId = randomUUID(), now = Date.now();
  db.prepare("INSERT INTO policies(id,tenant_id,name,created_at,updated_at) VALUES(?,?,'Warnings',?,?)").run(policyId, f.tenantId, now, now);
  db.prepare("INSERT INTO detector_definitions(id,tenant_id,key,kind,config_json,config_sha256,created_at,updated_at) VALUES(?,?,?,'keyword','{}',?,?,?)")
    .run(detectorId, f.tenantId, 'warn-' + detectorId, 'c'.repeat(64), now, now);
  db.prepare(`INSERT INTO policy_rules(id,tenant_id,policy_id,detector_id,scope_type,scope_id,direction,action,severity,config_json,enabled,priority,created_at,updated_at)
    VALUES(?,?,?,?,'tenant',NULL,'outbound','warn','high',?,1,900,?,?)`).run(randomUUID(), f.tenantId, policyId, detectorId, JSON.stringify({ terms: ['company confidential'] }), now, now);
  // A warning waits ten minutes for its confirmation, so this session's access token lives five.
  const session = createSession(db, { tenantId: f.tenantId, userId: f.userId, role: 'owner', sessionId: randomUUID(), authMethods: ['password'],
    authMethod: 'password', mfa: true, sessionVersion: 1, jwtSecret: config.jwtSecret, ttlSeconds: 300 });
  const cookie = { Cookie: '__Host-session=' + session.accessToken };
  const warned = await f.send('POST', '/chat/runs', chatRun(f, 'Review the company confidential plan'), () => {}, cookie);
  assert.equal(warned.status, 200);
  const token = /"confirmationToken":"([^"]+)"/.exec(await warned.text())?.[1];
  assert.ok(token);
  let calls = 0;
  // The first lookup authenticates the confirmation; every recheck after it runs once the token has expired.
  f.hooks.resolve = () => { if (++calls === 2) advanceClock(t, 6 * 60_000); };
  const confirmed = await f.app.request('/api/v1/gate/confirmations/' + token, { method: 'POST', headers: { ...f.headers, ...cookie, 'Idempotency-Key': randomUUID() } });
  assert.equal(confirmed.status, 200);
  const events = await confirmed.text();
  assert.ok(calls > 2);
  assert.match(events, /event: run\.completed/);
  assert.doesNotMatch(events, /event: run\.failed/);
});

for (const [route, path, input] of [
  ['write', '/projects', (_f: Fixture) => ({ name: 'Planning ' + randomUUID() })],
  ['chat run', '/chat/runs', chatRun],
] as const) {
  for (const [ending, by] of [['revoked', pastAccessToken], ['expired', pastSession]] as const) {
    test(`a ${route} after the access token expired is refused once its session has been ${ending}`, async t => {
      const f = fixture();
      if (route === 'chat run') { await f.configureProvider(); t.mock.method(globalThis, 'fetch', providerStream); }
      const before = f.snapshot();
      const response = await f.send('POST', path, input(f), () => { advanceClock(t, by); if (ending === 'revoked') f.revoke(); });
      assert.equal(response.status, 401);
      assert.equal((await response.json() as { error: { code: string } }).error.code, 'UNAUTHENTICATED');
      assert.deepEqual(f.snapshot(), before);
      assert.equal(db.prepare('SELECT COUNT(*) FROM projects WHERE tenant_id=?').pluck().get(f.tenantId), 0);
    });
  }
}

test('a session revoked inside the write transaction is refused after the access token expired', async t => {
  const f = fixture();
  let calls = 0;
  f.hooks.resolve = () => { if (++calls === 3) f.revoke(); };
  const response = await f.send('POST', '/projects', { name: 'Planning' }, () => advanceClock(t, pastAccessToken));
  assert.equal(calls, 3);
  assert.equal(response.status, 401);
  assert.equal(db.prepare('SELECT COUNT(*) FROM projects WHERE tenant_id=?').pluck().get(f.tenantId), 0);
});

test('requireAuth rechecks writes with currentPrincipal and refuses them with 401 when it can only resolve asynchronously', async () => {
  const f = fixture();
  const mounted = (current?: (resolved: RequestPrincipal) => RequestPrincipal | null) => {
    const app = new Hono<RouteEnv>();
    app.use('*', async (c, next) => { c.set('requestId', randomUUID()); await next(); });
    app.use('*', requireAuth(async () => principal(f.userId, f.tenantId, f.session.id), current));
    app.route('/', createV1Routes(services));
    return app;
  };
  const write = (app: Hono<RouteEnv>, name: string) => app.request('/projects', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ name }) });
  const count = (name: string) => db.prepare('SELECT COUNT(*) FROM projects WHERE tenant_id=? AND name=?').pluck().get(f.tenantId, name);
  const refused = await write(mounted(), 'Refused');
  assert.equal(refused.status, 401);
  assert.equal((await refused.json() as { error: { code: string } }).error.code, 'UNAUTHENTICATED');
  assert.equal(count('Refused'), 0);
  const accepted = await write(mounted(currentPrincipal), 'Accepted');
  assert.equal(accepted.status, 201);
  assert.equal(count('Accepted'), 1);
  f.revoke();
  assert.equal((await write(mounted(currentPrincipal), 'Revoked')).status, 401);
  assert.equal(count('Revoked'), 0);
});

test('a settings save for a different grant after reservation preserves the active pool claim',async t=>{
  const f=fixture();
  await f.configureProvider();
  const dispatch=t.mock.method(globalThis,'fetch',providerStream);
  const other={id:'other',tenantId:f.tenantId,userId:f.member,models:[f.model],modules:['chat'],upstreams:['AUTHZ']};
  await f.savePolicy([f.grant(),other]);
  const {token}=await f.issueKey();
  const reserve=services.chat.reserveBudget;
  let saved=0;
  t.mock.method(services.chat,'reserveBudget',async function(this:unknown,...args:Parameters<typeof reserve>){
    const result=await reserve.apply(this,args);
    saved=(await f.owner('PUT','/gateway/admin',{revision:1,grants:[f.grant(),{...other,blocked:true}],
      upstreams:[{id:'AUTHZ',tenantId:f.tenantId,provider:'openai',quota:100,priority:1}]})).status;
    return result;
  });
  const response=await f.gateway('chat/completions',token,f.chatRequest());
  assert.equal(saved,200);
  assert.equal(response.status,200);
  assert.equal(dispatch.mock.callCount(),1);
});

test('program uploads preserve the retry interval on rate refusal',async t=>{
  const f=fixture(),{token}=await f.issueKey();
  const execute=services.execute;
  t.mock.method(services,'execute',function(this:unknown,...args:Parameters<typeof execute>){
    if(args[0]==='files.upload')return Promise.resolve({status:429,headers:{'Retry-After':'17'}});
    return execute.apply(this,args);
  });
  const response=await f.gateway('files',token,f.uploadForm(f.project()));
  assert.equal(response.status,429);
  assert.equal(response.headers.get('Retry-After'),'17');
});
