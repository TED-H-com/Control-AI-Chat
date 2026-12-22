import {useCallback,useEffect,useState} from 'react';
import {ApiClientError} from '../api.js';
import {useI18n} from '../i18n/index.js';
import {adminGet,createAdminWrite} from './api.js';
import {formatAdminDate,InlineError} from './components.js';

interface Application {id:string;displayName:string;email:string;requestedAt:number;retry:number}

export function CommunityRegistrations({timeZone,onChanged}:{timeZone:string;onChanged:()=>Promise<void>}){
  const {t,locale}=useI18n();
  const [write,setWrite]=useState(createAdminWrite);
  const [enabled,setEnabled]=useState(false),[mail,setMail]=useState(false);
  const [items,setItems]=useState<Application[]>([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState('');
  const load=useCallback(async()=>{
    try{
      const response=await adminGet<{items:Application[];enabled:boolean;mailConfigured:boolean}>('/admin/registrations');
      setEnabled(response.enabled);setMail(response.mailConfigured);setItems(response.items);
    }catch{setError(t('community.loadError'))}
  },[t]);
  useEffect(()=>{void load()},[load]);
  async function decide(id:string,decision:'approve'|'reject'){
    if(busy)return;
    setBusy(true);setError('');setResult('');
    try{
      await write(`/admin/registrations/${encodeURIComponent(id)}/decision`,'POST',{decision});
      setResult(decision==='approve'?t('community.sent'):t('community.rejected'));
      await onChanged();
    }catch(caught){
      // Retain the intent after a lost response. A confirmed failed delivery needs a fresh dispatch.
      if(caught instanceof ApiClientError&&caught.status===503)setWrite(()=>createAdminWrite());
      setError(t('community.reviewError'));
    }finally{await load();setBusy(false)}
  }
  if(!enabled&&!error&&!result)return null;
  return <section className="ui-card ui-registrations" aria-busy={busy}>
    <h2>{t('community.pending')}</h2>
    {result&&<p role="status">{result}</p>}
    {error&&<InlineError message={error}/>}
    {enabled&&!mail&&<p role="status">{t('community.noMail')}</p>}
    {!items.length&&!error&&<p>{t('community.empty')}</p>}
    <button disabled={busy} onClick={()=>{setError('');setResult('');setBusy(true);void load().finally(()=>setBusy(false))}}>{t('community.refresh')}</button>
    {items.map(row=><div className="ui-registration" role="group" aria-label={row.email} key={row.id}>
      <div><strong><bdi>{row.displayName}</bdi></strong> · <bdi>{row.email}</bdi>
        <br/><small>{formatAdminDate(row.requestedAt,locale,timeZone)}</small></div>
      {!row.retry&&<button disabled={busy} value="reject" onClick={()=>void decide(row.id,'reject')}>{t('community.reject')}</button>}
      <button className="primary" disabled={busy||!mail} value="approve" onClick={()=>void decide(row.id,'approve')}>
        {row.retry?t('community.retry'):t('community.approve')}
      </button>
    </div>)}
  </section>;
}
