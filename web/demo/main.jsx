import '../src/styles/index.css';
import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {AppErrorBoundary} from '../src/AppErrorBoundary';
import {AppearanceProvider} from '../src/appearance/AppearanceProvider';
import {I18nProvider} from '../src/i18n';
import {DeploymentProvider} from '../src/deployment';
import {AdminConsole} from '../src/admin/AdminConsole';
import {ChatApp} from '../src/chat/ChatApp';
import {navigation,locale,openScreen,tr} from './navigation.mjs';
import {labels} from '../../site/demo/locales.mjs';
import {chatPath,meeting,reminder,request,seed,setBudget,overBudget} from './data.mjs';
import './workspace.css';

globalThis.workspace = Object.assign(navigation,{request});
const languageAccount={
  load:async()=>locale,
  save:async next=>window.location.assign('./?lang='+next+(navigation.route.pathname.startsWith('/admin')?'&admin=1':''))
};
const query='?lang='+locale;
const lab='lab.html'+query;
const samples=[
  [tr('Meeting','會議提醒','会議案内'),reminder],
  [tr('Block','機密文件','機密文書'),'[RESTRICTED]\n'+meeting],
  [tr('Warning','草稿警告','警告'),'DRAFT · '+meeting],
  [tr('Hold','等待審核','承認待ち'),'ORBIT · '+meeting]
];
const info=tr('Choose Meeting, pick a provider and send for a recorded reply. Other text stays local. Use fictional data.',
  '點「會議提醒」→ 選供應商 → 送出，查看預錄回答。自訂文字只在本機檢查，請用虛構資料。',
  '会議案内とプロバイダーを選び、送信すると収録済みの回答を表示します。入力は端末内で検査します。架空のデータを使ってください。');
const reset=tr('Reset','重設','リセット');

function insertSample(value){
  const input=document.querySelector('.ui-composer textarea');
  if(!input || input.disabled)return;
  // Use the same input event as a paste, preserving the composer's normal send flow.
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,value);
  input.dispatchEvent(new Event('input',{bubbles:true}));
  input.focus();
}
function applyLimits(){
  for(const element of document.querySelectorAll('.ui-attach-button,input[type=file],.ui-composer option[value=multi_model]')){
    element.disabled=true;
    element.title=tr('Self-hosted only','僅自架版提供','自社運用時のみ');
  }
  const input=document.querySelector('.ui-composer textarea');
  if(input){input.maxLength=800;input.spellcheck=false;input.autocomplete='off'}
}
function DemoLimits(){
  const dialog=useRef(null);
  return <>
    <button className="demo-limits" aria-haspopup="dialog" onClick={()=>dialog.current.showModal()}>
      {tr('Limits','限制','制限')}
    </button>
    <dialog className="demo-details" ref={dialog} aria-labelledby="demo-limit-title">
      <h2 id="demo-limit-title">{tr(...labels.bounds)}</h2>
      <p>{tr(...labels.disabled)}</p>
      <p>{tr('Use fictional data only, up to 800 characters. Changing language, reloading or resetting restores the sample workspace.',
        '請只用虛構資料，每則最多 800 字元。切換語言、重新整理或重設，皆會還原示範工作區。',
        '架空のデータを 800 文字以内でお試しください。言語変更、再読み込み、リセットで初期状態に戻ります。')}</p>
      <button onClick={()=>dialog.current.close()}>{tr('Close','關閉','閉じる')}</button>
    </dialog>
  </>;
}
function Preview(){
  const [path,setPath]=useState(navigation.route.pathname);
  const admin=path.startsWith('/admin');
  const chat=path.startsWith('/chat');
  const audit=path==='/admin/audit';
  const currentChat=useRef('/chat/welcome');
  if(chat)currentChat.current=path;
  useEffect(()=>{
    const sync=()=>setPath(navigation.route.pathname);
    addEventListener('popstate',sync);
    addEventListener('demo-route',sync);
    const observer=new MutationObserver(applyLimits);
    observer.observe(document.getElementById('root'),{childList:true,subtree:true});
    applyLimits();
    return ()=>{observer.disconnect();removeEventListener('popstate',sync);removeEventListener('demo-route',sync)};
  },[]);
  function links(e){
    const path=e.target.closest('a')?.getAttribute('href');
    if(!path || e.defaultPrevented || !path.startsWith('/'))return;
    e.preventDefault();
    openScreen(path);
  }
  return <>
    <div className="demo-bar">
      <div className="demo-links">
        <strong>{tr('Demo','試用','デモ')}</strong>
        <button aria-pressed={chat} onClick={()=>openScreen(chatPath(currentChat.current))}>{tr('Chat','聊天室','チャット')}</button>
        <button aria-pressed={admin&&!audit} onClick={()=>openScreen('/admin')}>{tr('Admin','管理後台','管理画面')}</button>
        <button aria-pressed={audit} onClick={()=>openScreen('/admin/audit')}>{tr('Audit','稽核紀錄','監査')}</button>
        <a href={lab}>{tr('Policy lab','檢查細節','検査詳細')}</a>
        <a href={'tour.html'+query}>{tr('Tour','八步圖解','図解')}</a>
        <span className="demo-spacer"/>
        <DemoLimits/>
        <button onClick={()=>window.location.assign('./'+query)}>{reset}</button>
      </div>
      <div className="demo-hints">
        {chat && <div className="demo-templates">{samples.map(([title,text])=>
          <button key={title} onClick={()=>insertSample(text)}>{title}</button>)}</div>}
        <span>{admin?tr('Read-only demo · Sample usage and events from this tab.','唯讀示範 · 用量為示意數值，稽核包含本頁的操作。','閲覧専用 · 使用量は例です。このタブ内の操作を記録します。'):chat?info:tr('Sample data only. Keys are fictional. Reset to start over.','本頁僅供試用，金鑰為虛構。按「重設」即可重來。','体験用のデータと架空のキーです。リセットで最初に戻ります。')}</span>
        {chat && <label><input type="checkbox" defaultChecked={overBudget} onChange={e=>setBudget(e.target.checked)}/>{tr('Simulate budget limit','模擬額度用完','予算切れ')}</label>}
      </div>
    </div>
    <div className="demo-app" onClick={links}>
      <DeploymentProvider><I18nProvider account={languageAccount}><AppearanceProvider>
        {admin?<AdminConsole/>:<ChatApp/>}
      </AppearanceProvider></I18nProvider></DeploymentProvider>
    </div>
  </>;
}
// Older README links used a fragment on this same document.
function followGuideLink(){
  if(location.hash!=='#guide')return false;
  window.location.replace(lab+'#guide');
  return true;
}
window.addEventListener('hashchange',followGuideLink);
if(!followGuideLink())seed().then(()=>createRoot(document.getElementById('root')).render(<AppErrorBoundary><Preview/></AppErrorBoundary>));
