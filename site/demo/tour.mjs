import {languages} from './guide.mjs';
import {labels} from './locales.mjs';
const $ = id => document.getElementById(id);
const requested = new URLSearchParams(location.search).get('lang') || navigator.language;
const lang = ['zh','ja'].find(l => requested.toLowerCase().startsWith(l)) || 'en';
const tr = (...values) => values[languages.indexOf(lang)];
const param = '?lang=' + (lang === 'zh' ? 'zh-TW' : lang);
document.documentElement.lang = lang === 'zh' ? 'zh-Hant' : lang;
document.title = tr(...labels.tour)+' · Control AI Chat';
$('return').href = $('play').href = './'+param;
$('return').textContent = $('play').textContent = tr('Try the demo →','免登入試用 →','デモを試す →');
$('guide').textContent = tr(...labels.guide);
$('guide').href = 'lab.html'+param+'#guide';
$('home').href = '../'+(lang === 'ja' ? '?lang=en' : param);
$('language').value = lang;
$('language').onchange = () => { location.search = '?lang=' + $('language').value; };

const pages = [
  [
    tr('The request','請求進門','リクエスト'),
    tr('Should this go to AI?','同事把這段貼給 AI，\n你會放行嗎？','このまま AI に送れる？'),
    [['01',tr('Write a reminder to','寫一封會議提醒給','会議の案内の宛先は')],['@','mia@studio.invalid'],['02',tr('Friday’s review moved to 3 PM.','週五的審查改到下午三點。','金曜のレビューは午後 3 時に変更。')]],
    tr('AI can draft the reminder without the real address. Check the text before it leaves the workspace.',
      '寫提醒需要會議時間，卻不一定需要收件人的真實信箱。送出之前，先過一道門。',
      '案内文を書くのに本物のアドレスは必要でしょうか。送信前に本文を検査します。')
  ],
  [
    tr('Five checks','門口五查','五つの検査'),
    tr('What is in the text?','同一段文字，\n要看五件事。','文章のどこを見る？'),
    [tr('Personal data and card numbers','個資與信用卡號','個人情報とカード番号'),tr('Credentials and keys','憑證、金鑰與含密碼的連線字串','認証情報とキー'),tr('Source code','原始碼','ソースコード'),tr('Classification headers','文件上的機密等級標記','機密区分のヘッダー'),tr('Hidden instructions','藏在內容裡的指令','本文に紛れた指示')].map((s,i)=>['0'+(i+1),s]),
    tr('Rules can check messages, extracted file text and replies. Detection can miss a match. Test your own data patterns.',
      '訊息、檔案擷取文字、模型回覆都能檢查。規則可能漏判，部署前要用自己的資料格式驗證。',
      '本文、添付から抽出した文章、回答を検査できます。見落としもあるので実際の形式で検証します。')
  ],
  [
    tr('Seven actions','七種處置','七つの処理'),
    tr('A different rule for each risk.','一封草稿和一把金鑰，\n處理方式不一樣。','リスクに応じた処理を選ぶ。'),
    ['allow','flag','redact','mask','warn','block','require_approval'].map((s,i)=>['0'+(i+1),tr(...labels[s])]),
    tr('A draft can prompt a warning. A credential can stop the request. A reviewer can decide on a held item.',
      '草稿先提醒本人，憑證直接攔下，需要判斷的內容就交給審核人員。',
      '下書きは警告、認証情報は遮断。保留した内容は審査担当者が判断します。')
  ],
  [
    tr('Two outcomes','遮蔽與阻擋','二つの結果'),
    tr('Hide the address. Stop the document.','信箱遮掉再送，\n機密文件先停下。','アドレスを隠し、\n機密文書は止める。'),
    [['@','mia@studio.invalid'],['→',tr('Replace with [EMAIL]','換成 [EMAIL]','[EMAIL] に置換')],['!','[RESTRICTED]'],['×',tr('Blocked before dispatch','呼叫模型前就阻擋','送信前に遮断')]],
    tr('Try both examples in the demo. The inputs are checked in your browser. Only the fixed reminder has recorded answers.',
      '到示範頁切換「會議提醒」和「機密文件」。瀏覽器會實際檢查文字，只有固定提醒有預錄回覆。',
      'デモで会議案内と機密文書を切り替えてください。ブラウザーで検査し、固定の会議例だけ収録した回答を表示します。')
  ],
  [
    tr('Audit trail','稽核紀錄','監査ログ'),
    tr('Why did it stop?','剛才那一筆，\n為什麼沒送出去？','なぜ止まったのか？'),
    [['09:20',tr('Member A · redact','成員 A · 已遮蔽信箱','メンバー A · 秘匿')],['09:21',tr('Member A · block','成員 A · 已阻擋機密文件','メンバー A · 遮断')],['09:22',tr('Member B · hold for review','成員 B · 等待審核','メンバー B · 審査待ち')],['↓','CSV  /  JSON  /  NDJSON']],
    tr('Sample events show who, when and why. The audit chain has no external anchor. It cannot guarantee recovery of original text.',
      '範例紀錄看得到人、時間和處置。稽核不保證保留完整原文，雜湊鏈也沒有外部錨點，無法防止整庫重寫。',
      '例では誰がいつ、どの処理を受けたかを示します。全文の復元は保証されず、監査チェーンに外部アンカーはありません。')
  ],
  [
    tr('Per-user budget','每人額度','ユーザー別予算'),
    tr('Reserve first. Settle after.','呼叫前先預留，\n回來再結算。','先に枠を確保し、\n利用後に精算。'),
    [['10',tr('Available','小林的可用額度','利用可能枠')],['−4',tr('Reserved for this call','這次呼叫先預留','今回の確保分')],['+1',tr('Used 3, release 1','實際用了 3，退回 1','実際は 3 消費、1 返却')],['7',tr('Remaining','結算後還剩 7','精算後の残り')]],
    tr('Illustrative units. A hard limit can stop the next request. If actual usage exceeds a reservation, reconcile the difference.',
      '以假設額度示意。碰到硬上限，可在下一筆呼叫前攔下。實際費用若高於預留，仍要核對差額。',
      '架空の単位での例です。上限で次の呼び出しを止められます。実費が確保額を超えた場合は差額を照合します。')
  ],
  [
    tr('Program keys','程式金鑰','プログラムキー'),
    tr('What can a script do?','給程式一把鑰匙，\n也給它一張清單。','プログラムに渡すのは\n権限付きのキー。'),
    [['ID','gw_••••••••'],['✓',tr('One approved model','只准一個指定模型','許可したモデル 1 件')],['×',tr('No uploads or tools','不開放上傳與工具','アップロードとツールは無効')],['↺',tr('Revoke and record','可撤銷，留下稽核事件','失効を監査に記録')]],
    tr('A sample grant. Keep provider credentials on the server. The user sees the issued token once. Up to 20 keys per user.',
      '這是一份授權範例。供應商憑證留在伺服器管理，使用者只看得到一次完整程式金鑰，每人最多 20 把。',
      '権限設定の例です。プロバイダーの認証情報はサーバーで管理し、発行したキーの全文は一度だけ表示します。1 人 20 個まで。')
  ],
  [
    tr('One checkpoint','同一道門','共通のチェックポイント'),
    tr('Where would you draw the line?','人跟程式，\n同一道門，同一本帳。','人にもプログラムにも\n共通のルールを。'),
    [['01',tr('Browser chat','同事在瀏覽器聊天','ブラウザーでチャット')],['02',tr('Compatible API client','相容的程式經由 API 閘道','対応 API クライアント')],['↓',tr('Policy · budget · audit','政策檢查 · 預算 · 稽核','検査 · 予算 · 監査')],['→','Control-AI-Chat / GitHub']],
    tr('Use an enforce grant for supported Chat Completions requests. Self-host with Docker. Permitted text goes to your chosen provider.',
      '程式採相容的 Chat Completions 格式並啟用政策強制執行。Docker 自架，允許送出的文字仍會交給選定的供應商。',
      '対応する Chat Completions と enforce 権限を利用します。Docker で自社運用しても許可された文章は接続先に送信されます。')
  ]
];
const dots = pages.map((p,i) => {
  const a = document.createElement('a');
  a.href = '#'+(i+1);
  a.setAttribute('aria-label',p[0]);
  $('dots').append(a);
  return a;
});
let current;
function show() {
  current = /^[1-8]$/.test(location.hash.slice(1)) ? Number(location.hash.slice(1)) : 1;
  const [name, title, rows, caption] = pages[current-1];
  const card = document.querySelector('article');
  card.dataset.page = current;
  $('kicker').textContent = name;
  $('number').textContent = '0'+current+' / 08';
  document.querySelector('h1').textContent = title;
  $('caption').textContent = caption;
  $('drawing').replaceChildren();
  for (const [marker, text] of rows) {
    const row = document.createElement('div');
    const code = document.createElement('b');
    code.textContent = marker;
    const label = document.createElement('span');
    label.textContent = text;
    row.append(code,label);
    $('drawing').append(row);
  }
  dots.forEach((a,i) => a.setAttribute('aria-current', i+1===current?'step':'false'));
  $('prev').disabled = current === 1;
  $('next').disabled = current === pages.length;
}
$('prev').ariaLabel = tr('Previous','上一張','前へ');
$('next').ariaLabel = tr('Next','下一張','次へ');
$('prev').onclick = () => { location.hash = current-1; };
$('next').onclick = () => { location.hash = current+1; };
window.addEventListener('hashchange',show);
window.addEventListener('keydown', e => {
  if (e.target.matches('select') || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key==='ArrowLeft') $('prev').click();
  if (e.key==='ArrowRight') $('next').click();
});
show();
const deck = document.querySelector('.deck');
let start;
deck.addEventListener('touchstart', e => { start = e.touches.length === 1 ? e.touches[0] : null; }, {passive:true});
deck.addEventListener('touchend', e => {
  if (!start || e.touches.length) return;
  const dx = e.changedTouches[0].clientX - start.clientX;
  const dy = e.changedTouches[0].clientY - start.clientY;
  start = null;
  if (Math.abs(dx) > Math.max(45, Math.abs(dy)*2)) $(dx < 0 ? 'next' : 'prev').click();
});
