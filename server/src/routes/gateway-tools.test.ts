import assert from 'node:assert/strict';
import test from 'node:test';
import {GatewayTools,toolHistory} from './gateway-tools.js';

const tool={type:'function',function:{name:'weather',parameters:{type:'object'}}};
const start={type:'tool_call_start' as const,index:0,callId:'id',name:'weather'};
const call={type:'function',id:'id',function:{name:'weather',arguments:'{}'}};
const result={role:'tool',tool_call_id:'id',content:'Sunny'};

test('provider tool calls require distinct identifiers and a valid index',()=>{
  const tools=new GatewayTools([tool]);
  tools.receive(start);
  assert.throws(()=>tools.receive({...start,index:1}));
  assert.throws(()=>tools.receive({...start,index:-1,callId:'other'}));
  assert.throws(()=>tools.receive({...start,index:3,callId:'bad\nid'}));
  assert.equal(tools.calls.size,1);
});

test('malformed, ambiguous or incomplete function turns never enter quoted history',()=>{
  const turn={role:'assistant',content:null,tool_calls:[call]};
  for(const args of ['[]','1','null','{"unfinished"']){
    assert.throws(()=>toolHistory([{...turn,tool_calls:[{...call,function:{...call.function,arguments:args}}]},result]));
  }
  assert.throws(()=>toolHistory([turn,result,turn,result]));
  assert.throws(()=>toolHistory([turn,{...result,content:''}]));
  assert.throws(()=>toolHistory([turn]));
  assert.throws(()=>toolHistory([turn,result,result]));
  const second={...call,id:'other'};
  const history=toolHistory([{...turn,tool_calls:[call,second]},{...result,tool_call_id:'other'},result]);
  assert.deepEqual(history.map(item=>item.role),['assistant','user','user']);
});

test('only successful terminal provider events authorize function calls',()=>{
  for(const reason of [undefined,'unknown','content_filter','length','stop','tool_call'] as const){
    const tools=new GatewayTools([tool]);
    tools.receive(start);
    tools.receive({type:'tool_call_delta',index:0,callId:'id',argumentsDelta:'{"city":"Taipei"}'});
    if(reason)tools.receive({type:'finish',reason});
    if(reason==='stop'||reason==='tool_call')assert.match(tools.complete(),/Taipei/);
    else assert.throws(()=>tools.complete());
  }
});
