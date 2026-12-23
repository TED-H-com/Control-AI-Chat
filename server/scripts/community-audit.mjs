// Build server and web, then run from server with CHROMIUM set to the browser executable.
import nodemailer from 'nodemailer';
import {mkdtempSync,rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';

const root=mkdtempSync(join(tmpdir(),'community-browser-'));
process.on('exit',()=>rmSync(root,{recursive:true,force:true}));
const listener=createServer();
await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
const port=listener.address().port,base='http://127.0.0.1:'+port;
await new Promise(resolve=>listener.close(resolve));
const {chromium}=createRequire(new URL('../../web/package.json',import.meta.url))('playwright-core');
Object.assign(process.env,{NODE_ENV:'test',HOST:'127.0.0.1',PORT:String(port),APP_ORIGIN:base,
  DB_PATH:join(root,'test.db'),UPLOAD_DIR:join(root,'uploads'),JWT_SECRET:randomBytes(32).toString('hex'),
  COMMUNITY_TENANT_SLUG:'community',SMTP_HOST:'test.invalid',SMTP_FROM:'no-reply@example.invalid'});
await import('../dist/test-env.js');
const {db}=await import('../dist/lib/db.js');
const {provisionTenant}=await import('../dist/lib/identity/tenant-provision.js');
const {hashPassword}=await import('../dist/lib/identity/password.js');
const owner='owner@mail.example',ownerPassword=randomBytes(24).toString('base64url'),email='applicant@mail.example';
provisionTenant(db,{tenantId:randomUUID(),ownerUserId:randomUUID(),slug:'community',ownerEmail:owner,ownerDisplayName:'Operator',
  passwordHash:await hashPassword(ownerPassword),tenantName:'Community',now:Date.now()});
const mail=[];
let failOnce=true;
nodemailer.createTransport=()=>({
  async sendMail(message){
    if(failOnce){failOnce=false;throw new Error('Delivery unavailable')}
    mail.push(message);
  }
});
const tenant=db.prepare("SELECT id FROM tenants WHERE slug='community'").pluck().get();
const {deriveProviderCredentialKey,setTenantProviderCredential}=await import('../dist/lib/providers/tenant-registry.js');
const {config}=await import('../dist/config.js');
const keyVersion=config.providerCredentialKeyVersion;
setTenantProviderCredential(db,{tenantId:tenant,provider:'openai',secret:'fixture-browser-model',keyVersion,
  key:deriveProviderCredentialKey(config.providerCredentialKey,keyVersion)});
let modelCalls=0;
globalThis.fetch=async(url,init)=>{
  assert.equal(new URL(url).hostname,'api.openai.com');
  assert.equal(new Headers(init.headers).get('authorization'),'Bearer fixture-browser-model');
  assert.match(init.body,/orchard/);
  modelCalls++;
  return new Response('data: {"type":"response.output_text.delta","output_index":0,"delta":"Pear blossom"}\n\ndata: {"type":"response.completed","response":{"id":"fixture","usage":{"input_tokens":8,"output_tokens":6}}}\n\n',{headers:{'Content-Type':'text/event-stream'}});
};
await import('../dist/index.js');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
try{
  const page=await browser.newPage({locale:'zh-TW',viewport:{width:390,height:844}});
  const admin=await browser.newPage({locale:'en'});
  const errors=[];
  for(const tab of [page,admin]){
    tab.setDefaultTimeout(15000);
    tab.on('pageerror',e=>errors.push(e.message));
  }
  await page.goto(base+'/login');
  await page.locator('a[href="/login?register=community"]').click();
  const apply=async address=>{
    await page.locator('input[name=displayName]').fill('New member');
    await page.locator('input[type=email]').fill(address);
    await page.locator('form button[type=submit]').click();
    await page.locator('.ui-login__form').getByRole('status').waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  };
  await apply(email);
  await page.goto(base+'/login?register=community');
  await apply('decline@mail.example');
  assert.equal(mail.length,0);
  const {tenant_id,requested_at}=db.prepare('SELECT tenant_id,requested_at FROM community_registrations ORDER BY requested_at LIMIT 1').get();
  const seed=db.prepare(`INSERT INTO community_registrations(id,tenant_id,email,display_name,locale,network_digest,requested_at)
    VALUES(?,?,?,'Older','en','earlier',?)`);
  db.transaction(()=>{
    for(let i=0;i<100;i++)seed.run(crypto.randomUUID(),tenant_id,'older'+i+'@mail.example',requested_at-1);
  })();
  await admin.goto(base+'/login?returnTo=/admin/users');
  await admin.locator('input[type=email]').fill(owner);
  await admin.locator('input[type=password]').fill(ownerPassword);
  await admin.locator('input[type=password]').press('Enter');
  const item=address=>admin.locator('.ui-registration').filter({hasText:address});
  const next=admin.getByRole('button',{name:'Next applications',exact:true});
  await next.click();
  await item(email).waitFor();
  await admin.getByRole('button',{name:'Previous applications',exact:true}).click();
  await item(email).waitFor({state:'detached'});
  await next.click();
  await item('decline@mail.example').locator('[value=reject]').click();
  await item('decline@mail.example').waitFor({state:'detached'});
  assert.equal(mail.length,0);
  await item(email).locator('[value=approve]').click();
  await item(email).getByRole('button',{name:'Resend invitation'}).waitFor();
  assert.equal(mail.length,0);
  await item(email).locator('[value=approve]').click();
  await item(email).waitFor({state:'detached'});
  assert.equal(mail.length,1);assert.equal(mail[0].to,email);
  const link=mail[0].text.match(/https?:\/\/[^\s]+#[\w-]+/u)[0];
  assert.equal(new URL(link).origin,base);
  await page.goto(link);
  const password=randomBytes(24).toString('base64url');
  await page.locator('input[type=password]').first().waitFor();
  assert.equal(new URL(page.url()).hash,'');
  for(const field of await page.locator('input[type=password]').all())await field.fill(password);
  await page.locator('input[type=password]').last().press('Enter');
  await page.waitForURL(url=>url.pathname==='/login'&&url.searchParams.has('notice'));
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(password);
  await page.locator('input[type=password]').press('Enter');
  await page.waitForURL(url=>url.pathname==='/' ||url.pathname==='/chat');
  // Exercise the browser cookie jar. The Node request helper omits Secure
  // cookies on numeric loopback even when the browser accepts them.
  const access=await page.evaluate(async()=>{
    const me=await fetch('/api/v1/auth/me');
    const admin=await fetch('/api/v1/admin/registrations');
    return {login:me.status,admin:admin.status,roles:(await me.json()).membership?.roles};
  });
  assert.deepEqual(access,{login:200,admin:403,roles:['member']});
  const composer=page.locator('textarea:visible').first();
  await composer.fill('Name one flower in an orchard.');
  await page.locator('.ui-send-button').click();
  const answer=page.getByText('Pear blossom',{exact:true});
  await answer.waitFor();
  assert.equal(modelCalls,1);
  assert.ok(!(await page.locator('body').innerText()).includes('fixture-browser-model'));
  await page.waitForURL(url=>url.pathname.startsWith('/chat/'));
  await page.reload();
  await answer.waitFor();
  assert.equal(modelCalls,1);
  assert.deepEqual(errors,[]);
  console.log('PASS tenant provisioning, mobile registration, administrator rejection, failed delivery and retry, member activation, chat and reload');
}catch(error){
  console.error(error);
  await browser.close();
  process.exit(1);
}
await browser.close();
process.kill(process.pid,'SIGTERM');
