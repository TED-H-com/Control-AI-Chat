import type { Upstream } from './gateway-pool.js';

export async function providerStatement(slot:Upstream,now:number){
  const token=process.env['AI_GATEWAY_BILLING_TOKEN_'+slot.id];
  const adapter=process.env['AI_GATEWAY_BILLING_URL_'+slot.id];
  const keyId=process.env['AI_GATEWAY_BILLING_KEY_ID_'+slot.id];
  if(!token||(!adapter&&(slot.provider!=='openai'||!keyId)))return null;
  const url=new URL(adapter||'https://api.openai.com/v1/organization/costs');
  if(url.protocol!=='https:'||url.username||url.password)throw new Error('Invalid statement endpoint');
  const date=new Date(now);
  url.searchParams.set('start_time',String(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1)/1000));
  url.searchParams.set('end_time',String(Math.ceil(now/1000)));
  const signal=AbortSignal.timeout(8000);
  async function read(){
    const response=await fetch(url,{signal,redirect:'error',headers:{Authorization:'Bearer '+token!,Accept:'application/json'}});
    if(!response.ok||!response.body){
      await response.body?.cancel();
      throw new Error('Statement unavailable');
    }
    const reader=response.body.getReader(),decoder=new TextDecoder();
    let size=0,text='';
    try{
      for(;;){
        const chunk=await reader.read();
        if(chunk.done)break;
        if((size+=chunk.value.byteLength)>1_048_576)throw new Error('Statement too large');
        text+=decoder.decode(chunk.value,{stream:true});
      }
      return JSON.parse(text+decoder.decode());
    }finally{await reader.cancel()}
  }
  if(adapter){
    const {spentMicros,balanceMicros=null}=await read();
    if(!Number.isSafeInteger(spentMicros)||(balanceMicros!==null&&!Number.isSafeInteger(balanceMicros)))throw new Error('Invalid statement');
    return {spentMicros:spentMicros as number,balanceMicros:balanceMicros as number|null};
  }
  url.searchParams.set('api_key_ids',keyId!);
  url.searchParams.set('group_by','api_key_id');
  let total=0;
  for(let i=0;i<10;i++){
    const page=await read();
    if(!Array.isArray(page.data))break;
    for(const bucket of page.data){
      if(!Array.isArray(bucket.results))throw new Error('Invalid bucket');
      for(const row of bucket.results){
        if(row.api_key_id!==keyId||row.amount.currency!=='usd'||!Number.isFinite(row.amount.value))throw new Error('Invalid billing scope');
        total+=row.amount.value;
      }
    }
    const spentMicros=Math.round(total*1_000_000);
    if(page.has_more===false&&Number.isSafeInteger(spentMicros))return {spentMicros,balanceMicros:null};
    if(page.has_more!==true||typeof page.next_page!=='string'||!page.next_page)break;
    url.searchParams.set('page',page.next_page);
  }
  throw new Error('Incomplete statement');
}
