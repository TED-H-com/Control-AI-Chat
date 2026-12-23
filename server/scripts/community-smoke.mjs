import {spawnSync} from 'node:child_process';
// Run after building. Mail and upstream model responses stay in process.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import nodemailer from 'nodemailer';

const root=mkdtempSync(join(tmpdir(),'control-ai-chat-community-'));
process.on('exit',()=>rmSync(root,{recursive:true,force:true}));
const listener=createServer();
await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
const port=listener.address().port,origin='http://127.0.0.1:'+port;
await new Promise(resolve=>listener.close(resolve));
Object.assign(process.env,{NODE_ENV:'test',COMMUNITY_TENANT_SLUG:'community',HOST:'127.0.0.1',PORT:String(port),APP_ORIGIN:origin,
  DB_PATH:join(root,'community.db'),UPLOAD_DIR:join(root,'uploads'),SMTP_HOST:'mail.invalid',SMTP_FROM:'sender@example.invalid'});
await import('../dist/test-env.js');
const messages=[];
let fail=true;
nodemailer.createTransport=()=>({async sendMail(message){
  if(fail)throw new Error('Simulated transport failure');
  messages.push(message);
}});
const {db}=await import('../dist/lib/db.js');
const {provisionTenant}=await import('../dist/lib/identity/tenant-provision.js');
const {hashPassword}=await import('../dist/lib/identity/password.js');
const password=randomBytes(24).toString('base64url'),email='applicant@example.org',ownerEmail='owner@example.org';
provisionTenant(db,{tenantId:randomUUID(),ownerUserId:randomUUID(),slug:'community',ownerEmail,ownerDisplayName:'Operator',
  passwordHash:await hashPassword(password),tenantName:'Community',now:Date.now()});
const tenantId=db.prepare("SELECT id FROM tenants WHERE slug='community'").pluck().get();
const model=db.prepare("SELECT id FROM model_catalog WHERE tenant_id=? AND enabled=1 AND provider_key='openai' LIMIT 1").pluck().get(tenantId);
const {deriveProviderCredentialKey,setTenantProviderCredential}=await import('../dist/lib/providers/tenant-registry.js');
const {config}=await import('../dist/config.js');
const keyVersion=config.providerCredentialKeyVersion;
setTenantProviderCredential(db,{tenantId,provider:'openai',secret:'fixture-default',keyVersion,
  key:deriveProviderCredentialKey(config.providerCredentialKey,keyVersion)});
process.env.AI_GATEWAY_KEY_TEST='fixture-community-model';
process.env.AI_GATEWAY_CONFIG=JSON.stringify({adminTenants:[tenantId],grants:[],
  upstreams:[{id:'TEST',tenantId,provider:'openai',quota:2,period:'day',priority:1}]});
const network=globalThis.fetch;
let dispatched=0;
globalThis.fetch=async(url,init)=>{
  if(new URL(url).origin===origin)return network(url,init);
  assert.equal(new Headers(init.headers).get('authorization'),'Bearer fixture-community-model');
  assert.match(init.body,/orchard/);
  dispatched++;
  return new Response('data: {"type":"response.output_text.delta","output_index":0,"delta":"Bloom"}\n\ndata: {"type":"response.completed","response":{"id":"fixture","usage":{"input_tokens":8,"output_tokens":6}}}\n\n',{headers:{'Content-Type':'text/event-stream'}});
};
await import('../dist/index.js');
const api=(path,body,cookie,key=randomUUID())=>fetch(origin+'/api/v1/'+path,{
  headers:{Origin:origin,'Content-Type':'application/json','Idempotency-Key':key,...(cookie?{Cookie:cookie}:{})},
  ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
const session=response=>response.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
try{
  assert.deepEqual(await (await api('auth/community')).json(),{enabled:true});
  const registrations=await Promise.all(Array.from({length:4},()=>api('auth/community',{email,displayName:'Lin'})));
  for(const r of registrations){assert.equal(r.status,202);assert.equal(session(r),'')}
  assert.equal((await api('admin/registrations')).status,401);
  assert.equal((await api('auth/login',{email,password,tenantSlug:'community'})).status,401);
  const owner=session(await api('auth/login',{email:ownerEmail,password}));
  assert.ok(owner);
  const queue=async()=>(await (await api('admin/registrations',null,owner)).json()).items;
  const pending=await queue();
  assert.equal(pending.length,1);
  const probe=spawnSync(process.execPath,['dist/scripts/community-check.js'],{encoding:'utf8',
    env:{...process.env,SMTP_HOST:'',SMTP_PORT:'',SMTP_FROM:'',SMTP_USER:'',SMTP_PASS:''}});
  assert.equal(probe.status,2,probe.stderr);
  const report=JSON.parse(probe.stdout);
  assert.equal(report.enabled,true);
  assert.equal(report.mailConfigured,false);
  assert.equal(report.reviewers,1);
  assert.equal(report.pending,1);
  assert.ok(report.configuredApiProviders>=1);
  const ready=spawnSync(process.execPath,['dist/scripts/community-check.js'],{encoding:'utf8'});
  assert.equal(ready.status,0,ready.stderr||ready.stdout);
  assert.doesNotMatch(ready.stdout,/fixture-default|fixture-community-model/);
  assert.ok(!probe.stdout.includes(email));
  // Identical timestamps force the UUID tie-breaker across a page of older failed deliveries.
  const older=pending[0].requestedAt-1000;
  const user=db.prepare(`INSERT INTO users(id,tenant_id,email,display_name,status,locale,created_at,updated_at)
    VALUES(?,?,?,'Retry','invited','en',?,?)`);
  const application=db.prepare(`INSERT INTO community_registrations(id,tenant_id,email,display_name,locale,requested_at,
    network_digest,decision,reviewer_id,reviewed_at,invited_user_id) VALUES(?,?,?,'Retry','en',?,'fixture','approve',?,?,?)`);
  const reviewer=db.prepare('SELECT id FROM users WHERE email=?').pluck().get(ownerEmail);
  db.transaction(()=>{
    for(let i=0;i<101;i++){
      const address='retry'+i+'@example.org',id=randomUUID();
      user.run(id,tenantId,address,older,older);
      application.run(randomUUID(),tenantId,address,older,reviewer,older,id);
    }
  })();
  const first=await (await api('admin/registrations',null,owner)).json();
  assert.equal(first.items.length,100);
  assert.ok(first.nextCursor);
  const rest=await (await api('admin/registrations?cursor='+encodeURIComponent(first.nextCursor),null,owner)).json();
  assert.equal(rest.nextCursor,null);
  assert.equal(rest.items[1].email,email);
  assert.equal(new Set([...first.items,...rest.items].map(row=>row.id)).size,102);
  assert.equal((await api('admin/registrations?cursor=bad',null,owner)).status,422);
  db.prepare("DELETE FROM community_registrations WHERE network_digest='fixture'").run();
  db.prepare("DELETE FROM users WHERE display_name='Retry'").run();
  const path='admin/registrations/'+pending[0].id+'/decision';
  const decide=()=>api(path,{decision:'approve',role:'owner'},owner);
  assert.equal((await decide()).status,503);
  assert.equal((await queue())[0].retry,1);
  assert.equal(messages.length,0);
  // Cleanup must never strand an approved, still-unactivated identity.
  const stale=Date.now()-31*86_400_000;
  db.prepare('UPDATE community_registrations SET requested_at=?,reviewed_at=? WHERE id=?').run(stale,stale,pending[0].id);
  await api('auth/community',{email:'stale@example.org',displayName:'Stale'});
  const staleId=db.prepare('SELECT id FROM community_registrations WHERE email=?').pluck().get('stale@example.org');
  assert.deepEqual((await queue()).map(row=>row.id),[pending[0].id,staleId]);
  db.prepare('UPDATE community_registrations SET requested_at=? WHERE id=?').run(stale,staleId);
  assert.deepEqual((await queue()).map(row=>row.id),[pending[0].id]);
  assert.equal((await api('admin/registrations/'+staleId+'/decision',{decision:'approve'},owner)).status,409);
  fail=false;
  const results=await Promise.all([decide(),decide()]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal(messages.length,1);assert.equal(messages[0].to,email);
  assert.deepEqual(await queue(),[]);
  const token=messages[0].text.match(/#([\w-]{43})/)[1];
  const consume=()=>api('auth/password/reset',{token,password});
  const invitedId=db.prepare('SELECT id FROM users WHERE email=?').pluck().get(email);
  const replacement=await api("admin/users/"+invitedId+"/credential-link",{},owner);
  assert.equal(replacement.status,403,"ordinary setup must not supersede a community invitation");
  const {issueOperatorPasswordLink}=await import('../dist/scripts/issue-password-link-core.js');
  const audit={transact:work=>db.transaction(()=>work({append(){}})).immediate()};
  assert.throws(()=>issueOperatorPasswordLink(db,audit,{workspaceSlug:'community',email,appOrigin:origin}),/community invitation/);
  const applicants=await (await api('admin/users',null,owner)).json();
  assert.equal(applicants.items.find(row=>row.id===invitedId).actions.credentialLink,null);
  const switchRole=role=>db.prepare('UPDATE user_roles SET role_id=(SELECT id FROM roles WHERE key=?) WHERE user_id=?').run(role,invitedId);
  switchRole('admin');
  assert.ok((await consume()).status>=400,'community invitations cannot grant elevated roles');
  switchRole('member');
  assert.equal(db.prepare('SELECT status FROM users WHERE id=?').pluck().get(invitedId),'invited');
  db.prepare('UPDATE community_registrations SET sent_at=NULL WHERE invited_user_id=?').run(invitedId);
  assert.ok((await consume()).status>=400,'undelivered setup link');
  db.prepare('UPDATE community_registrations SET sent_at=? WHERE invited_user_id=?').run(Date.now(),invitedId);
  const activation=await consume();
  assert.equal(activation.status,200);
  const member=session(await api('auth/login',{email,password,tenantSlug:'community'}));
  assert.ok(member);
  assert.ok((await consume()).status>=400);
  assert.equal((await api('admin/registrations',null,member)).status,403);
  assert.equal((await api('models',null,member)).status,200);
  const role=db.prepare('SELECT r.key FROM user_roles ur JOIN roles r ON r.id=ur.role_id JOIN users u ON u.id=ur.user_id WHERE u.email=?').pluck().all(email);
  assert.deepEqual(role,['member']);
  assert.equal(db.prepare('SELECT count(*) FROM group_members gm JOIN users u ON u.id=gm.user_id WHERE u.email=?').pluck().get(email),1);
  assert.equal((await api('auth/login',{email,password,tenantSlug:'community'})).status,200);
  const admin=origin+'/api/v1/gateway/admin';
  const adminHeaders={Cookie:owner,Origin:origin,'Content-Type':'application/json'};
  const grant={id:'community-member',tenantId,userId:invitedId,models:[model],upstreams:['TEST'],gate:'enforce',modules:['models','chat']};
  const issue=()=>api('gateway/keys',{grant:grant.id},member);
  assert.ok((await issue()).status>=400,'approval alone does not issue program access');
  const settings=await (await fetch(admin,{headers:adminHeaders})).json();
  assert.equal((await fetch(admin,{method:'PUT',headers:adminHeaders,
    body:JSON.stringify({revision:settings.revision,grants:[grant],upstreams:settings.upstreams})})).status,200);
  const issued=await issue();
  assert.equal(issued.status,201);
  const key=await issued.json();
  assert.doesNotMatch(JSON.stringify(key),/fixture-community-model/);
  const send=()=>fetch(origin+'/api/gateway/v1/chat/completions',{method:'POST',
    headers:{Authorization:'Bearer '+key.token,'Content-Type':'application/json'},
    body:JSON.stringify({model,stream:true,messages:[{role:'user',content:'What grows in an orchard?'}]})});
  const answer=await send(),events=await answer.text();
  assert.equal(answer.status,200,events);
  assert.match(events,/"content":"Bloom"/);
  assert.match(events,/data: \[DONE\]/);
  assert.doesNotMatch(events,/fixture-community-model/);
  assert.equal((await fetch(admin+'/keys/'+key.id,{method:'DELETE',headers:adminHeaders})).status,204);
  assert.equal((await send()).status,401);
  assert.equal(dispatched,1);
  const edit=async(id,body)=>{
    const version=db.prepare('SELECT updated_at FROM users WHERE id=?').pluck().get(id);
    return fetch(origin+'/api/v1/admin/users/'+id,{method:body?'PATCH':'DELETE',
      headers:{Origin:origin,Cookie:owner,'If-Match':'"'+version+'"','Idempotency-Key':randomUUID(),
        ...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  };
  await api('auth/community',{email:'second@example.org',displayName:'Second'});
  const next=(await queue()).find(row=>row.email==='second@example.org');
  assert.equal((await api('admin/registrations/'+next.id+'/decision',{decision:'approve'},owner)).status,201);
  const second=db.prepare('SELECT id FROM users WHERE email=?').pluck().get('second@example.org');
  const secondToken=messages.at(-1).text.match(/#([\w-]{43})/)[1];
  assert.equal((await edit(second,{status:'active'})).status,422);
  assert.equal((await edit(second)).status,204);
  assert.ok((await api('auth/password/reset',{token:secondToken,password})).status>=400);
  const persisted=spawnSync(process.execPath,['dist/scripts/community-check.js'],{encoding:'utf8'});
  assert.equal(persisted.status,0,persisted.stderr);
  const live=JSON.parse(persisted.stdout);
  assert.equal(live.enabled,true);
  assert.equal(live.pending,0);
  assert.equal(live.reviewers,1);
  assert.ok(live.configuredApiProviders>=1);
  console.log('PASS application, approval, SMTP retry, activation, login, scoped SSE response and key revocation');
}catch(error){console.error(error);process.exit(1)}
finally{process.kill(process.pid,'SIGTERM')}
