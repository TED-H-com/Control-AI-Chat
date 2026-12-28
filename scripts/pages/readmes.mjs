import { readFileSync, writeFileSync } from 'node:fs';
import { guide, languages } from '../../site/demo/guide.mjs';
import { providers, recorded } from '../../site/demo/samples.mjs';

const copy = [
  [
    'Self-hosted chat and an API gateway for teams. Check text before it leaves, decide which models each group may use, reserve budget and review the decisions in one place.',
    'Try the chat without signing in', 'Project website', 'Deploy with Docker', 'Take the eight-step tour',
    'Open the actual chat interface. Choose **Meeting**, select a provider and send. The address becomes `[EMAIL]` and the recorded answer appears. Send **Block** next, then open **Audit** and click the new event. Use fictional text only. Reset or reload to restore the sample workspace.',
    'The demo runs selected project detectors in your browser. Only the fixed reminder has prerecorded model replies. Edits stay local. The audit trail, budget and key controls are illustrative. No live inference, paid usage, multi-model runs, uploads, tools, account management, real key issuance or persistent storage. Venice, OpenRouter and NVIDIA are available for self-hosting only. The checks can miss sensitive text.',
    'Recorded text models', 'Input / output in USD per million tokens', 'Provider',
    'One low-cost text model per configured provider, selected for short inputs at standard rates. Links lead to provider pricing. The demo incurs no provider charges per visit.',
    'Feature guide', 'Paths below refer to your own installation. Permissions determine which screens are available.',
    'A browser or script must send requests through this deployment for its rules to apply. For API clients, use the supported Chat Completions subset at `/api/gateway/v1` with a program key and an enforce grant. Audit events describe decisions. Do not rely on them to recover the full original message.'
  ],
  [
    '一套給團隊自架的 AI 聊天室與 API 閘道。訊息送出前先檢查，依群組指定可用模型，預留費用並集中記錄處置結果。',
    '免登入體驗聊天室', '專案網站', '用 Docker 自架', '看八步圖解',
    '直接進入實際的聊天室。點「會議提醒」，選一家供應商並按「送出」，看信箱變成 `[EMAIL]` 和該模型的預錄回答。再送一次「機密文件」，進「稽核紀錄」點開最新一筆，查看攔下訊息的規則。請只用虛構資料。按「重設」或重新整理即可還原示範工作區。',
    '示範頁在瀏覽器執行專案的部分偵測器。只有固定的會議範例提供模型預錄回覆，自訂文字留在本機。稽核、額度與金鑰均為模擬。未開放即時推論、付費呼叫、多模型協作、上傳、工具、帳號管理、真實金鑰核發及永久儲存。Venice、OpenRouter、NVIDIA 僅自架版提供。偵測可能漏判。',
    '預錄使用的文字模型', '輸入／輸出單價（每百萬 Token，美元）', '供應商',
    '每家已設定的供應商各選一個適用短文字的低價模型，按標準費率列示。點供應商可核對價格。訪客試用不產生模型費用。',
    '功能指南', '以下路徑屬於自架環境，能看到的畫面依帳號權限而定。',
    '只有經過這套服務的對話與程式請求才套用規則。串接時使用支援的 Chat Completions 子集、`/api/gateway/v1`、程式金鑰與 enforce 授權。稽核事件用來追查處置結果，無法保證還原完整原文。'
  ],
  [
    'チーム向けの自社運用型 AI チャットと API ゲートウェイです。送信前に本文を検査し、グループごとにモデルを許可して、予算の確保と判断の記録を一元化します。',
    'ログイン不要のチャット体験', 'プロジェクトサイト', 'Docker で導入', '8 ステップの図解',
    '実際のチャット画面で「会議案内」とプロバイダーを選んで送信します。メールアドレスが `[EMAIL]` に変わり、収録済みの回答が表示されます。次に「機密文書」を送り、「監査」で最新の記録を開いて遮断したルールを確認します。架空のデータでお試しください。リセットまたは再読み込みで初期状態に戻ります。',
    'デモでは一部の検出器をブラウザーで実行します。収録済み回答は固定の会議例に限ります。編集した文章は端末内で処理します。監査、予算、キーは模擬動作です。リアルタイム推論、課金、複数モデル処理、アップロード、ツール、アカウント管理、実際のキー発行、永続保存は無効です。Venice、OpenRouter、NVIDIA は自社運用時のみ利用できます。検出には見落としもあります。',
    '収録したテキストモデル', '入力／出力単価（100 万トークン当たりの米ドル）', 'プロバイダー',
    '設定済みの各社から短文向けの低価格モデルを一つ選び、標準料金を記載しました。各社のリンクから最新料金を確認できます。デモの閲覧によるモデル利用料は発生しません。',
    '機能ガイド', '以下のパスは導入先のものです。表示される画面は権限によって異なります。',
    'ルールの対象はこのサービスを経由するリクエストです。API は対応する Chat Completions の範囲で `/api/gateway/v1` とプログラムキー、enforce 権限を使います。監査記録から元のメッセージ全文を復元できる保証はありません。'
  ]
];
for (const [i, lang] of languages.entries()) {
  const filename = new URL('../../' + ['README.md','README.zh-TW.md','README.ja.md'][i], import.meta.url);
  const current = readFileSync(filename, 'utf8');
  const [intro,tryIt,home,install,tour,start,limits,models,units,vendor,price,features,paths,boundary] = copy[i];
  const site = 'https://ted-h-com.github.io/Control-AI-Chat/';
  const query = '?lang=' + (lang === 'zh' ? 'zh-TW' : lang);
  const demo = site+'demo/'+query;
  const admin = ['View the admin console','試看管理後台','管理画面を見る'][i];
  const lab = ['Inspect a message step by step','逐步查看檢查細節','検査の詳細を見る'][i];
  const lines = [
    '<!-- demo:start -->',intro,'',
    '**['+tryIt+']('+demo+')** · ['+tour+']('+site+'demo/tour.html'+query+') · ['+home+']('+site+(lang==='ja'?'?lang=en':query)+') · ['+install+'](docs/DEPLOY.md#the-short-path)',
    '',start,'','['+admin+']('+demo+'&admin=1) · ['+lab+']('+site+'demo/lab.html'+query+')',
    '','> '+limits,'','<details>','<summary>'+models+' · '+recorded+'</summary>','',
    '| '+vendor+' | Model ID | '+units+' |','| --- | --- | ---: |',
    ...providers.map(p=>'| ['+p.name+']('+p.source+') | `'+p.model+'` | '+p.rates.map(n=>n.toFixed(2)).join(' / ')+' |'),
    '',price,'','</details>','','## '+features,'',paths,'',boundary
  ];
  for (const {title,entries} of guide) {
    lines.push('', '### '+title[i], '');
    for(const [routes,name,task] of entries) lines.push('- **'+name[i]+'** ('+routes.map(p=>'`'+p+'`').join(' · ')+')','  '+task[i]);
  }
  lines.push('<!-- demo:end -->');
  const next = current.replace(/<!-- demo:start -->[\s\S]*?<!-- demo:end -->/, () => lines.join('\n'));
  if (!next.includes(tryIt)) throw new Error('Missing demo section');
  if (process.argv.includes('--check')) {
    if (next !== current) throw new Error('Run node scripts/pages/readmes.mjs');
  } else writeFileSync(filename, next);
}
