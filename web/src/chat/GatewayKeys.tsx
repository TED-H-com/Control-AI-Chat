import { GatewayAdmin } from './GatewayAdmin.js';
import { useEffect,useState } from 'react';
import { apiFetch } from '../api.js';
import type { Locale } from '../i18n/types.js';

const labels={
  en:['Program keys','Create key','Revoke','Copy now. This key appears only once.','Unable to update keys.','Hide'],
  'zh-TW':['程式金鑰','建立金鑰','撤銷','請立即複製，金鑰只會顯示一次。','無法更新金鑰。','隱藏'],
  'zh-CN':['程序密钥','创建密钥','撤销','请立即复制，密钥只显示一次。','无法更新密钥。','隐藏'],
  ja:['プログラム用キー','キーを作成','失効','今すぐコピーしてください。表示は一度だけです。','キーを更新できません。','隠す']
} as const;
type Listing={canManage:boolean;grants:{id:string;models:string[]}[];keys:{id:string;grantId:string}[]};
const path='/api/v1/gateway/keys';

export function GatewayKeys({locale}:{locale:Locale}){
  const [list,setList]=useState<Listing>();
  const [secret,setSecret]=useState('');
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const [title,create,revoke,copy,error,hide]=labels[locale];
  useEffect(()=>{
    const controller=new AbortController();
    apiFetch<Listing>(path,{signal:controller.signal}).then(setList).catch(()=>{if(!controller.signal.aborted)setFailed(true)});
    return ()=>controller.abort();
  },[]);
  async function change(grant:string,id?:string){
    setFailed(false);
    setBusy(true);
    setSecret('');
    try{
      if(id)await apiFetch(path+'/'+id,{method:'DELETE'});
      else setSecret((await apiFetch<{token:string}>(path,{method:'POST',body:JSON.stringify({grant})})).token);
      setList(await apiFetch<Listing>(path));
    }catch{setFailed(true)}finally{setBusy(false)}
  }
  if(!list?.canManage&&!failed&&!list?.grants.length&&!list?.keys.length)return null;
  return <section className="ui-settings-section">
    <h2>{title}</h2>
    {failed&&<p role="alert">{error}</p>}
    {list?.grants.map(g=><p key={g.id}><strong>{g.id}</strong> · {g.models.join(', ')} <button disabled={busy||!!secret} onClick={()=>void change(g.id)}>{create}</button></p>)}
    {secret&&<p><label>{copy} <input readOnly autoComplete="off" value={secret} onFocus={e=>e.target.select()}/></label> <button onClick={()=>setSecret('')}>{hide}</button></p>}
    {list?.keys.map(k=><p key={k.id}>{k.grantId} · <code>{k.id.slice(0,8)}</code> <button disabled={busy||!!secret} onClick={()=>void change(k.grantId,k.id)}>{revoke}</button></p>)}
    {list?.canManage&&<GatewayAdmin locale={locale} refresh={async()=>{
      setSecret('');setList(await apiFetch<Listing>(path));
    }}/>}
  </section>;
}
