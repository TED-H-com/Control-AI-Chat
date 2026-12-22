import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ActiveRun, Skill } from './types.js'; import type { ChatTranslate } from './i18n.js';
export function WarningDialog({open,t,onBack,onConfirm}:{open:boolean;t:ChatTranslate;onBack:()=>void;onConfirm:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const back=useRef<HTMLButtonElement>(null);
  const confirm=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{
    const node=dialog.current;
    if(!open||!node)return;
    const opener=document.activeElement;
    node.showModal();
    back.current?.focus();
    return ()=>{
      node.close();
      if(opener instanceof HTMLElement&&opener.isConnected)opener.focus();
    };
  },[open]);
  if(!open)return null;
  return <dialog ref={dialog} className="ui-modal ui-warning-modal" role="dialog" aria-modal="true" aria-labelledby="warning-title" aria-describedby="warning-body"
    onCancel={event=>{event.preventDefault();onBack()}}
    onKeyDown={event=>{
      if(event.key!=='Tab'||event.altKey||event.ctrlKey||event.metaKey)return;
      const from=event.shiftKey?back.current:confirm.current;
      const to=event.shiftKey?confirm.current:back.current;
      if(!to||event.target!==from)return;
      event.preventDefault();
      to.focus();
    }}>
    <div>
      <h2 id="warning-title">{t('chat.gate.warning.title')}</h2>
      <div id="warning-body"><p>{t('chat.gate.warning.body')}</p><p>{t('chat.gate.warning.next')}</p></div>
      <footer>
        <button ref={back} type="button" className="ui-button ui-secondary" onClick={onBack}>{t('chat.gate.warning.goBack')}</button>
        <button ref={confirm} type="button" className="ui-button ui-primary" onClick={onConfirm}>{t('chat.gate.warning.sendAnyway')}</button>
      </footer>
    </div>
  </dialog>;
}
export function RunWarningDialog({visible,run,t,onBack,onConfirm}:{visible:boolean;run:ActiveRun;t:ChatTranslate;onBack:()=>void;onConfirm:()=>void}){return <WarningDialog open={visible&&run.status==='warning'} t={t} onBack={onBack} onConfirm={onConfirm}/>}
export function SkillDialog({skill,t,onClose,onApply}:{skill:Skill|null;t:ChatTranslate;onClose:()=>void;onApply:(args:Record<string,string>)=>void}){const [values,setValues]=useState<Record<string,string>>({});useEffect(()=>setValues({}),[skill?.id]);if(!skill)return null;return <div className="ui-modal" role="dialog" aria-modal="true" aria-labelledby="skill-dialog-title"><form aria-label={t('chat.skill.parametersForm',{skill:skill.name})} onSubmit={e=>{e.preventDefault();onApply(values)}}><h2 id="skill-dialog-title">{skill.name}</h2><p>{skill.description}</p>{skill.parameters.map(parameter=><label key={parameter.name}>{parameter.description||parameter.name}{parameter.required?<span aria-label={t('chat.skill.required')}> *</span>:''}<input required={parameter.required} maxLength={parameter.maxLength} value={values[parameter.name]??parameter.defaultValue??''} onChange={e=>setValues({...values,[parameter.name]:e.target.value})}/></label>)}<footer><button type="button" className="ui-button ui-secondary" onClick={onClose}>{t('common.cancel')}</button><button className="ui-button ui-primary">{t('chat.skill.invoke')}</button></footer></form></div>}
