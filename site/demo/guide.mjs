// Each entry supplies the routes, the title and a task in EN, zh-TW and JA.
// scripts/pages/readmes.mjs also renders this list into the three READMEs.
export const languages = ['en', 'zh', 'ja'];
export const guide = [
  {
    title:['Everyday chat', '日常對話', '日々のチャット'],
    entries:[
      [['/chat'], ['Choose how to answer', '選擇回答方式', '回答方法を選ぶ'],
        ['Use Auto for routing or pin OpenAI, Anthropic, Google or xAI. Set a tone and role. On supported models, choose a reasoning effort. Stop a reply, retry it or edit your message and send it again.',
         '讓系統自動選模，或指定 OpenAI、Anthropic、Google、xAI。可選語氣、角色，在支援的模型上調整推理強度。回答途中可停止，也能重新產生或編輯原訊息再送出。',
         '自動選択を使うか、OpenAI、Anthropic、Google、xAI を指定します。口調や役割、対応モデルでは推論の強度も選べます。回答の停止、再生成、編集して再送ができます。']],
      [['/chat'], ['Combine several models', '多模型協作', '複数モデルで仕上げる'],
        ['For a proposal, select multi-model mode. Eligible models draft, critique, propose an alternative, refine and consolidate a single answer. The five steps can cost more than a single call.',
         '撰寫提案時可選多模型模式，讓符合資格的模型依序起草、評論、提出替案、修訂、整合為一份答覆。五個步驟可能比單次呼叫花費更多。',
         '提案書なら複数モデルモードで、草案、批評、別案、修正、統合の順に一つの回答を作成できます。5 段階のため単発の呼び出しより費用が増える場合があります。']],
      [['/search','/archived'], ['Find an earlier decision', '找回先前的討論', '過去の議論を探す'],
        ['Rename and pin active threads. Search for a conversation, move finished work to the archive and restore it later. Archiving keeps the thread and its retention policy in effect.',
         '替常用對話改名、釘選，透過搜尋找回討論。結案後可封存，日後再還原。封存仍保留對話並適用原有保留政策。',
         '会話名を変更して固定し、検索から過去の議論を開きます。終了後はアーカイブして後で復元できます。保存期間の設定は引き続き適用されます。']],
      [['/projects','/chat'], ['Work from documents', '按專案整理文件', '資料をプロジェクトで管理'],
        ['Create a project with shared instructions for its conversations. Attach a PDF, DOCX, XLSX, PPTX, TXT, CSV or Markdown file. Extracted text is inspected before it can enter model context.',
         '建立專案，為其中的對話設定共用指示。附加 PDF、DOCX、XLSX、PPTX、TXT、CSV 或 Markdown 檔案，系統會先檢查擷取文字，再納入模型上下文。',
         'プロジェクトの会話に共通の指示を設定します。PDF、DOCX、XLSX、PPTX、TXT、CSV、Markdown を添付すると、抽出したテキストを検査してからモデルに渡します。']],
      [['/skills','/admin/assistants'], ['Reuse a workflow', '重複使用工作流程', '作業を再利用'],
        ['Run a personal or organization skill for a recurring task. For a team assistant, an administrator configures instructions and a model. Drafting from a public URL fetches that page externally.',
         '用個人或組織技能執行例行任務。管理員可為團隊助理設定指示與模型。若選擇從公開網址起草助理，伺服器會連外讀取該頁。',
         '定型作業には個人用または組織用スキルを実行します。管理者はチーム用アシスタントの指示とモデルを設定します。公開 URL から下書きを作ると、そのページを外部から取得します。']]
    ]
  },
  {
    title:['People and costs','成員與費用','メンバーと費用'],
    entries:[
      [['/admin/users','/admin/roles','/admin/groups'], ['Onboard a team', '讓團隊加入', 'メンバーを招待'],
        ['Invite a user or review a community application. After activation, check their role for console permissions and their groups for provider and model access. Test with a member account.',
         '邀請成員或審核社群申請。啟用後，依角色確認管理權限，再依群組授予供應商與模型存取權。用一般成員帳號確認可見範圍。',
         '招待または参加申請の承認後、ロールで管理権限を確認し、グループでプロバイダーとモデルの利用を許可します。一般メンバーとして表示を確認します。']],
      [['/settings','/admin/settings'], ['Personalize and recover access', '偏好設定與帳號復原', '個人設定とアカウント復旧'],
        ['Change language, theme and message metadata display in personal settings. Set up TOTP or sign out. Workspace settings are separate. Configure SMTP for email recovery.',
         '在個人設定切換語言、主題與訊息資訊顯示，設定 TOTP 驗證或登出。工作區設定由管理端另行維護。若要寄送復原信，需設定 SMTP。',
         '個人設定で言語、テーマ、メッセージ情報の表示を変更し、TOTP の設定やログアウトができます。ワークスペース設定は管理画面にあります。メール復旧には SMTP が必要です。']],
      [['/admin/providers','/admin/models'], ['Connect a model', '接上第一個模型', 'モデルを接続'],
        ['Configure the provider credential, enable one model and check its ID, token limits, capabilities and prices. Give a test group access before making it the default. Catalog prices are editable estimates.',
         '設定供應商憑證，啟用一個模型並核對代號、Token 上限、能力及單價。先讓測試群組試用，再設為預設。目錄價格是可調整的估值。',
         'プロバイダーの認証情報を設定し、モデルを一つ有効化します。ID、トークン上限、機能、単価を確認し、テストグループで試してから既定にします。価格は編集できる見積値です。']],
      [['/admin/budgets','/admin/analytics'], ['Keep spending predictable', '掌握預算與用量', '予算と使用量を確認'],
        ['Set warning and hard limits for the intended scope and period. The server reserves funds before dispatch and settles usage afterward. Compare request counts, token use, spend and error rates in analytics.',
         '依範圍與週期設定提醒和硬上限。伺服器送出前先預留費用，完成後結算。到分析頁比較請求數、Token 用量、支出與錯誤率。',
         '対象と期間ごとに警告と上限を設定します。送信前に費用枠を確保し、終了後に精算します。分析画面でリクエスト数、トークン数、支出、エラー率を比較できます。']]
    ]
  },
  {
    title:['Policy and review','政策與審核','ポリシーと審査'],
    entries:[
      [['/admin/detectors','/admin/custom-terms','/admin/policies'], ['Protect a project name', '保護專案代號', 'プロジェクト名を守る'],
        ['Inspect the detector list, add a term such as ORBIT, then choose which rules apply to requests and replies. Try a harmless example and verify the resulting action before widening the scope.',
         '查看偵測器，加入 ORBIT 等自訂詞彙，並設定送出及回覆時適用的規則。先用虛構文字測試處置結果，再擴大適用範圍。',
         '検出器を確認し、ORBIT などの用語を追加して送信時と応答時のルールを設定します。架空の例で動作を確認してから適用範囲を広げます。']],
      [['/admin/compliance','/admin/violations'], ['Review held messages', '處理待審訊息', '保留中のメッセージを審査'],
        ['Check compliance settings and inspect the rule behind a violation. A warning asks the sender to confirm. A held request needs reviewer action. Release depends on the role, MFA and whether the item is still eligible.',
         '核對法遵設定及觸發違規的規則。警告由傳送者確認，待審請求則由審核人員處理。能否放行取決於角色、多因素驗證與該筆請求的狀態。',
         'コンプライアンス設定と違反の原因となったルールを確認します。警告は送信者が確認し、保留は審査担当者が判断します。解除には権限、MFA、対象の状態などの条件があります。']],
      [['/admin','/admin/audit','/admin/assets'], ['Trace a decision', '追查處置原因', '判断の経緯を追う'],
        ['Start with the dashboard, filter audit events and inspect the matching record. Owners and compliance reviewers can export CSV, JSON or NDJSON. The read-only assets view inventories projects and skills.',
         '從總覽找出異常，篩選稽核事件並查看紀錄。擁有者與法遵審核者可匯出 CSV、JSON 或 NDJSON。唯讀資產頁可盤點專案與技能。',
         '概要から監査イベントを絞り込み、該当記録を開きます。所有者とコンプライアンス担当者は CSV、JSON、NDJSON で出力できます。資産画面でプロジェクトとスキルを一覧できます。']],
      [['/admin/retention'], ['Preserve evidence', '保留調查所需資料', '調査に必要なデータを保全'],
        ['Review the retention window. Before expiry, an owner or compliance reviewer can put a legal hold on relevant content and later release it. A hold cannot restore already purged text.',
         '確認資料保留期限。擁有者或法遵審核者可在到期前對相關內容設定法律保存，日後再解除。已清除的文字無法透過法律保存復原。',
         '保存期限を確認します。所有者またはコンプライアンス担当者は期限前に関係するデータを法的保全の対象にし、後から解除できます。消去済みの本文は復元できません。']]
    ]
  },
  {
    title:['Integrations and operations','串接與維運','連携と運用'],
    entries:[
      [['/settings'], ['Connect an application', '串接外部程式', '外部アプリと連携'],
        ['After a grant, create a program key and copy it once. List permitted models, send a multi-turn request and choose JSON or SSE. Files and tool calls need explicit access. Revoke unused keys.',
         '取得授權後建立程式金鑰，當下複製保存。列出允許的模型，送出多輪對話並選擇 JSON 或 SSE 串流。附件和工具呼叫需另授權。不用時請撤銷金鑰。',
         '利用許可を得てプログラムキーを作成し、一度だけ表示される値を保存します。利用可能なモデルを確認し、複数ターンの回答を JSON または SSE で受け取ります。ファイルとツールには別途許可が必要です。不要なキーは失効させます。']],
      [['/settings'], ['Manage gateway access', '管理閘道權限', 'ゲートウェイの権限を管理'],
        ['A delegated owner can allocate upstream slots by priority or randomly, set call, token and cost caps, monitor or block access and reconcile monthly spend when a billing source is configured.',
         '獲委派的擁有者可依優先序或隨機分配上游金鑰，設定次數、Token 與費用上限，監看或封鎖存取。設定帳單來源後可核對當月支出。',
         '委任された所有者は優先順またはランダムに接続先を割り当て、回数、トークン、費用の上限を設定し、監視や遮断を行えます。請求元を設定すると当月分を照合できます。']],
      [['./install.sh','scripts/verify-install.sh'], ['Deploy and verify', '部署與驗收', '導入と確認'],
        ['Choose Docker Compose with Caddy HTTPS or a Cloudflare Tunnel. Save the initial owner password securely. Verify the installation and rehearse restoring the database, uploads and configuration before inviting users.',
         '使用 Docker Compose 搭配 Caddy HTTPS 或 Cloudflare Tunnel。妥善保管初始擁有者密碼，驗證安裝結果，演練資料庫、上傳檔與設定的還原，再邀請成員。',
         'Docker Compose と Caddy HTTPS または Cloudflare Tunnel を使います。初期パスワードを安全に保管し、インストールの検証、データベース、ファイル、設定の復元訓練を済ませてから招待します。']]
    ]
  }
];
