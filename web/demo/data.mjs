// These fixtures run only in the public preview bundle. No backend, credentials or persistence.
import {providers, prompt} from '../../site/demo/samples.mjs';
import {inspect,rules} from '../../site/demo/policy.mjs';
import {labels} from '../../site/demo/locales.mjs';
import {language,locale,tr} from './navigation.mjs';

const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const list = data => ({data,hasMore:false,nextCursor:null});
const page = items => ({items,total:items.length,nextCursor:null});
const data = value => Response.json(value);
const unsupported = () => Response.json({error:{code:'DEMO_ONLY',message:'Unavailable in this demo'}},{status:403});
const models = providers.map(({name,model,rates},i)=>({
  id:'model-'+i, provider:['openai','anthropic','google','xai'][i],providerModelId:model,
  name,displayName:model,transport:'api',capabilities:['text'],enabled:true,version:1,
  inputUsdPerMillion:rates[0],outputUsdPerMillion:rates[1],
  recommendedForProvider:true,isDefault:i===0,groupRestriction:null
}));
const permissions=['audit:read','model:read','budget:read','policy:read','approval:read'];
const tenant={id:'sample',name:tr('Design studio','設計工作室','デザインスタジオ'),slug:'studio',status:'active'};
const user={id:'visitor',displayName:tr('Visitor','試用者','ゲスト'),email:'demo@studio.invalid'};
const preferences={locale,colorMode:'light',density:'comfortable',defaultModelId:null};
const caps={tenantId:tenant.id,tenantName:tenant.name,tenant,permissions,userId:user.id,roleIds:['member'],
  assignableRoles:[],tenantTimezone:'Asia/Taipei',tenantCurrency:'USD',contentAccessReasonRequired:false};
export const reminder=prompt[language].replace('[EMAIL]','mia@studio.invalid');
export const meeting=tr('Friday design review','週五設計審查','金曜のデザインレビュー');
const project={id:'design',name:tr('Design team','設計團隊','デザインチーム'),
  instructions:tr('Keep the summary brief.','摘要請保持簡短。','簡潔に要約してください。'),
  fileCount:0,conversationCount:1,createdAt:now(),updatedAt:now(),version:1};
const projects=[project];
const skills=[{id:'remind',scope:'organization',name:meeting,description:tr('Draft a reminder','撰寫會議提醒','案内を書く'),parameters:[],template:reminder}];
const rooms=new Map();
export function chatPath(path){
  return rooms.get(path.slice(6))?.conversation.status==='active'?path:'/chat';
}
const audit=[];
const pending=new Map();
const recordedQuestions=new Set();
const demoKeys=[];
function room(id,title,projectId=null){
  const conversation={id,title,projectId,status:'active',pinned:false,tone:'default',role:'default',assistantId:null,
    createdAt:now(),updatedAt:now(),messageCount:0,version:1};
  const detail={conversation,messages:[]};
  rooms.set(id,detail);
  return detail;
}
const actions={redact:'gate.content_redacted',mask:'gate.content_masked',block:'gate.content_blocked',
  flag:'gate.content_flagged',require_approval:'gate.approval_requested',warn:'gate.warning_presented',
  confirmed:'gate.warning_confirmed',allow:'chat.message_submitted'};
function record(verdict,action=actions[verdict],reasons=[]){
  audit.unshift({id:uuid(),version:1,occurredAt:now(),category:action.split('.')[0],action,
    actor:user.displayName,actorType:'user',subject:reasons.join(', ') || tenant.name,verdict,
    requestId:uuid(),detail:{matchCount:reasons.length,ruleCount:reasons.length,
      policiesApplied:reasons.map(detector=>({ruleId:detector,ruleName:tr(...labels[detector]),detector,action:verdict}))}});
}
function message(conversationId,role,content,extra={}){
  return {id:uuid(),conversationId,role,content,createdAt:now(),parentMessageId:null,version:1,modelId:null,
    provider:null,gate:null,attachments:[],inputTokens:null,outputTokens:null,costUsd:null,...extra};
}
function notice(result){
  return {decisionId:uuid(),direction:'outbound',action:result.action,protectedItemCount:result.masked,
    userNotice:tr(...labels[result.action+'Text']),detectorCount:result.reasons.length,
    approvalId:result.action==='require_approval'?uuid():null};
}
function sse(frames){
  const body=frames.map(([name,payload],i)=>'id: '+(i+1)+'\nevent: '+name+'\ndata: '+JSON.stringify(payload)+'\n\n').join('');
  return new Response(body,{headers:{'content-type':'text/event-stream'}});
}
function findParent(id){
  for(const detail of rooms.values()){
    const row=detail.messages.find(m=>m.id===id);
    if(row)return row.role==='user'?row:detail.messages.find(m=>m.id===row.parentMessageId);
  }
}
export let overBudget=false;
export function setBudget(value){overBudget=value}
const localOnly=tr('Local policy check only. No model was called. Choose Meeting to play a recorded answer.',
  '這是本機政策檢查，沒有呼叫模型。選「會議提醒」再送出，可播放預錄回覆。',
  '端末内で検査しました。モデルは呼び出していません。「会議案内」を選んで送信すると収録した回答が表示されます。');
async function submit(body,confirmed=false){
  const parent=body.messageId && findParent(body.messageId);
  const text=body.content ?? (recordedQuestions.has(parent?.id)?reminder:parent?.content);
  if(!text?.trim() || text.length>800 || body.mode==='multi_model'||body.fileIds?.length)return unsupported();
  const result=await inspect(text);
  const gate=notice(result);
  const conversationId=parent?.conversationId || body.conversationId || uuid();
  const runId=uuid();
  const question=message(conversationId,'user',result.stopped?'':result.preview,{gate});
  const model=models.find(m=>m.provider===body.provider || m.id===body.modelId) || models[0];
  const replay=text===reminder && result.preview===prompt[language];
  const answer=message(conversationId,'assistant','',{parentMessageId:question.id});
  const run={id:runId,conversationId,userMessageId:question.id,assistantMessageId:answer.id,status:'gating'};
  const frames=[['run.created',{run}]];
  if(result.action==='warn'&&!confirmed){
    const confirmationToken=uuid();
    pending.clear();
    pending.set(confirmationToken,body);
    record('warn',actions.warn,result.reasons);
    return sse([...frames,['gate.notice',{...gate,message:gate.userNotice,confirmationToken}],
      ['run.status',{status:'awaiting_confirmation',runId}]]);
  }
  if(!result.stopped && overBudget){
    record('block','chat.message_stopped');
    return Response.json({error:{code:'BUDGET_HARD_LIMIT',message:'Demo budget exhausted'}},{status:429});
  }
  if(replay){
    const checked=await inspect(providers[models.indexOf(model)].replies[language],'postflight');
    if(checked.stopped)return unsupported();
    recordedQuestions.add(question.id);
    answer.content=checked.preview;
    answer.modelId=model.id;
    answer.provider=model.provider;
  } else if (!result.stopped) {
    answer.content=tr(...labels[confirmed?'confirmedText':result.action+'Text'])+'\n\n'+localOnly;
  }
  const detail=rooms.get(conversationId) || room(conversationId,
    replay?meeting:tr(...labels[result.action]),body.projectId);
  detail.messages.push(question);
  if(!result.stopped)detail.messages.push(answer);
  Object.assign(detail.conversation,{updatedAt:now(),messageCount:detail.messages.length});
  record(result.action,confirmed?actions.confirmed:actions[result.action],result.reasons);
  if(!result.stopped)frames.push(['message.created',{message:answer}],['assistant.delta',{text:answer.content,messageId:answer.id}]);
  frames.push(['run.completed',{runId,conversationId,message:result.stopped?question:answer}]);
  return sse(frames);
}
export async function seed(){
  room('welcome',meeting,project.id);
  await submit({conversationId:'welcome',content:reminder});
  const restricted=room('restricted',tr('Classified document','機密文件','機密文書'));
  await submit({conversationId:restricted.conversation.id,content:'[RESTRICTED]\n'+meeting});
  rooms.get('welcome').conversation.pinned=true;
}
// Show exactly the rules the browser executes, with no editor or approval privileges.
const policyRows=rules.map(({id,detectorKind,action,config},index)=>{
  const name=tr(...labels[detectorKind])+(config.terms?' · '+config.terms.join(', '):'');
  return {id:'rule-'+id,policy_id:'policy-'+id,policy_name:name,detector_id:'detector-'+id,
    detector_key:detectorKind,detector_kind:detectorKind,scope_type:'tenant',scope_id:null,
    direction:'outbound',action,severity:action==='block'?'high':'medium',config_json:JSON.stringify(config),
    enabled:1,priority:100-index,updated_at:Date.now()};
});
const detectors=policyRows.map(row=>({id:row.detector_id,name:row.policy_name,detectorKind:row.detector_kind,
  enabled:true,builtin:row.detector_kind!=='keyword',updatedAt:now(),config:JSON.parse(row.config_json)}));
function ruleMap(params){
  const summary={allow:0,flag:0,warn:0,redact:0,mask:0,block:0,requireApproval:0,notCovered:0};
  const rows=policyRows.map(row=>{
    summary[row.action==='require_approval'?'requireApproval':row.action]++;
    return {detectorId:row.detector_id,key:row.detector_key,name:row.policy_name,kind:row.detector_kind,
      builtin:row.detector_kind!=='keyword',detectorEnabled:true,effectiveAction:row.action,
      covered:true,contributingRuleCount:1};
  });
  return {scopes:{groups:[],models:[]},scope:{type:'tenant',id:null,label:tenant.name},
    direction:params.get('direction')||'outbound',detectors:rows,summary};
}
function violations(){
  return audit.filter(event=>event.category==='gate'&&['require_approval','block'].includes(event.verdict))
    .map(({id,occurredAt,verdict,subject,detail})=>{
      const held=verdict==='require_approval';
      return {id,occurredAt,version:1,status:'open',user:user.displayName,detector:subject.split(', ')[0],action:verdict,
        severity:held?'medium':'high',rule:detail.policiesApplied[0]?.ruleName,direction:'outbound',
        redactedExcerpt:'[REDACTED]',assignee:null,assigneeId:null,approvalOnly:held,approvalId:held?id:null,
        approvalStatus:held?'pending':null,releaseAvailable:false,allowedTransitions:[],comments:[]};
    });
}
function eventList(params){
  const rows=audit.filter(row=>{
    const fields={...row,user:row.actor,detector:row.subject};
    return ['category','action','verdict','actor','user','subject','detector','requestId'].every(k=>
      !params.get(k)||fields[k]?.toLowerCase().includes(params.get(k).toLowerCase()))
      && JSON.stringify(row).toLowerCase().includes((params.get('q')||'').toLowerCase());
  });
  if(params.get('order')==='asc')rows.reverse();
  return page(rows);
}
function admin(path,params) {
  const used=overBudget?50000000:18240000;
  const days=Array.from({length:7},(_,i)=>({bucketStartMs:Date.now()-(6-i)*86400000,value:[37,68,43,71,52,95,80][i]}));
  const stats=models.map((m,i)=>({id:m.id,dimension:m.displayName,label:m.displayName,
    value:[5300000,4500000,4740000,3700000][i],spendMicroUsd:[5300000,4500000,4740000,3700000][i],
    inputTokens:80210,outputTokens:31310,requests:105+i*20,activeUsers:7,errorRate:0}));
  switch(path){
    case '/gate/policies':return page(policyRows.map(row=>({
      id:row.policy_id,name:row.policy_name,description:'',enabled:1,priority:row.priority})));
    case '/admin/groups':return page([]);
    case '/admin/users':return page([user]);
    case '/gate/rules':return page(policyRows);
    case '/admin/compliance':return ruleMap(params);
    case '/admin/custom-terms':return {terms:[{term:'DRAFT',action:'warn'}],counts:{flag:0,warn:1,redact:0,block:0}};
    case '/admin/detectors':return page(detectors);
    case '/admin/violations':return page(violations());
    case '/admin/violations/assignees':return page([]);
    case '/admin/me/capabilities': return caps;
    case '/admin/dashboard':return {requests:540+audit.length,activeUsers:12,tokens:{total:446080},
      spendMicroUsd:18240000,blockedRequests:audit.filter(r=>r.verdict==='block').length,
      pendingApprovals:audit.filter(r=>r.verdict==='require_approval').length,budgetUsedMicroUsd:used,
      budgetLimitMicroUsd:50000000,providerErrorRate:0,dataFreshThrough:now()};
    case '/admin/nudges':return {items:[]};
    case '/admin/analytics/timeseries':return {items:days,granularity:'day'};
    case '/admin/analytics/breakdown':return page(params.get('sort')==='spendMicroUsd'?stats.sort((a,b)=>b.value-a.value):stats);
    case '/admin/analytics/detectors':return page(['pii','secret','source_code'].map((label,i)=>({label,value:12-i*4})));
    case '/admin/models':return page(models.map((m,i)=>({...m,enabledGroupCount:2,isTenantDefault:i===0,requests30d:stats[i].requests,
      spend30d:stats[i].spendMicroUsd,inputPriceMicroUsdPerMillion:m.inputUsdPerMillion*1e6,outputPriceMicroUsdPerMillion:m.outputUsdPerMillion*1e6})));
    case '/admin/providers':return page(models.map(m=>({id:m.provider,provider:m.provider,enabled:true,configured:true,
      credentialSource:'byok',updatedAt:now(),enabledGroups:[tenant.name],errorRate:0})));
    case '/admin/legal-holds':return page([]);
    case '/admin/retention':return page([{id:'sample',dataClass:'conversations',retentionDays:30,legalHold:false}]);
    case '/budgets':return page([{id:'budget',version:1,scope:'tenant',scopeName:tenant.name,period:'monthly',
      metric:'usd',usdLimit:50000000,softLimit:40000000,hardLimit:50000000,currentUsage:used,utilization:used/50000000,capType:'hard',active:true}]);
    case '/audit/events':return eventList(params);
  }
  if(path.startsWith('/gate/rules/'))return policyRows.find(r=>r.id===path.split('/').pop());
  if(path.startsWith('/admin/violations/'))return {item:violations().find(r=>r.id===path.split('/').pop())};
  if(path.startsWith('/audit/events/'))return audit.find(r=>r.id===path.split('/').pop());
}
export async function request(input,init={}){
  const url=new URL(input,'https://demo.invalid');
  if(url.origin!=='https://demo.invalid'||!url.pathname.startsWith('/api/v1/'))return unsupported();
  const path=url.pathname.slice(7);
  const params=url.searchParams;
  const method=init.method||'GET';
  const body=typeof init.body==='string'?JSON.parse(init.body):{};
  const [,resource,id,section]=path.split('/');
  if(method==='GET'){
    const value=admin(path,params);
    if(value)return data(value);
    switch(path){
      case '/deployment':return data({brandName:'Control AI Chat',brandIconUrl:null,canEmail:false});
      case '/deployment/support':return data({support:null});
      case '/models':return data(models);
      case '/assistants':return data([]);
      case '/auth/me':return data({user,tenant,mfa:{enabled:false},membership:{permissions,roles:[],groups:[]},preferences});
      case '/skills':return data(list(skills));
    }
  }
  if(path==='/me/preferences')return data(Object.assign(preferences,body));
  if(resource==='gateway'&&id==='keys'){
    if(method==='POST'){
      const key={id:uuid(),grantId:'demo'};
      demoKeys.push(key);
      record('allow','identity.gateway_key_created');
      return data({token:'DEMO-ONLY-'+key.id.slice(0,8)});
    }
    if(method==='DELETE'){
      const index=demoKeys.findIndex(k=>k.id===section);
      if(index>=0){demoKeys.splice(index,1);record('allow','identity.gateway_key_revoked')}
      return new Response(null,{status:204});
    }
    return data({canManage:false,grants:[{id:'demo',models:models.map(m=>m.displayName)}],keys:demoKeys});
  }
  const threads=[...rooms.values()].map(d=>d.conversation);
  if(resource==='conversations'){
    if(!id)return data(list(threads.filter(r=>r.status===params.get('status') && r.title.toLowerCase().includes((params.get('q')||'').toLowerCase()))
      .sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b.updatedAt.localeCompare(a.updatedAt))));
    if(method==='DELETE'){rooms.delete(id);return new Response(null,{status:204})}
    const thread=rooms.get(id);
    if(!thread)return Response.json({error:{code:'NOT_FOUND'}},{status:404});
    if(method==='PATCH')return data(Object.assign(thread.conversation,body,{version:thread.conversation.version+1}));
    return data(thread);
  }
  if(resource==='projects'){
    if(method==='POST'){
      const created={...project,...body,id:uuid(),conversationCount:0};
      projects.push(created);
      return data(created);
    }
    if(!id)return data(list(projects.map(p=>({...p,conversationCount:threads.filter(t=>t.projectId===p.id&&t.status==='active').length}))));
    if(section==='conversations')return data(list(threads.filter(t=>t.projectId===id)));
    if(section==='files')return data(list([]));
    const item=projects.find(p=>p.id===id);
    if(item)return data(Object.assign(item,body));
  }
  if(resource==='chat'&&id==='runs'&&method==='POST')return submit(body);
  if(resource==='gate'&&id==='confirmations'&&pending.has(section)){
    const draft=pending.get(section);
    pending.delete(section);
    return submit(draft,true);
  }
  return unsupported();
}
