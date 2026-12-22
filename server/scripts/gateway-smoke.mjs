import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import assert from 'node:assert/strict';
const root=mkdtempSync(join(tmpdir(),'gateway-http-'));
process.on('exit',()=>rmSync(root,{recursive:true,force:true}));
const listener=createServer();
await new Promise((resolve,reject)=>listener.once('error',reject).listen(0,'127.0.0.1',resolve));
Object.assign(process.env,{HOST:'127.0.0.1',NODE_ENV:'test',PORT:String(listener.address().port),
  DB_PATH:join(root,'test.db'),UPLOAD_DIR:join(root,'uploads')});
await new Promise(resolve=>listener.close(resolve));
const lib=f=>import(new URL('../dist/'+f+'.js',import.meta.url));
await lib('test-env');
const {db}=await lib('lib/db');
const {provisionTenant}=await lib('lib/identity/tenant-provision');
const {hashPassword}=await lib('lib/identity/password');
const tenantId=randomUUID(),userId=randomUUID(),password=randomBytes(24).toString('hex')+'!Xa3';
provisionTenant(db,{tenantId,ownerUserId:userId,slug:'gateway-test',tenantName:'Fixture',ownerEmail:'demo@fixture.example',ownerDisplayName:'Demo',passwordHash:await hashPassword(password),now:Date.now()});
const model=db.prepare("SELECT id FROM model_catalog WHERE tenant_id=? AND provider_key='openai' AND enabled=1 LIMIT 1").pluck().get(tenantId);
 const {setTenantProviderCredential}=await lib('lib/providers/tenant-registry');
 setTenantProviderCredential(db,{tenantId,provider:'openai',secret:'fixture-default',key:new Uint8Array(32)});
const projectId=randomUUID();
db.prepare("INSERT INTO projects(id,tenant_id,owner_user_id,name,created_at,updated_at) VALUES(?,?,?,'Sample',?,?)")
  .run(projectId,tenantId,userId,Date.now(),Date.now());
process.env.AI_GATEWAY_KEY_TEST='fixture-upstream';
process.env.AI_GATEWAY_BILLING_TOKEN_TEST='fixture-accounting';
process.env.AI_GATEWAY_BILLING_URL_TEST='https://billing.example/statement';
process.env.AI_GATEWAY_CONFIG=JSON.stringify({adminTenants:[tenantId],grants:[],
  upstreams:[{id:'TEST',tenantId,provider:'openai',quota:2,period:'day',priority:1}]});
const net=globalThis.fetch;
let sent=0;
globalThis.fetch=async(url,init)=>{
 if(new URL(url).hostname==='billing.example'){
   assert.equal(new Headers(init.headers).get('authorization'),'Bearer fixture-accounting');
   return Response.json({spentMicros:600,balanceMicros:4400,private:'fixture-accounting'});
 }
 assert.equal(new Headers(init.headers).get('authorization'),'Bearer fixture-upstream');
 if(!sent)assert.match(init.body,/orchard/);
 sent++;
 return new Response('data: {"type":"response.output_text.delta","output_index":0,"delta":"hello"}\n\ndata: {"type":"response.completed","response":{"id":"fixture","usage":{"input_tokens":8,"output_tokens":6}}}\n\n',{headers:{'Content-Type':'text/event-stream'}});
};
await lib('index');
try{
 await new Promise(r=>setTimeout(r,300));
 const base='http://127.0.0.1:'+process.env.PORT+'/api';
 const session={Origin:'http://localhost:5173','Content-Type':'application/json'};
 const login=await net(base+'/v1/auth/login',{method:'POST',headers:session,
   body:JSON.stringify({email:'demo@fixture.example',password,tenantSlug:'gateway-test'})});
 assert.equal(login.status,200,'sign in local owner');
 session.Cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
 const admin=base+'/v1/gateway/admin';
 const policy=await net(admin,{headers:session});
 assert.equal(policy.status,200,'load admin');
 const settings=await policy.json();
 assert.doesNotMatch(JSON.stringify(settings),/fixture-upstream|fixture-accounting/);
 const grant={id:'demo',tenantId,userId,models:[model],upstreams:['TEST'],gate:'enforce',modules:['models','chat','files']};
 const change={method:'PUT',headers:session,body:JSON.stringify({revision:settings.revision,grants:[grant],upstreams:settings.upstreams})};
 assert.equal((await net(admin,{...change,headers:{...session,Origin:'https://outside.invalid'}})).status,403);
 assert.equal((await net(admin,change)).status,200,'save tenant policy');
 const issued=await net(base+'/v1/gateway/keys',{method:'POST',headers:session,body:JSON.stringify({grant:grant.id})});
 assert.equal(issued.status,201,'issue program key');
 const {token,id}=await issued.json();
 const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
 assert.equal((await net(base+'/v1/gateway/keys',{headers})).status,401);
 assert.equal((await net(base+'/v1/gateway/keys')).status,403);
 const listing=await net(base+'/gateway/v1/models',{headers});
 assert.equal(listing.status,200);
 assert.equal((await listing.json()).data[0].id,model);
 const data=new FormData();
 data.set('projectId',projectId);
 data.set('file',new File(['The orchard is large.'],'report.txt',{type:'text/plain'}));
 const upload=await net(base+'/gateway/v1/files',{method:'POST',headers:{Authorization:headers.Authorization},body:data});
 const file=await upload.json();
 assert.equal(upload.status,202,JSON.stringify(file));
 assert.equal(file.status,'ready');
 const send=(extra={})=>net(base+'/gateway/v1/chat/completions',{method:'POST',headers,
   body:JSON.stringify({model,messages:[{role:'user',content:'Summarize the report'}],...extra})});
 const stream=await send({stream:true,fileIds:[file.id]});
 const events=await stream.text();
 assert.equal(stream.status,200,events);
 assert.match(events,/"content":"hello"/);
 assert.match(events,/data: \[DONE\]/);
 const start=performance.now();
 const burst=await Promise.all(Array.from({length:24},async()=>{
   const response=await net(base+'/gateway/v1/models',{headers});
   assert.equal(response.status,200);await response.json();
   return performance.now()-start;
 }));
 const replies=await Promise.all(Array.from({length:4},()=>send()));
 assert.deepEqual(replies.map(r=>r.status).sort(),[200,429,429,429]);
 assert.equal(sent,2);
 const usage=db.prepare("SELECT used,tokens FROM gateway_windows WHERE tenant_id=? AND upstream_id='TEST' AND window='lifetime'").get(tenantId);
 assert.deepEqual(usage,{used:2,tokens:28});
 const statement=await net(admin+'/billing/TEST',{headers:session});
 assert.equal(statement.status,200);
 const bill=await statement.json();
 assert.equal(bill.balanceMicros,4400);
 assert.equal(bill.differenceMicros,600-bill.localMicros);
 assert.doesNotMatch(JSON.stringify(bill),/fixture-accounting/);
 assert.equal((await net(admin+'/keys/'+id,{method:'DELETE',headers:session})).status,204);
 assert.equal((await net(base+'/gateway/v1/models',{headers})).status,401);
 console.log('HTTP PASS 24 concurrent listings p95 ms',burst.sort((a,b)=>a-b)[22].toFixed(2));
} catch(e){console.error(e);process.exit(1)}
process.kill(process.pid,'SIGTERM');
