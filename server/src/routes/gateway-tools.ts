import type { StreamEvent,ToolSpec,ChatMessage } from '../lib/providers/types.js';

type Call={id:string;type:'function';function:{name:string;arguments:string}};
const validName=/^[a-zA-Z0-9_-]{1,64}$/;
const invalid=()=>new Error('Invalid tool protocol');
const validId=(id:string)=>typeof id==='string'&&/^[!-~]{1,200}$/.test(id);
function checkArguments(text:string){
  if(typeof text!=='string')throw invalid();
  const args=JSON.parse(text);
  if(!args||Array.isArray(args)||typeof args!=='object')throw invalid();
}

export class GatewayTools {
  readonly specs:ToolSpec[]=[];
  readonly schema:string;
  readonly calls=new Map<number,Call>();
  private bytes=0;
  private accepted=false;
  private finished=false;
  constructor(input:unknown){
    if(!Array.isArray(input)||!input.length||input.length>32)throw invalid();
    for(const tool of input){
      const fn=tool?.function;
      if(tool?.type!=='function'||typeof fn?.name!=='string'||!validName.test(fn.name)
        ||this.specs.some(x=>x.name===fn.name)||typeof (fn.description??'')!=='string'
        ||fn.parameters?.type!=='object'||Array.isArray(fn.parameters))throw invalid();
      this.specs.push({name:fn.name,description:fn.description??'',inputSchema:fn.parameters,
        execution:'server',timeoutMs:0,maxResultBytes:0});
    }
    this.schema=JSON.stringify(input);
    if(this.schema.length>32768)throw invalid();
  }
  // Pass schemas through preflight and budget estimation with the other history parts.
  authorizedMessages(messages:readonly ChatMessage[]){
    const index=messages.findIndex(m=>m.role==='system'&&m.content[0]?.type==='text'&&m.content[0].text===this.schema);
    if(index<0)throw Object.assign(invalid(),{code:'GATE_BLOCKED'});
    return messages.filter((_,i)=>i!==index);
  }
  receive(event:StreamEvent){
    if(event.type==='finish'){
      this.accepted=!this.finished&&(event.reason==='stop'||event.reason==='tool_call');
      this.finished=true;
    }else if(event.type==='error'||(this.finished&&event.type.startsWith('tool_call_')))throw invalid();
    if(event.type==='tool_call_start'){
      if(this.calls.size>=32||this.calls.has(event.index)||!this.specs.some(t=>t.name===event.name)
        ||!Number.isSafeInteger(event.index)||event.index<0||!validId(event.callId)
        ||[...this.calls.values()].some(c=>c.id===event.callId))throw invalid();
      this.calls.set(event.index,{id:event.callId,type:'function',function:{name:event.name,arguments:''}});
    }else if(event.type==='tool_call_delta'){
      const call=this.calls.get(event.index);
      if(!call||(this.bytes+=Buffer.byteLength(event.argumentsDelta))>131072)throw invalid();
      call.function.arguments+=event.argumentsDelta;
    }
  }
  complete(){
    if(!this.accepted)throw invalid();
    for(const call of this.calls.values()){
      if(!call.function.arguments)call.function.arguments='{}';
      checkArguments(call.function.arguments);
    }
    return JSON.stringify([...this.calls.values()]);
  }
}

// Keep tool exchanges as quoted conversation data. Only the caller executes functions.
export function toolHistory(messages:unknown[]):{role:string;content:string}[]{
  const pending=new Set<string>(),seen=new Set<string>();
  const result:{role:string;content:string}[]=[];
  for(const raw of messages){
    const message=raw as {role:string;content:string;tool_calls?:Call[];tool_call_id?:string};
    if(message?.role==='tool'){
      const id=message.tool_call_id;
      if(!id||!pending.delete(id)||typeof message.content!=='string'||!message.content.trim())throw invalid();
      result.push({role:'user',content:JSON.stringify({tool_call_id:id,result:message.content})});
    }else if(message?.role==='assistant'&&message.tool_calls){
      if(pending.size||!Array.isArray(message.tool_calls)||!message.tool_calls.length||message.tool_calls.length>32
        ||(message.content!=null&&typeof message.content!=='string'))throw invalid();
      for(const call of message.tool_calls){
        if(!validId(call?.id)||seen.has(call.id)||call.type!=='function'
          ||typeof call.function?.name!=='string'||!validName.test(call.function.name))throw invalid();
        checkArguments(call.function.arguments);
        seen.add(call.id);
        pending.add(call.id);
      }
      result.push({role:'assistant',content:JSON.stringify({tool_calls:message.tool_calls,content:message.content})});
    }else{
      if(pending.size)throw invalid();
      result.push(message);
    }
  }
  if(pending.size)throw invalid();
  return result;
}
