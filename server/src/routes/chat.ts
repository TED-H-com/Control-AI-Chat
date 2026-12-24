import { refreshTenant } from './http.js';
import { Hono } from 'hono';
import { apiError, errorEnvelope } from '../lib/http/index.js';
import { PINNABLE_PROVIDERS, type ChatInput, type ChatMode, type EditResendInput, type GateAction, type RegenerateInput, type StreamEvent } from '../shared/api.js';
import { beginWarningConfirmation, resumeConfirmedRun, type ConfirmRunDependencies } from '../app/chat/confirm-run.js';
import {chatErrorReason,governedPipelineError} from '../app/chat/pipeline-error.js';
export {governedPipelineError} from '../app/chat/pipeline-error.js';
import type { RouteEnv } from './types.js';

import { startReservationHeartbeat,streamAuthorized,type ChatGateResult,type ChatPipelineServices,type ChatReservation } from '../app/chat/pipeline.js';
export type { ChatPipelineServices,ChatGateResult,ChatReservation,ProviderChunk } from '../app/chat/pipeline.js';

const encoder=new TextEncoder();
function chatEventStream(parent:AbortSignal,produce:(signal:AbortSignal,send:(frame:Uint8Array)=>void,abort:()=>void)=>Promise<void>){
  const controller=new AbortController();
  const signal=AbortSignal.any([parent,controller.signal]);
  let cancelled=false;
  return new ReadableStream<Uint8Array>({
    async start(output){
      try{
        await produce(signal,data=>{if(!cancelled)output.enqueue(data)},()=>controller.abort());
        if(!cancelled)output.close();
      }catch(error){
        if(!cancelled)output.error(error);
      }
    },
    cancel(reason){cancelled=true;controller.abort(reason)}
  });
}

function frame(id:number,event:StreamEvent):Uint8Array { return encoder.encode(`id: ${id}\nevent: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`); }
function terminal(action:GateAction):boolean { return action==='block'||action==='warn'||action==='require_approval'; }
function canonical(value:unknown):string { if(value===null||typeof value!=='object')return JSON.stringify(value);if(Array.isArray(value))return`[${value.map(canonical).join(',')}]`;return`{${Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>`${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`; }

export function createChatRoutes(services:ChatPipelineServices,confirmations?:ConfirmRunDependencies):Hono<RouteEnv> {
  const app=new Hono<RouteEnv>();
  for (const [path,mode] of [['/chat/runs','create'],['/chat/runs/regenerate','regenerate'],['/chat/runs/edit-resend','edit-resend']] as const) {
    app.post(path,async c => {
      const initial=c.get('tenant'); if(!initial) return apiError(c,401,'UNAUTHENTICATED','Authentication required');
      if(!initial.principal.permissions.has('chat:use')) return apiError(c,403,'FORBIDDEN','Insufficient permission');
      const idempotencyKey=c.req.header('Idempotency-Key');if(!idempotencyKey) return apiError(c,400,'INVALID_REQUEST','Idempotency-Key is required');
      let input:ChatInput|RegenerateInput|EditResendInput; try { input=await c.req.json<ChatInput|RegenerateInput|EditResendInput>(); } catch { return apiError(c,400,'INVALID_REQUEST','Request body is not valid JSON'); }
      if(input===null||typeof input!=='object'||Array.isArray(input))return apiError(c,400,'INVALID_REQUEST','Request body must be a JSON object');
      const fileIds=(input as {fileIds?:unknown}).fileIds;
      if(Array.isArray(fileIds)&&fileIds.length>10)return apiError(c,422,'VALIDATION_FAILED','fileIds must contain at most 10 attachment ids',{details:{reason:'chat_too_many_attachments'}});
      if(fileIds!==undefined&&(!Array.isArray(fileIds)||fileIds.some(id=>typeof id!=='string')||new Set(fileIds).size!==fileIds.length))
        return apiError(c,422,'VALIDATION_FAILED','fileIds must be a list of unique attachment ids',{details:{reason:'chat_attachments_invalid'}});
      if(mode!=='regenerate'&&(!('content' in input)||typeof input.content!=='string'||input.content.length>100_000||(!input.content.trim()&&(!Array.isArray(fileIds)||fileIds.length===0))))
        return apiError(c,422,'VALIDATION_FAILED','A message must contain text or at least one attachment',{details:{reason:'chat_message_empty'}});
      const reasoningEffort=(input as {reasoningEffort?:unknown}).reasoningEffort;
      if(reasoningEffort!==undefined&&(typeof reasoningEffort!=='string'||!['low','medium','high'].includes(reasoningEffort)))return apiError(c,422,'VALIDATION_FAILED','reasoningEffort must be low, medium, or high',{details:{reason:'chat_option_invalid'}});
      const tone=(input as {tone?:unknown}).tone;
      if(tone!==undefined&&(typeof tone!=='string'||!['default','concise','detailed','formal','friendly'].includes(tone)))return apiError(c,422,'VALIDATION_FAILED','tone must be default, concise, detailed, formal, or friendly',{details:{reason:'chat_option_invalid'}});
      const role=(input as {role?:unknown}).role;
      if(role!==undefined&&(typeof role!=='string'||!['default','coach','creative','critic','debate','support'].includes(role)))return apiError(c,422,'VALIDATION_FAILED','role must be default, coach, creative, critic, debate, or support',{details:{reason:'chat_option_invalid'}});
      const assistantId=(input as {assistantId?:unknown}).assistantId;
      if(assistantId!==undefined&&assistantId!==null&&(typeof assistantId!=='string'||assistantId.length!==36))return apiError(c,422,'VALIDATION_FAILED','assistantId must be a 36-character id',{details:{reason:'chat_option_invalid'}});
      const chatMode=(input as {mode?:unknown}).mode;
      if(chatMode!==undefined&&(typeof chatMode!=='string'||!['auto','single','multi_model'].includes(chatMode)))return apiError(c,422,'VALIDATION_FAILED','mode must be auto, single, or multi_model',{details:{reason:'chat_option_invalid'}});
      if('family' in input)return apiError(c,422,'VALIDATION_FAILED','family is not a valid field; use provider',{details:{reason:'chat_option_invalid'}});
      const provider=(input as {provider?:unknown}).provider;
      if(provider!==undefined&&!(PINNABLE_PROVIDERS as readonly unknown[]).includes(provider))return apiError(c,422,'VALIDATION_FAILED','provider must be openai, anthropic, google, or xai',{details:{reason:'chat_option_invalid'}});
      const modelId=(input as {modelId?:unknown}).modelId;
      if(modelId!==undefined&&(typeof modelId!=='string'||!modelId.trim()))return apiError(c,422,'VALIDATION_FAILED','modelId must be a non-empty model id',{details:{reason:'chat_option_invalid'}});
      if(chatMode==='single'&&modelId===undefined&&provider===undefined)return apiError(c,422,'VALIDATION_FAILED','single mode requires a modelId or provider',{details:{reason:'chat_single_target_required'}});
      if(chatMode==='multi_model'&&(modelId!==undefined||provider!==undefined))return apiError(c,422,'VALIDATION_FAILED','multi_model chooses its own fast models',{details:{reason:'chat_multi_model_target_refused'}});
      const requestMode=(chatMode??'auto') as ChatMode;
      const requestHash=await crypto.subtle.digest('SHA-256',encoder.encode(canonical(input))).then(bytes=>Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join(''));
      const tenant=refreshTenant(c,'chat:use');
      if(tenant instanceof Response)return tenant;
      let prepared;try{prepared=await services.createRun(tenant,input,mode,{key:idempotencyKey,requestHash,method:'POST',path:c.req.path});}catch(error){
        if(error instanceof Error&&error.message==='IDEMPOTENCY_KEY_REUSED')return apiError(c,409,'INVALID_REQUEST','Idempotency-Key was already used with a different request',{details:{reason:'chat_idempotency_reused'}});
        const code=typeof error==='object'&&error!==null&&'code' in error?String(error.code):'';
        const ownReason=chatErrorReason(error);
        if(code==='RESOURCE_NOT_FOUND')return apiError(c,404,'RESOURCE_NOT_FOUND',error instanceof Error?error.message:'Resource was not found',ownReason?{details:{reason:ownReason}}:undefined);
        if(code==='VALIDATION_FAILED')return apiError(c,422,'VALIDATION_FAILED',error instanceof Error?error.message:'Request is not valid',ownReason?{details:{reason:ownReason}}:undefined);
        if(code==='model_not_allowed'||code==='provider_not_allowed'||code==='no_models_available'||code==='MODEL_NOT_ALLOWED'){
          const mapped=governedPipelineError(error,tenant.requestId,false,requestMode);
          return apiError(c,422,'MODEL_NOT_ALLOWED',error instanceof Error?error.message:'No eligible model is available',mapped.details?{details:mapped.details}:undefined);
        }
        throw error;
      }
      if(prepared.replay){const stream=chatEventStream(c.req.raw.signal,async(signal,send)=>{
        for await(const item of services.replay(tenant,prepared.run.id,0,signal))send(frame(item.id,item.event));
      });return new Response(stream,{status:200,headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no','X-API-Version':'1','X-Request-Id':tenant.requestId}});}
      let eventId=0; let lastWrite=Date.now(); let closed=false;
      const stream=chatEventStream(c.req.raw.signal,async(signal,send,abort)=>{
        const emit=async(event:StreamEvent):Promise<void>=>{ if(closed)return; const id=++eventId; await services.persistEvent(tenant,prepared.run.id,id,event); send(frame(id,event)); lastWrite=Date.now(); };
        let reservation:ChatReservation|null=null,delivered=0,stopHeartbeat:(()=>void)|undefined;
        const heartbeat=setInterval(()=>{
          const now=Date.now();
          if(!closed&&now-lastWrite>=15_000){send(encoder.encode(`: keepalive ${now}\n\n`));lastWrite=now;}
        },1000);
        try {
          await emit({event:'run.created',data:{run:prepared.run}}); await emit({event:'run.status',data:{runId:prepared.run.id,status:'gating'}});
          signal.throwIfAborted();
          const pre=await services.gate(tenant,{direction:'outbound',text:prepared.outboundText,runId:prepared.run.id},signal);
          const emitGateNotice=async(result:ChatGateResult):Promise<Extract<StreamEvent,{event:'gate.notice'}>|null>=>{
            if(result.action==='allow'||result.action==='flag')return null;
            const notice:Extract<StreamEvent,{event:'gate.notice'}>={event:'gate.notice',data:{runId:prepared.run.id,direction:result.direction??'outbound',action:result.action,
              decisionId:result.decisionId,protectedItemCount:result.protectedItemCount,message:result.message,
              ...(result.confirmationToken?{confirmationToken:result.confirmationToken}:{}),...(result.approvalId?{approvalId:result.approvalId}:{})}};
            await emit(notice);return notice;
          };
          const preflightNotice=await emitGateNotice(pre);
          if(terminal(pre.action)) {
            if(pre.action==='warn') await emit({event:'run.status',data:{runId:prepared.run.id,status:'awaiting_confirmation'}});
            else if(pre.action==='require_approval') await emit({event:'run.status',data:{runId:prepared.run.id,status:'awaiting_approval'}});
            else { const error=errorEnvelope('GATE_BLOCKED','The request was blocked by policy',tenant.requestId).error; await services.fail(tenant,prepared.run,null,error,{partialMessageId:null,...(preflightNotice?{gateNotice:preflightNotice.data}:{})}); await services.audit(tenant,prepared.run,'denied',{decisionId:pre.decisionId}); await emit({event:'run.failed',data:{runId:prepared.run.id,error,partialMessageId:null}}); }
            return;
          }
          signal.throwIfAborted();
          reservation=await services.reserveBudget(tenant,prepared.run);
          stopHeartbeat=startReservationHeartbeat(services,tenant,prepared.run,reservation,signal,abort);
          await services.dispatchStarted(tenant,prepared.run,reservation);
          await emit({event:'run.status',data:{runId:prepared.run.id,status:'streaming'}}); await emit({event:'message.created',data:{runId:prepared.run.id,message:prepared.assistant}});
          for await(const event of streamAuthorized(services,tenant,prepared,pre,reservation,signal,false)){
            if(event.event==='assistant.delta'||event.event==='reasoning.delta')for(const _ of event.data.text)delivered++;
            await emit(event);
          }
        } catch(error) {
          const cancelled=signal.aborted; const api=governedPipelineError(error,tenant.requestId,cancelled,requestMode);
          await services.fail(tenant,prepared.run,reservation,api,{partialMessageId:prepared.assistant.id});
          // Streaming means deltas reach the user before the completion record can be written --
          // a completion cannot be audited before it completes. So when the completion append
          // fails, this failure append is the only durable trace that the run delivered anything.
          // Swallowing it silently left a run that had already streamed text to a user with no
          // record in the audit chain and none in `messages` either. The audit store is usually
          // the thing that is down, so there is nowhere durable left to write: log loudly enough
          // that the gap is reconstructible from the journal instead of vanishing.
          try{await services.audit(tenant,prepared.run,'failure',{cancelled});}
          catch(auditError){console.error(`AUDIT GAP run=${prepared.run.id} tenant=${tenant.principal.tenantId} deliveredCodePoints=${delivered}: the run streamed output but no completion or failure record could be written`,auditError);}
          if(cancelled) await emit({event:'run.cancelled',data:{runId:prepared.run.id,partialMessageId:prepared.assistant.id,usage:null}}); else await emit({event:'run.failed',data:{runId:prepared.run.id,error:api,partialMessageId:prepared.assistant.id}});
        } finally { closed=true;clearInterval(heartbeat);stopHeartbeat?.(); }
      });
      return new Response(stream,{status:200,headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no','X-API-Version':'1','X-Request-Id':tenant.requestId}});
    });
  }
  app.get('/chat/runs/:id/events',async c=>{
    const tenant=c.get('tenant');if(!tenant)return apiError(c,401,'UNAUTHENTICATED','Authentication required');
    const raw=c.req.header('Last-Event-ID')??c.req.query('after')??'0';const after=Number(raw);if(!Number.isInteger(after)||after<0)return apiError(c,400,'INVALID_REQUEST','Invalid event cursor');
    if(!await services.getRun(tenant,c.req.param('id')))return apiError(c,404,'RESOURCE_NOT_FOUND','Run not found');
    const stream=chatEventStream(c.req.raw.signal,async(signal,send)=>{
        for await(const item of services.replay(tenant,c.req.param('id'),after,signal))send(frame(item.id,item.event));
      });
    return new Response(stream,{headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no'}});
  });
  // Confirming a warning resumes the run the warning stopped, so it answers with the same event
  // stream the original send would have produced — which is why it cannot be a catalog route.
  // No Idempotency-Key: the confirmation token is single use, and that is the replay protection.
  if(confirmations) app.post('/gate/confirmations/:token',async c=>{
    if(!c.get('tenant'))return apiError(c,401,'UNAUTHENTICATED','Authentication required');
    // Like a catalog write, the confirmation carries a recheck its write transaction runs.
    const tenant=refreshTenant(c,'chat:use');
    if(tenant instanceof Response)return tenant;
    const begun=await beginWarningConfirmation(confirmations,tenant,c.req.param('token'));
    if(!begun.ok)return apiError(c,begun.status,begun.code,begun.message);
    let eventId=0,lastWrite=Date.now(),closed=false;
    const stream=chatEventStream(c.req.raw.signal,async(signal,send)=>{
      const heartbeat=setInterval(()=>{if(!closed&&Date.now()-lastWrite>=15_000){send(encoder.encode(`: keepalive ${Date.now()}\n\n`));lastWrite=Date.now();}},1000);
      try{ for await(const event of resumeConfirmedRun(confirmations,tenant,begun.prepared,signal)){
        const id=++eventId;await services.persistEvent(tenant,begun.prepared.run.id,id,event);send(frame(id,event));lastWrite=Date.now(); } }
      finally{ closed=true;clearInterval(heartbeat); }
    });
    return new Response(stream,{status:200,headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no','X-API-Version':'1','X-Request-Id':tenant.requestId}});
  });
  return app;
}
