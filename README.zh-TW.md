# Control AI Chat

[English](README.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md)

<!-- demo:start -->
一套給團隊自架的 AI 聊天室與 API 閘道。訊息送出前先檢查，依群組指定可用模型，預留費用並集中記錄處置結果。

**[免登入體驗聊天室](https://ted-h-com.github.io/Control-AI-Chat/demo/?lang=zh-TW)** · [看八步圖解](https://ted-h-com.github.io/Control-AI-Chat/demo/tour.html?lang=zh-TW) · [專案網站](https://ted-h-com.github.io/Control-AI-Chat/?lang=zh-TW) · [用 Docker 自架](docs/DEPLOY.md#the-short-path)

直接進入實際的聊天室。點「會議提醒」，選一家供應商並按「送出」，看信箱變成 `[EMAIL]` 和該模型的預錄回答。再送一次「機密文件」，進「稽核紀錄」點開最新一筆，查看攔下訊息的規則。請只用虛構資料。按「重設」或重新整理即可還原示範工作區。

[試看管理後台](https://ted-h-com.github.io/Control-AI-Chat/demo/?lang=zh-TW&admin=1) · [逐步查看檢查細節](https://ted-h-com.github.io/Control-AI-Chat/demo/lab.html?lang=zh-TW)

> 示範頁在瀏覽器執行專案的部分偵測器。只有固定的會議範例提供模型預錄回覆，自訂文字留在本機。稽核、額度與金鑰均為模擬。未開放即時推論、付費呼叫、多模型協作、上傳、工具、帳號管理、真實金鑰核發及永久儲存。Venice、OpenRouter、NVIDIA 僅自架版提供。偵測可能漏判。

<details>
<summary>預錄使用的文字模型 · 2026-12-28</summary>

| 供應商 | Model ID | 輸入／輸出單價（每百萬 Token，美元） |
| --- | --- | ---: |
| [OpenAI](https://developers.openai.com/api/docs/models/gpt-6-luna) | `gpt-6-luna` | 0.10 / 0.50 |
| [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) | `claude-haiku-5-5` | 0.10 / 0.50 |
| [Google](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.1-flash-lite) | `gemini-3.1-flash-lite` | 0.25 / 1.50 |
| [xAI](https://docs.x.ai/developers/models/grok-4.3) | `grok-4.3` | 1.25 / 2.50 |

每家已設定的供應商各選一個適用短文字的低價模型，按標準費率列示。點供應商可核對價格。訪客試用不產生模型費用。

</details>

## 功能指南

以下路徑屬於自架環境，能看到的畫面依帳號權限而定。

只有經過這套服務的對話與程式請求才套用規則。串接時使用支援的 Chat Completions 子集、`/api/gateway/v1`、程式金鑰與 enforce 授權。稽核事件用來追查處置結果，無法保證還原完整原文。

### 日常對話

- **選擇回答方式** (`/chat`)
  讓系統自動選模，或指定 OpenAI、Anthropic、Google、xAI。可選語氣、角色，在支援的模型上調整推理強度。回答途中可停止，也能重新產生或編輯原訊息再送出。
- **多模型協作** (`/chat`)
  撰寫提案時可選多模型模式，讓符合資格的模型依序起草、評論、提出替案、修訂、整合為一份答覆。五個步驟可能比單次呼叫花費更多。
- **找回先前的討論** (`/search` · `/archived`)
  替常用對話改名、釘選，透過搜尋找回討論。結案後可封存，日後再還原。封存仍保留對話並適用原有保留政策。
- **按專案整理文件** (`/projects` · `/chat`)
  建立專案，為其中的對話設定共用指示。附加 PDF、DOCX、XLSX、PPTX、TXT、CSV 或 Markdown 檔案，系統會先檢查擷取文字，再納入模型上下文。
- **重複使用工作流程** (`/skills` · `/admin/assistants`)
  用個人或組織技能執行例行任務。管理員可為團隊助理設定指示與模型。若選擇從公開網址起草助理，伺服器會連外讀取該頁。

### 成員與費用

- **讓團隊加入** (`/admin/users` · `/admin/roles` · `/admin/groups`)
  邀請成員或審核社群申請。啟用後，依角色確認管理權限，再依群組授予供應商與模型存取權。用一般成員帳號確認可見範圍。
- **偏好設定與帳號復原** (`/settings` · `/admin/settings`)
  在個人設定切換語言、主題與訊息資訊顯示，設定 TOTP 驗證或登出。工作區設定由管理端另行維護。若要寄送復原信，需設定 SMTP。
- **接上第一個模型** (`/admin/providers` · `/admin/models`)
  設定供應商憑證，啟用一個模型並核對代號、Token 上限、能力及單價。先讓測試群組試用，再設為預設。目錄價格是可調整的估值。
- **掌握預算與用量** (`/admin/budgets` · `/admin/analytics`)
  依範圍與週期設定提醒和硬上限。伺服器送出前先預留費用，完成後結算。到分析頁比較請求數、Token 用量、支出與錯誤率。

### 政策與審核

- **保護專案代號** (`/admin/detectors` · `/admin/custom-terms` · `/admin/policies`)
  查看偵測器，加入 ORBIT 等自訂詞彙，並設定送出及回覆時適用的規則。先用虛構文字測試處置結果，再擴大適用範圍。
- **處理待審訊息** (`/admin/compliance` · `/admin/violations`)
  核對法遵設定及觸發違規的規則。警告由傳送者確認，待審請求則由審核人員處理。能否放行取決於角色、多因素驗證與該筆請求的狀態。
- **追查處置原因** (`/admin` · `/admin/audit` · `/admin/assets`)
  從總覽找出異常，篩選稽核事件並查看紀錄。擁有者與法遵審核者可匯出 CSV、JSON 或 NDJSON。唯讀資產頁可盤點專案與技能。
- **保留調查所需資料** (`/admin/retention`)
  確認資料保留期限。擁有者或法遵審核者可在到期前對相關內容設定法律保存，日後再解除。已清除的文字無法透過法律保存復原。

### 串接與維運

- **串接外部程式** (`/settings`)
  取得授權後建立程式金鑰，當下複製保存。列出允許的模型，送出多輪對話並選擇 JSON 或 SSE 串流。附件和工具呼叫需另授權。不用時請撤銷金鑰。
- **管理閘道權限** (`/settings`)
  獲委派的擁有者可依優先序或隨機分配上游金鑰，設定次數、Token 與費用上限，監看或封鎖存取。設定帳單來源後可核對當月支出。
- **部署與驗收** (`./install.sh` · `scripts/verify-install.sh`)
  使用 Docker Compose 搭配 Caddy HTTPS 或 Cloudflare Tunnel。妥善保管初始擁有者密碼，驗證安裝結果，演練資料庫、上傳檔與設定的還原，再邀請成員。
<!-- demo:end -->

## 資料會傳到哪裡

員工可在同一個工作空間使用支援的模型目錄。公司可控制各群組能使用哪些已設定模型、
費用多少，以及稽核人員看得到什麼。除了所選功能必須使用的對外連線，應用程式內容都留在您的
基礎架構：已設定模型供應商的 API 要求；透過 SMTP 將設定與重設連結寄到使用者自己的信箱；
管理員要求從網址撰寫助理時，擷取一個公開網頁；標準模式下 Caddy 的 ACME 流量；以及
Tunnel 模式下的 Cloudflare Tunnel 流量。

> **請使用自己的模型供應商憑證。系統會將完整憑證加密儲存在部署的資料庫中，API 絕不會完整回傳。**

## 它做什麼

在瀏覽器聊天中，每個提示詞在送到供應商之前都會受檢查，每個回覆在送到使用者之前也會受檢查。

```
瀏覽器 → 前置閘道 → 預算保留 → 供應商 → 後置閘道 → 使用者
             │            │                   │
             └────────────┴──── 稽核紀錄（雜湊鏈） ┘
```

- **閘道**會偵測電子郵件地址、電話號碼、支付卡號碼與國民身分識別號碼等個人識別資料；API 金鑰與私密金鑰等機密憑證；
  原始碼；`RESTRICTED` 與 `CONFIDENTIAL` 等明確分類標頭；以及提示詞注入。接著套用處置：`允許` → `標記` →
  `遮蔽` → `替換` → `警告` → `阻擋` → `需經核准`。遮蔽是單向處理：保留語境的佔位符會傳給供應商並留在回覆中，不會還原成原文。
- **稽核紀錄**只能附加，且以雜湊鏈串接，因此篡改可被偵測，而不只是被勸阻。工作空間擁有者與法遵審核者
  可匯出 CSV、JSON 或 NDJSON 檔案。系統沒有外部雜湊錨點；如果攻擊者能改寫整個資料庫並重算鏈結，
  就不在這項保證範圍內。
- **預算引擎**在呼叫供應商前保留費用，並在事後結算實際用量，即使使用者在回覆途中關閉分頁也一樣。
  如果結算金額高於保留額，系統會記錄並標示需要對帳，不會隱瞞。
- **存取控制**以群組為單位，同時涵蓋模型與供應商；因此可以讓某個團隊使用 Anthropic 但不能使用
  OpenAI，或只能使用較便宜的模型。
- **模型存取**只使用 API。內建供應商為 OpenAI、Anthropic、Google、xAI、Venice、OpenRouter 與 NVIDIA；
  管理員也可設定通過驗證的公開 HTTPS 基底網址。
- **上傳檔案**可從 PDF、DOCX、XLSX、PPTX、純文字、CSV 與 Markdown 擷取文字。擷取出的文字會先
  通過閘道，才會傳給模型。
- **資料保留**以有上限的每小時批次執行，直到清完各工作空間的積壓。超過工作空間保留期限的對話標題、
  訊息文字與上傳檔案內容會被銷毀，資料列、時間戳與稽核事件則會保留。工作空間擁有者或法遵審核者可在「保留政策」
  畫面建立或解除法律保存，範圍可為整個工作空間、使用者、對話及其附件、專案，或以工作空間時區計算的
  日期範圍。管理員不能建立或解除法律保存。銷毀資料的語句會再次檢查法律保存，因此最後一刻才建立的
  法律保存仍然有效。

## 社群申請與人工審核

在伺服器環境將 `COMMUNITY_TENANT_SLUG` 設為一個既有且啟用中的工作區代稱，重啟服務。留空會關閉註冊。
設定 SMTP 和預設群組的模型供應商。在建置好的 `server/` 目錄執行 `node dist/scripts/community-check.js`。
結束碼 2 代表缺少必要設定，包含已儲存的供應商憑證所用的金鑰版本不在目前設定中。這項檢查不會寄信或呼叫付費模型。

1. 分享 `/login?register=community`，申請人填寫姓名和電子郵件。
2. 在 `/admin/users` 逐筆確認身分，選擇拒絕或核准並寄送邀請。清單可翻頁。未審申請 30 天後失效，遭拒者 24 小時後可重新申請。
3. 核准後，申請人須透過信中有效期 7 天 的一次性連結設定密碼，才能以一般會員登入。寄送失敗或連結逾期，可在審核清單重寄。程式金鑰另行授權。

本機 SQLite 模擬 5 萬筆已拒絕及 100 筆待審資料，暖機後查詢首頁 100 次，中位數由 5.42 毫秒降至 0.178 毫秒。
完成後端和前端建置後，在 `server/` 執行下列指令，用模擬郵件和模型驗證申請、聊天、串流及撤銷金鑰。

```sh
node scripts/community-smoke.mjs
CHROMIUM=/path/to/chromium node scripts/community-audit.mjs
```

## 程式金鑰與聊天閘道

營運端可授權工作區擁有者在「設定 → 程式金鑰 → 管理閘道」分配模型與上游金鑰，設定監控、封鎖、政策，以及累計、每日或每月的次數、Token 與費用上限，並核對本月帳單。使用者可建立與撤銷只顯示一次的金鑰。程式可傳送多輪訊息、接收 SSE 串流，並依授權上傳專案附件或執行工具呼叫。請參閱[伺服器設定與呼叫範例](README.md#program-keys-and-the-chat-gateway)。

帳號遭停權或除役時，系統會永久撤銷該使用者的所有程式金鑰。使用者註冊、更換或移除多因素驗證（MFA）用的驗證器時也一樣。只開始設定而未完成驗證時，金鑰仍有效。重新啟用帳號無法恢復舊金鑰，請建立新金鑰並更新各程式的設定。稽核紀錄會逐筆記載金鑰的建立與撤銷，以及透過管理 API 儲存的閘道設定變更。

## 帳號與存取復原

登入使用本機帳號：密碼、選用的 TOTP 多因素驗證，以及針對重複失敗的帳號鎖定。

- 工作空間擁有者或管理員在「使用者」畫面建立帳號。主控台會顯示一次性設定連結，有效期為 7 天；如已設定
  SMTP，也會以電子郵件寄出。受邀者在 `/setup` 設定密碼後即可登入。
- 工作空間擁有者可為任何其他人建立有效期 24 小時的重設連結；管理員只能為一般成員建立。沒有人可以為自己建立連結。
- 設定 SMTP 後，登入畫面會顯示「忘記密碼？」。無論信箱是否存在，回應都相同；系統會寄給使用中的帳號一個
  有效期 1 小時的重設連結，每位使用者最快每 5 分鐘一次。
- 每個設定或重設連結都只能使用一次。新連結會取代該使用者同類型中尚未使用的連結，伺服器只儲存權杖的
  SHA-256 雜湊。透過重設連結設定密碼會結束該使用者的所有工作階段；在已登入狀態變更密碼，則會結束其他工作階段。
- 只有工作空間擁有者可以指派法遵審核者角色。工作空間擁有者可管理所有其他帳號；管理員可管理一般成員與其他管理員。只有工作空間擁有者可以
  將法遵審核者停權、移除、強制登出、變更角色或傳送連結。沒有人可以將工作空間擁有者停權、移除、變更角色或傳送連結。每位使用者，
  包括工作空間擁有者，都可以登出自己的工作階段；沒有其他人可以強制登出工作空間擁有者。

## 您需要準備什麼

- 一台您可控制的 Linux `amd64` 或 `arm64` 主機。Ubuntu Server 24.04 LTS 是參考作業系統。2 vCPU 與
  4 GB 記憶體是支援的起始規格，並非通用容量保證；請依實際並行量與上傳／擷取量調整並進行負載測試。
- 程式碼簽出目錄與 Docker root 所在檔案系統都至少保留 10 GiB，這只是安裝下限；正式上線前仍須針對
  資料庫／WAL、上傳檔案、映像、暫存作業與異地備份完成容量規劃。SQLite 與 WAL 必須放在真正的本機檔案系統。
- 一個指向該主機的網域名稱。**HTTPS 是必要條件**，不是建議：工作階段 Cookie 帶有 `Secure` 屬性與
  `__Host-` 前綴，因此無法透過純 HTTP 登入。標準 Caddy 會自動取得憑證；專用 Cloudflare Tunnel 模式使用
  Cloudflare 邊緣 TLS，並只在主機 loopback 上提供 Caddy。
- 主機時間已同步，且使用完全乾淨的正式版本簽出，或不含 Git 歷史的原始碼封存檔。
- Docker 與 Compose 外掛程式。Direct Caddy 模式要求主機 TCP 80/443 與 UDP 443 可用；專用 Tunnel 模式要求
  Engine 28.0.0+、Compose 2.24.4+、Python 3，以及可用的 loopback TCP 18080。
- 至少一組您自己的 API 供應商憑證。
- [支援部署標準](docs/SUPPORTED-DEPLOYMENT.md)：v1.0.x 的正式基準，以及客戶／導入夥伴的驗收清單。
- [部署指南](docs/DEPLOY.md)：安裝、升級、備份與維運。
- [Azure](docs/cloud/azure.md)、[AWS](docs/cloud/aws.md)、[Google Cloud](docs/cloud/gcp.md)、
  [Oracle Cloud](docs/cloud/oracle.md) 與[前端代理](docs/cloud/front-door.md)的雲端部署範例。

Cloudflare 與 Vercel 可放在應用程式前方提供 DNS、CDN 或 TLS。共用 VM 若適合使用專用、本機管理的
Tunnel，可選擇受版本控制的 `install.sh --cloudflare-tunnel` 模式。安裝器只會準備 loopback 上的應用程式
origin；客戶核准的 Cloudflare 帳號、Tunnel 憑證、服務與 DNS 仍須人工處理。Cloudflare 與 Vercel 無法**承載**
應用程式本身：應用程式使用檔案型資料庫、在長時間執行的行程中以計時器執行背景工作，並在記憶體中保留已解密的
政策狀態；這些條件在邊緣或無伺服器執行環境中都不存在。

## 自架入門

以下是全新部署的簡要步驟。安裝、升級與維運仍須依[完整部署指南（英文）](docs/DEPLOY.md)及
[支援部署標準（英文）](docs/SUPPORTED-DEPLOYMENT.md)執行；不要在現有部署上重新執行安裝器來升級。

1. 準備乾淨且已確認的原始碼版本、固定部署目錄、Docker Engine、Compose 外掛程式與 OpenSSL。
   先選擇 HTTPS 入口：
   - **Direct Caddy**：將網域的 A／AAAA 紀錄指向主機，準備 TCP 80／443 及可用的 UDP 443。
     HTTP/3 的 UDP 443 防火牆放行為選用。
   - **專用 Cloudflare Tunnel**：請依[完整 Tunnel 小節（英文）](docs/DEPLOY.md#dedicated-cloudflare-tunnel-path)
     準備主機與專用 Tunnel。安裝器只設定應用程式的 loopback 入口，不會建立 Tunnel、服務、憑證或變更 DNS。
2. 以具有 Docker 操作權限的部署帳號，在固定部署目錄內執行安裝；依所選入口擇一使用
   `./install.sh`（Direct Caddy）或 `./install.sh --cloudflare-tunnel`（專用 Tunnel）。
   之後的升級、備份、還原與維運都使用同一帳號，請參閱[帳號與檔案權限（英文）](docs/DEPLOY.md#accounts-and-file-modes)。
   依提示填寫網域（小寫 ASCII）、ACME 通知信箱、工作空間名稱及第一位擁有者的信箱。
   妥善保管安裝結束時顯示的一次性密碼；不要將密碼寫入工單或 Git。
3. 待公開 HTTPS 可正常使用後，以安裝時建立的擁有者帳號登入，在管理介面 Providers（供應商）內加入您自己的 API 憑證。
   模型供應商憑證不要放入 `.env` 或其他檔案。
4. 依[驗收程序（英文）](docs/DEPLOY.md#acceptance-verification)執行
   `scripts/verify-install.sh 'https://chat.example.com' 'owner@example.com'`，將範例網域與信箱換成實際值。
   密碼由程式隱藏式提示讀取，不要放入指令參數。維運一律使用隨附的 `scripts/compose.sh`。
   安裝成功不等於正式上線驗收；仍須依[支援部署標準（英文）](docs/SUPPORTED-DEPLOYMENT.md#8-acceptance-gates)
   完成所有適用項目，包括異地備份、非正式環境還原演練及代表性負載測試。

## 程式碼庫結構

| 路徑 | 內容 |
|---|---|
| `server/` | API、閘道、稽核、供應商、治理、身分識別 |
| `web/` | 聊天應用程式與管理主控台 |
| `infra/` | 反向代理設定 |
| `scripts/` | 安全的 Compose 維運、smoke／驗收驗證與版本資格測試 |

## 法律文件與專案政策

[MIT 授權條款](LICENSE) · [參與貢獻](CONTRIBUTING.zh-TW.md) · [安全性政策](SECURITY.zh-TW.md) ·
[隱私說明](PRIVACY.zh-TW.md) · [免責聲明](DISCLAIMER.zh-TW.md) · [商標政策](TRADEMARKS.zh-TW.md) ·
[出口管制說明](EXPORT.md) · [法令遵循指南](docs/compliance/) · [版本紀錄（英文）](CHANGELOG.md)

## 安全性立場

- 供應商憑證以 AES-256-GCM 封存，並同時繫結至工作空間與供應商，因此被竊取的密文無法在其他欄位重播。
  完整憑證永遠不會經由 HTTP 回傳；主控台只顯示最後四個字元。
- 保護供應商憑證的金鑰，刻意與作為稽核鏈根的金鑰分開，因此可以在不破壞稽核歷史的情況下輪替外洩的供應商憑證金鑰。
- 已儲存的供應商憑證以具版本的金鑰封存。如果啟用中的憑證使用設定環境不持有的金鑰版本，應用程式會拒絕啟動；
  因此誤刪金鑰會在啟動時安全失敗，而不是在未察覺的情況下讓已儲存的憑證無法讀取。
- 移除舊金鑰前，維運人員可執行 `scripts/compose.sh exec -T app npm run check-key-coverage`。
  此命令只讀取資料庫，並列出儲存的供應商金鑰版本：結束碼 0 表示目前持有所有列出的版本，1 表示設定的金鑰缺少某個
  已儲存版本，2 表示無法檢查資料庫或設定。
- [部署指南](docs/DEPLOY.md)中的 `PROVIDER_CREDENTIAL_KEY` 輪替，可以用
  `scripts/rotation-rehearsal.sh` 在已提交 `HEAD` 的可拋棄式安裝上進行端到端演練，包括過早移除金鑰時拒絕啟動，
  以及其後的復原。
- 系統不會執行使用者或模型產生的程式碼；程式碼區塊只會以程式碼格式顯示。附件只會以通過閘道檢查的擷取文字傳給模型。
- **我們沒有任何認證。** 本軟體實作的控制措施可以支援您的合規計畫，但它不會讓您取得 SOC 2、HIPAA 或 ISO 認證，
  我們也永遠不會這樣宣稱。
