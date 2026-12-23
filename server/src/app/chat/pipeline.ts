import type { TenantContext } from '../../lib/http/index.js';
import type { ApiError,ChatInput,ChatRun,EditResendInput,GateAction,GateDirection,Message,RegenerateInput,StreamEvent,UsageSummary } from '../../shared/api.js';
import { planStreamRelease, StreamProtectionAccumulator, type StreamReplacement } from './stream-release.js';

export interface ChatGateResult { readonly decisionId:string; readonly action:GateAction; readonly direction?:GateDirection; readonly protectedItemCount:number|null; readonly effectiveText:string; readonly replacements?:readonly StreamReplacement[]; readonly message:string; readonly confirmationToken?:string; readonly approvalId?:string; }
export interface ChatReservation { readonly id:string; }
export type ProviderChunk = {readonly type:'text';readonly text:string}|{readonly type:'reasoning';readonly text:string}|{readonly type:'usage';readonly inputTokens:number;readonly outputTokens:number;readonly costUsd:number;readonly finishReason?:FinishReason};
type FinishReason=NonNullable<Extract<StreamEvent,{event:'run.completed'}>['data']['finishReason']>;
export interface ChatPipelineServices {
  createRun(tenant:TenantContext,input:ChatInput|RegenerateInput|EditResendInput,mode:'create'|'regenerate'|'edit-resend',idempotency:{key:string;requestHash:string;method:string;path:string}):Promise<{run:ChatRun;assistant:Message;providerRequest:unknown;outboundText:string;replay?:boolean}>;
  gate(tenant:TenantContext,input:{direction:GateDirection;text:string;runId:string},signal:AbortSignal):Promise<ChatGateResult>;
  reserveBudget(tenant:TenantContext,run:ChatRun):Promise<ChatReservation>;
  heartbeatReservation?(tenant:TenantContext,run:ChatRun,reservation:ChatReservation):Promise<void>;
  dispatchStarted(tenant:TenantContext,run:ChatRun,reservation:ChatReservation):Promise<void>;
  streamProvider(tenant:TenantContext,request:unknown,authorized:{preflightDecisionId:string;reservationId:string;effectiveText:string},signal:AbortSignal):AsyncIterable<ProviderChunk>;
  persistEvent(tenant:TenantContext,runId:string,eventId:number,event:StreamEvent):Promise<void>;
  complete(tenant:TenantContext,run:ChatRun,assistant:Message,text:string,usage:UsageSummary,reservation:ChatReservation,protectedItemCount:number):Promise<Message>;
  fail(tenant:TenantContext,run:ChatRun,reservation:ChatReservation|null,error:ApiError['error'],replay:{partialMessageId:string|null;gateNotice?:Extract<StreamEvent,{event:'gate.notice'}>['data']}):Promise<void>;
  audit(tenant:TenantContext,run:ChatRun,outcome:'success'|'failure'|'denied',metadata:Readonly<Record<string,unknown>>):Promise<void>;
  getRun(tenant:TenantContext,id:string):Promise<ChatRun|null>;
  replay(tenant:TenantContext,id:string,after:number,signal:AbortSignal):AsyncIterable<{id:number;event:StreamEvent}>;
  cancel(tenant:TenantContext,id:string):Promise<'accepted'|'terminal'|'missing'>;
}

export function startReservationHeartbeat(services:ChatPipelineServices,tenant:TenantContext,run:ChatRun,reservation:ChatReservation,signal:AbortSignal,abort:()=>void):()=>void {
  if(!services.heartbeatReservation||signal.aborted)return ()=>{};
  const timer=setInterval(()=>{void services.heartbeatReservation!(tenant,run,reservation).catch(()=>abort());},60_000);
  const stop=()=>{clearInterval(timer);signal.removeEventListener('abort',stop);};
  signal.addEventListener('abort',stop,{once:true});
  return stop;
}

// Both send paths must gate and audit the same output before releasing the final tail.
export async function* streamAuthorized(
  services:ChatPipelineServices,tenant:TenantContext,
  prepared:{run:ChatRun;assistant:Message;providerRequest:unknown},
  pre:ChatGateResult,reservation:ChatReservation,signal:AbortSignal,confirmedWarning:boolean
):AsyncGenerator<StreamEvent>{
    const runId=prepared.run.id,messageId=prepared.assistant.id;
    signal.throwIfAborted();
    if(tenant.gatewayAuthorized&&!tenant.gatewayAuthorized()){
      throw Object.assign(new Error('Gateway assignment withdrawn'),{code:'GATE_BLOCKED'});
    }
    let finishReason:FinishReason|undefined;
    let rawTail='',text='',index=0,lastType:'text'|'reasoning'='text',usage:UsageSummary|null=null;const protection=new StreamProtectionAccumulator<Awaited<ReturnType<typeof services.gate>>>();
    const notice=(result:Awaited<ReturnType<typeof services.gate>>,releasedCount:number):StreamEvent|null=>{
      const effective=protection.observe(result,releasedCount);return effective?{event:'gate.notice',data:{runId,direction:effective.direction??'inbound',action:effective.action,decisionId:effective.decisionId,protectedItemCount:effective.protectedItemCount,message:effective.message}}:null;
    };
    for await (const chunk of services.streamProvider(tenant,prepared.providerRequest,{preflightDecisionId:pre.decisionId,reservationId:reservation.id,effectiveText:pre.effectiveText},signal)) {
      if (chunk.type==='usage') { finishReason=chunk.finishReason;usage={inputTokens:chunk.inputTokens,outputTokens:chunk.outputTokens,totalTokens:chunk.inputTokens+chunk.outputTokens,costUsd:chunk.costUsd,modelId:prepared.assistant.modelId!,provider:prepared.assistant.provider!,budgetWarnings:[]}; continue; }
      // One holdback buffer once served both
      // kinds, so reasoning and answer were concatenated and then cut by code-point count instead of
      // at the boundary between them, and the model's chain-of-thought was persisted as its reply.
      if (chunk.type!==lastType&&rawTail) {
        const boundary=await services.gate(tenant,{direction:'inbound',text:rawTail,runId},signal);
        if (boundary.action==='block'||boundary.action==='require_approval'||boundary.action==='warn'){const gateNotice=notice(boundary,0);if(gateNotice)yield gateNotice;throw Object.assign(new Error('Inbound response blocked'),{code:'GATE_BLOCKED'});}
        const release=planStreamRelease(rawTail,boundary,true),gateNotice=notice(boundary,release.protectedItemCount);if(gateNotice)yield gateNotice;
        if (release.displayText) { if(lastType==='text')text+=release.displayText; yield delta(lastType,runId,messageId,index++,release.displayText); }
        rawTail=release.rawTail;
      }
      rawTail+=chunk.text; lastType=chunk.type;
      const scanned=await services.gate(tenant,{direction:'inbound',text:rawTail,runId},signal);
      if (scanned.action==='block'||scanned.action==='require_approval'||scanned.action==='warn'){const gateNotice=notice(scanned,0);if(gateNotice)yield gateNotice;throw Object.assign(new Error('Inbound response blocked'),{code:'GATE_BLOCKED'});}
      const release=planStreamRelease(rawTail,scanned),gateNotice=notice(scanned,release.protectedItemCount);if(gateNotice)yield gateNotice;
      if (release.displayText) { if(chunk.type==='text')text+=release.displayText; yield delta(lastType,runId,messageId,index++,release.displayText); }
      rawTail=release.rawTail;
    }
    if (!usage) throw new Error('Provider ended without usage');
    const finalScan=await services.gate(tenant,{direction:'inbound',text:rawTail,runId},signal);
    if (finalScan.action==='block'||finalScan.action==='require_approval'||finalScan.action==='warn'){const gateNotice=notice(finalScan,0);if(gateNotice)yield gateNotice;throw Object.assign(new Error('Inbound response blocked'),{code:'GATE_BLOCKED'});}
    const release=planStreamRelease(rawTail,finalScan,true),tail=release.displayText,gateNotice=notice(finalScan,release.protectedItemCount);if(gateNotice)yield gateNotice;if(lastType==='text')text+=tail;
    const completed=await services.complete(tenant,prepared.run,prepared.assistant,text,usage,reservation,protection.protectedItemCount);
    await services.audit(tenant,prepared.run,'success',{inputTokens:usage.inputTokens,outputTokens:usage.outputTokens,costUsdMicros:Math.round(usage.costUsd*1_000_000),...(confirmedWarning?{confirmedWarning:true}:{})});
    if (tail) yield delta(lastType,runId,messageId,index++,tail);
    yield {event:'usage.summary',data:{runId,usage}};
    yield {event:'run.completed',data:{runId,conversationId:prepared.run.conversationId,message:completed,usage,...(finishReason?{finishReason}:{})}};
}

function delta(kind:'text'|'reasoning',runId:string,messageId:string,index:number,text:string):StreamEvent {
  return kind==='text'?{event:'assistant.delta',data:{runId,messageId,index,text}}:{event:'reasoning.delta',data:{runId,messageId,index,text,visibility:'user'}};
}
