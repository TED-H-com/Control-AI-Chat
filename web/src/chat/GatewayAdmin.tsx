import {useState} from 'react';
import {apiFetch,ApiClientError} from '../api.js';
import type {Locale} from '../i18n/types.js';

type Grant={tenantId:string;id:string;userId:string;models:string[];upstreams?:string[];modules?:string[];
  gate?:string;strategy?:string;blocked?:boolean;monitor?:boolean};
type Slot={tenantId:string;id:string;provider:string;priority:number;quota:number;period?:string;tokenLimit?:number;costLimitMicros?:number};
type Named={id:string;name:string};
type Policy={tenantId:string;revision:number;grants:Grant[];upstreams:Slot[];users:Named[];models:(Named&{provider:string})[];
  keys:{id:string;grantId:string;userId:string}[];usage:Record<string,{used:number;tokens:number;costMicros:number}>};
type Statement={spentMicros:number;balanceMicros:number|null;localMicros:number;differenceMicros:number};
const path='/api/v1/gateway/admin';
const labels={
  en:['Manage gateway','Add grant','Save changes','Reload','Remove grant','User','Priority','Requests','Period','Lifetime','Day','Month','Cost (µUSD)','Monitor','Blocked','Monthly statement','Provider','Balance','Difference','Revoke key','Saved','Check your settings or billing connection.','Settings changed. Reload first.','Ask your operator to provision an upstream.','Local','Models','Services','Route','Usage','Unlimited'],
  'zh-TW':['管理閘道','新增授權','儲存設定','重新載入','移除授權','使用者','優先序','請求次數','週期','累計','每日','每月','成本（微美元）','監控','封鎖','本月對帳','供應商','餘額','差額','撤銷金鑰','已儲存','請檢查設定或帳務連線。','設定已變更，請重新載入。','請先由營運端配置上游金鑰。','本機','模型','模組','路由','用量','無上限'],
  'zh-CN':['管理网关','添加授权','保存设置','重新加载','移除授权','用户','优先级','请求次数','周期','累计','每日','每月','费用（微美元）','监控','封锁','本月对账','供应商','余额','差额','撤销密钥','已保存','请检查设置或账务连接。','设置已变更，请重新加载。','请先由运营端配置上游密钥。','本地','模型','模块','路由','用量','无限制'],
  ja:['ゲートウェイ管理','権限を追加','設定を保存','再読み込み','権限を削除','ユーザー','優先度','リクエスト','期間','累計','日','月','費用（µUSD）','監視','ブロック','今月の照合','プロバイダー','残高','差額','キーを失効','保存しました','設定または請求先への接続を確認してください。','設定が変更されました。再読み込みしてください。','運用担当者に上流キーの設定を依頼してください。','ローカル','モデル','モジュール','ルート','使用量','無制限']
} as const;

export function GatewayAdmin({locale,refresh}:{locale:Locale;refresh:()=>Promise<void>}){
  const [open,add,save,reload,remove,user,priority,quota,period,life,day,month,cost,monitor,blocked,billing,provider,balance,difference,revoke,saved,error,conflict,empty,local,models,modules,route,usage,unlimited]=labels[locale];
  const [policy,setPolicy]=useState<Policy>();
  const [statements,setStatements]=useState<Record<string,Statement>>({});
  const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
  async function run(action:()=>Promise<void>){
    setBusy(true);setMessage('');
    try{await action()}catch(e){setMessage(e instanceof ApiClientError&&e.status===409&&!e.body.error.message.includes('billing')?conflict:error)}
    finally{setBusy(false)}
  }
  const load=()=>run(async()=>{setPolicy(await apiFetch<Policy>(path));setStatements({})});
  if(!policy)return <><button type="button" disabled={busy} onClick={load}>{open}</button><p role="status">{message}</p></>;
  const {tenantId,grants,upstreams,revision}=policy;
  function edit(patch:Partial<Policy>){setMessage('');setPolicy({...policy!,...patch})}
  return <form className="gateway-editor" onSubmit={event=>{
    event.preventDefault();
    void run(async()=>{
      setPolicy(await apiFetch<Policy>(path,{method:'PUT',body:JSON.stringify({revision,grants,upstreams})}));
      await refresh();setMessage(saved);
    });
  }}>
    <h3>{open}</h3>
    <fieldset disabled={busy}>
      {!upstreams.length&&<p>{empty}</p>}
      {upstreams.map((slot,i)=>{
        const change=(patch:Partial<Slot>)=>edit({upstreams:upstreams.map((s,j)=>i===j?{...s,...patch}:s)});
        const used=policy.usage[slot.id],statement=statements[slot.id];
        return <fieldset key={slot.id}>
          <legend>{slot.provider} · {slot.id}</legend>
          <label>{period} (UTC)<select name="period" value={slot.period??'lifetime'} onChange={e=>change({period:e.target.value})}>
            <option value="lifetime">{life}</option><option value="day">{day}</option><option value="month">{month}</option>
          </select></label>
          {(['priority','quota','tokenLimit','costLimitMicros'] as const).map((k,j)=><label key={k}>{[priority,quota,'Tokens',cost][j]}
            <input name={k} type="number" min={j===0?undefined:0} step="1" required={j<2} placeholder={unlimited} value={slot[k]??''}
              onChange={e=>change({[k]:e.target.value===''?undefined:e.target.valueAsNumber})}/></label>)}
          {used&&<p>{usage} · {used.used} / {used.tokens} tokens / {used.costMicros} µUSD</p>}
          <button type="button" onClick={()=>void run(async()=>{
            const data=await apiFetch<Statement>(path+'/billing/'+slot.id);
            setStatements({...statements,[slot.id]:data});
          })}>{billing}</button>
          {statement&&<p>{provider} {statement.spentMicros} · {local} {statement.localMicros} · {balance} {statement.balanceMicros??'—'} · {difference} {statement.differenceMicros} µUSD</p>}
        </fieldset>;
      })}
      {grants.map((g,i)=>{
        const change=(patch:Partial<Grant>)=>edit({grants:grants.map((item,j)=>i===j?{...item,...patch}:item)});
        const choice=(k:'upstreams'|'models'|'modules',value:string,label:string)=>{
          const selected=g[k]??(k==='modules'?['models','chat']:[]);
          return <label key={value}><input type="checkbox" value={value} checked={selected.includes(value)}
            onChange={e=>change({[k]:e.target.checked?[...selected,value]:selected.filter(s=>s!==value)})}/>{label}</label>;
        };
        return <fieldset key={i}>
          <legend>{g.id||add}</legend>
          <label>ID<input name="grant" required maxLength={64} pattern="[a-zA-Z0-9_.\\-]+" value={g.id} onChange={e=>change({id:e.target.value})}/></label>
          <label>{user}<select required value={g.userId} onChange={e=>change({userId:e.target.value})}>
            {policy.users.map(u=><option key={u.id} value={u.id}>{u.name} · {u.id.slice(0,8)}</option>)}
          </select></label>
          <label>Gate<select value={g.gate??'enforce'} onChange={e=>change({gate:e.target.value})}>
            <option>enforce</option><option>monitor</option><option>off</option>
          </select></label>
          <label>{route}<select value={g.strategy??'priority'} onChange={e=>change({strategy:e.target.value})}>
            <option>priority</option><option>random</option>
          </select></label>
          <label><input type="checkbox" checked={g.monitor!==false} onChange={e=>change({monitor:e.target.checked})}/>{monitor}</label>
          <label><input type="checkbox" checked={!!g.blocked} onChange={e=>change({blocked:e.target.checked})}/>{blocked}</label>
          <fieldset><legend>{provider}</legend>{upstreams.map(s=>choice('upstreams',s.id,s.provider+' · '+s.id))}</fieldset>
          <fieldset><legend>{modules}</legend>{['chat','models','tools','files'].map(m=>choice('modules',m,m))}</fieldset>
          <fieldset><legend>{models}</legend>{policy.models.map(m=>choice('models',m.id,m.provider+' · '+m.name))}</fieldset>
          <button type="button" onClick={()=>edit({grants:grants.filter((_,j)=>j!==i)})}>{remove}</button>
        </fieldset>;
      })}
      <button type="button" disabled={!upstreams.length} onClick={()=>edit({grants:[...grants,{id:'',tenantId,userId:policy.users[0]?.id??'',models:[],upstreams:[],gate:'enforce'}]})}>{add}</button>
      <button type="submit">{save}</button>
      <button type="button" onClick={load}>{reload}</button>
      {policy.keys.map(k=><p key={k.id}>{k.grantId} · {k.userId.slice(0,8)} · {k.id.slice(0,8)} <button type="button" onClick={()=>void run(async()=>{
        await apiFetch(path+'/keys/'+k.id,{method:'DELETE'});
        edit({keys:policy.keys.filter(v=>v.id!==k.id)});await refresh();
      })}>{revoke}</button></p>)}
    </fieldset>
    <p role="status">{message}</p>
  </form>;
}
