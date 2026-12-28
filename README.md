# Control AI Chat

[English](README.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md)

<!-- demo:start -->
Self-hosted chat and an API gateway for teams. Check text before it leaves, decide which models each group may use, reserve budget and review the decisions in one place.

**[Try the chat without signing in](https://ted-h-com.github.io/Control-AI-Chat/demo/?lang=en)** · [Take the eight-step tour](https://ted-h-com.github.io/Control-AI-Chat/demo/tour.html?lang=en) · [Project website](https://ted-h-com.github.io/Control-AI-Chat/?lang=en) · [Deploy with Docker](docs/DEPLOY.md#the-short-path)

Open the actual chat interface. Choose **Meeting**, select a provider and send. The address becomes `[EMAIL]` and the recorded answer appears. Send **Block** next, then open **Audit** and click the new event. Use fictional text only. Reset or reload to restore the sample workspace.

[View the admin console](https://ted-h-com.github.io/Control-AI-Chat/demo/?lang=en&admin=1) · [Inspect a message step by step](https://ted-h-com.github.io/Control-AI-Chat/demo/lab.html?lang=en)

> The demo runs selected project detectors in your browser. Only the fixed reminder has prerecorded model replies. Edits stay local. The audit trail, budget and key controls are illustrative. No live inference, paid usage, multi-model runs, uploads, tools, account management, real key issuance or persistent storage. Venice, OpenRouter and NVIDIA are available for self-hosting only. The checks can miss sensitive text.

<details>
<summary>Recorded text models · 2026-12-28</summary>

| Provider | Model ID | Input / output in USD per million tokens |
| --- | --- | ---: |
| [OpenAI](https://developers.openai.com/api/docs/models/gpt-6-luna) | `gpt-6-luna` | 0.10 / 0.50 |
| [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) | `claude-haiku-5-5` | 0.10 / 0.50 |
| [Google](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.1-flash-lite) | `gemini-3.1-flash-lite` | 0.25 / 1.50 |
| [xAI](https://docs.x.ai/developers/models/grok-4.3) | `grok-4.3` | 1.25 / 2.50 |

One low-cost text model per configured provider, selected for short inputs at standard rates. Links lead to provider pricing. The demo incurs no provider charges per visit.

</details>

## Feature guide

Paths below refer to your own installation. Permissions determine which screens are available.

A browser or script must send requests through this deployment for its rules to apply. For API clients, use the supported Chat Completions subset at `/api/gateway/v1` with a program key and an enforce grant. Audit events describe decisions. Do not rely on them to recover the full original message.

### Everyday chat

- **Choose how to answer** (`/chat`)
  Use Auto for routing or pin OpenAI, Anthropic, Google or xAI. Set a tone and role. On supported models, choose a reasoning effort. Stop a reply, retry it or edit your message and send it again.
- **Combine several models** (`/chat`)
  For a proposal, select multi-model mode. Eligible models draft, critique, propose an alternative, refine and consolidate a single answer. The five steps can cost more than a single call.
- **Find an earlier decision** (`/search` · `/archived`)
  Rename and pin active threads. Search for a conversation, move finished work to the archive and restore it later. Archiving keeps the thread and its retention policy in effect.
- **Work from documents** (`/projects` · `/chat`)
  Create a project with shared instructions for its conversations. Attach a PDF, DOCX, XLSX, PPTX, TXT, CSV or Markdown file. Extracted text is inspected before it can enter model context.
- **Reuse a workflow** (`/skills` · `/admin/assistants`)
  Run a personal or organization skill for a recurring task. For a team assistant, an administrator configures instructions and a model. Drafting from a public URL fetches that page externally.

### People and costs

- **Onboard a team** (`/admin/users` · `/admin/roles` · `/admin/groups`)
  Invite a user or review a community application. After activation, check their role for console permissions and their groups for provider and model access. Test with a member account.
- **Personalize and recover access** (`/settings` · `/admin/settings`)
  Change language, theme and message metadata display in personal settings. Set up TOTP or sign out. Workspace settings are separate. Configure SMTP for email recovery.
- **Connect a model** (`/admin/providers` · `/admin/models`)
  Configure the provider credential, enable one model and check its ID, token limits, capabilities and prices. Give a test group access before making it the default. Catalog prices are editable estimates.
- **Keep spending predictable** (`/admin/budgets` · `/admin/analytics`)
  Set warning and hard limits for the intended scope and period. The server reserves funds before dispatch and settles usage afterward. Compare request counts, token use, spend and error rates in analytics.

### Policy and review

- **Protect a project name** (`/admin/detectors` · `/admin/custom-terms` · `/admin/policies`)
  Inspect the detector list, add a term such as ORBIT, then choose which rules apply to requests and replies. Try a harmless example and verify the resulting action before widening the scope.
- **Review held messages** (`/admin/compliance` · `/admin/violations`)
  Check compliance settings and inspect the rule behind a violation. A warning asks the sender to confirm. A held request needs reviewer action. Release depends on the role, MFA and whether the item is still eligible.
- **Trace a decision** (`/admin` · `/admin/audit` · `/admin/assets`)
  Start with the dashboard, filter audit events and inspect the matching record. Owners and compliance reviewers can export CSV, JSON or NDJSON. The read-only assets view inventories projects and skills.
- **Preserve evidence** (`/admin/retention`)
  Review the retention window. Before expiry, an owner or compliance reviewer can put a legal hold on relevant content and later release it. A hold cannot restore already purged text.

### Integrations and operations

- **Connect an application** (`/settings`)
  After a grant, create a program key and copy it once. List permitted models, send a multi-turn request and choose JSON or SSE. Files and tool calls need explicit access. Revoke unused keys.
- **Manage gateway access** (`/settings`)
  A delegated owner can allocate upstream slots by priority or randomly, set call, token and cost caps, monitor or block access and reconcile monthly spend when a billing source is configured.
- **Deploy and verify** (`./install.sh` · `scripts/verify-install.sh`)
  Choose Docker Compose with Caddy HTTPS or a Cloudflare Tunnel. Save the initial owner password securely. Verify the installation and rehearse restoring the database, uploads and configuration before inviting users.
<!-- demo:end -->

## Where data goes

Your employees get one workspace for the supported model catalog. Your company controls which
configured models each group may use, what they cost, and what auditors see. Application content
stays on your infrastructure except for the outbound connections the selected features require:
configured model-provider API requests; SMTP delivery of setup and reset links to the user's own
address; a public-page fetch when an administrator asks the application to draft an assistant from
a URL; Caddy's ACME traffic in standard mode; and Cloudflare Tunnel traffic in Tunnel mode.

> **Bring your own model-provider credentials. They are encrypted in the deployment database and
> the API never returns them in full.**

## What it does

In browser chat, every prompt is inspected before it reaches a provider, and every response is inspected before it
reaches the user.

```
browser → pre-flight gate → budget reservation → provider → post-flight gate → user
              │                    │                            │
              └────────────────────┴──── audit log (hash-chained) ┘
```

- **The gate** detects personal identifiers such as email addresses, phone numbers, payment card
  numbers, and national ID numbers; secrets such as API keys and private keys; source code;
  explicit classification headers such as `RESTRICTED` and `CONFIDENTIAL`; and prompt injection.
  It then applies an action: `Allow` → `Flag` → `Redact` → `Substitute` → `Warn` → `Block` →
  `Require approval`. Redaction is one-way: context-preserving placeholders continue to the
  provider and remain in the response; originals are not rehydrated.
- **The audit log** is append-only and hash-chained, so tampering is detectable rather than merely
  discouraged. Owners and compliance reviewers can export it as CSV, JSON, or NDJSON files. There
  is no external hash anchor, so an attacker who can rewrite the entire database and recompute the
  chain is outside that guarantee.
- **The budget engine** reserves spend before a provider call and settles actual usage afterward,
  including when the user closes the tab mid-answer. A settlement above its reservation is recorded
  for reconciliation rather than hidden.
- **Access control** is per group, over both models and providers, so a team can be given Anthropic
  but not OpenAI, or inexpensive models but not expensive ones.
- **Model access** uses APIs only. Built-in providers are OpenAI, Anthropic, Google, xAI, Venice,
  OpenRouter, and NVIDIA; administrators may also set a validated public HTTPS base URL.
- **Uploads** extract text from PDF, DOCX, XLSX, PPTX, plain-text, CSV, and Markdown files. Extracted
  text passes through the gate before it reaches a model.
- **Retention** runs in bounded hourly batches until each workspace's backlog is clear. Conversation
  titles, message text, and uploaded file content past the workspace window are destroyed, while
  their rows, timestamps, and audit events remain. On the Retention screen, an owner or compliance
  reviewer can place or release a legal hold for the whole workspace, a user, a conversation and its
  attached files, a project, or a date range in the workspace time zone. Administrators cannot place
  or release legal holds. Holds are re-checked inside the destructive statement, so a hold placed at
  the last moment still wins.

## Accounts and recovery

Sign-in uses local accounts: a password, optional TOTP multi-factor authentication, and lockout after
repeated failures.

- An owner or administrator creates a user on the Users screen. The console displays a one-time
  setup link that lasts seven days and emails it when SMTP is configured. The invitee sets a password
  on `/setup` and then signs in.
- An owner can create a 24-hour reset link for anyone else. An administrator can create one only for
  a member. Nobody can create their own link.
- When SMTP is configured, the sign-in page offers **Forgot password?** It gives the same response
  whether or not the address exists and sends an active user a one-hour reset link at most once per
  five minutes.
- Every setup or reset link is single-use. A new link replaces the user's open link of the same kind,
  and the server stores only a SHA-256 hash of its token. A reset ends all of the user's sessions;
  changing a password while signed in ends the user's other sessions.
- Only the owner can assign the compliance-reviewer role. The owner can manage every other account;
  an administrator can manage members and other administrators. Only the owner can suspend, remove,
  sign out, change the role of, or send a link to a compliance reviewer. Nobody can suspend, remove,
  change the role of, or send a link to the owner. Every user, including the owner, can sign out their
  own sessions, and nobody else can sign out the owner.

## Applications with manual approval

Set `COMMUNITY_TENANT_SLUG` in the server environment to one existing active
workspace slug and restart the service. Leave it empty to keep registration closed.
Configure SMTP and a provider for the default group. From the built `server/`
directory, run `node dist/scripts/community-check.js`. Exit 2 means a prerequisite
is missing, including a stored provider credential whose key version is not
configured. The check reads configuration without contacting mail or model services.

1. Share `/login?register=community`. Applicants provide a name and email.
2. Review each address in `/admin/users`. Reject it or approve and email an
   invitation. Page through large queues. Unreviewed requests expire after
   30 days. Rejected applicants can reapply after 24 hours.
3. Only the emailed link activates the approved member. It expires after 7 days.
   Retry failed or expired invitations from the review list. A member can
   sign in with a password after activation. Program keys require a separate grant.

On a local SQLite fixture with 50,000 rejected applications and 100 pending,
the first-page median fell from 5.42 ms to 0.178 ms over 100 warm queries.
To verify enrollment, chat, streaming and revocation with simulated mail and models,
run these checks from `server/` after building both server and web.

```sh
node scripts/community-smoke.mjs
CHROMIUM=/path/to/chromium node scripts/community-audit.mjs
```

## Program keys and the chat gateway

A signed-in user can create a program key in **Settings → Program keys** once an
operator assigns a grant. The gateway is opt-in. With no grants, no user can issue a key.

```text
program → Bearer key → live account, grant and group access → input policy
        → budget reservation → upstream quota and selection → provider
        → output policy → settlement and audit → JSON or SSE
```

### Configure the server

Enable the provider and grant the user group access to the model first. Configure the workspace provider credential even when the pool supplies a separate key.
Set these variables in the server environment and restart the service. Replace TENANT,
USER and MODEL with the workspace, user and tenant model IDs. Use the model ID from
`GET /api/v1/models`, not a vendor model name. Supply both secrets from your secret
store. Keep them out of browser builds, source control and logs.

```sh
export AI_GATEWAY_KEY_PRIMARY="${PRIMARY_SECRET:?}"
export AI_GATEWAY_KEY_RESERVE="${RESERVE_SECRET:?}"
export AI_GATEWAY_CONFIG='{"adminTenants":["TENANT"],"upstreams":[{"tenantId":"TENANT","id":"PRIMARY","provider":"openai","priority":1,"quota":500,"period":"month","tokenLimit":2000000,"costLimitMicros":25000000},{"tenantId":"TENANT","id":"RESERVE","provider":"openai","priority":2,"quota":100}],"grants":[{"tenantId":"TENANT","userId":"USER","id":"reports","models":["MODEL"],"upstreams":["PRIMARY","RESERVE"],"strategy":"priority","modules":["models","chat","files","tools"],"gate":"enforce","monitor":true,"blocked":false}]}'
```

- Each upstream ID names a server variable with prefix `AI_GATEWAY_KEY_`. Use unique
  uppercase IDs and distinct secrets. Pool providers are `openai`, `anthropic`, `google`
  and `xai`. Omitting the grant's `upstreams` uses the workspace's existing provider
  resolution without a pool quota.
- Lower priority numbers go first. With `strategy: "random"` each eligible slot
  has an equal chance. Selection skips keys without enough remaining allowance.
  The server counts dispatch attempts, including failures, by tenant and upstream
  ID. Secret rotation preserves the counters. `period` accepts `lifetime` (default),
  `day` or `month`, with boundaries at midnight UTC.
- `quota` bounds calls. Optional `tokenLimit` and `costLimitMicros` bound total
  tokens and estimated provider spend in millionths of a US dollar. SQLite reserves
  capacity before dispatch, including the permitted output. Settlement adjusts
  the original window to measured or estimated usage. In-flight reservations can
  temporarily exhaust a key. A crash before settlement leaves the reservation
  counted. Check provider statements before increasing a limit.
- A grant binds a user to model IDs. `modules` defaults to `["models","chat"]`.
  A grant keeps a model that is disabled later. Calls to that model are refused
  until it is enabled again, and other settings can still be saved.
  Add `files` or `tools` explicitly. Setting `blocked` temporarily pauses a grant.
  Unblocking it restores access for keys that are still valid.
- `gate` defaults to `enforce`. Browser confirmation and approval actions block program
  calls. `monitor` mode turns tenant interventions into flags. `off` skips tenant rules.
  Both relaxed modes can send sensitive text to a provider. Use relaxed modes only for explicitly approved workloads.
  The separate boolean `monitor` controls gateway request logs with tenant, key ID,
  grant, module and status. Turning it off leaves chat history, accounting and core
  audit records in place.

### Delegate management and check spend

Add the workspace ID to `adminTenants` only when its owners may change quotas,
model access, monitoring and gate enforcement. Leave this array empty to keep
configuration under operator control. The operator provisions upstream credentials
and their provider and tenant bindings on the server.

1. Open **Settings → Program keys → Manage gateway** as a delegated owner.
   Select a user, at least one model and corresponding upstream, then set modules,
   route, gate, monitoring and limits. Save changes. A stale revision returns 409.
2. After the first save, the stored tenant policy takes precedence over the initial
   grant list. Removing a grant or assigning it to another user revokes its keys.
   Removing delegation from a tenant with a stored policy suspends program access.
3. **Monthly statement** compares local month-to-date cost with the upstream report.
   The statement API reports reservations for calls still in flight separately as
   `pendingMicros` and leaves them out of the local total; the management screen
   does not show them.
   For OpenAI set `AI_GATEWAY_BILLING_TOKEN_PRIMARY` to a separate billing credential
   and `AI_GATEWAY_BILLING_KEY_ID_PRIMARY` to the vendor key ID. The
   [Costs API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs)
   supplies spend. For other billing sources set `AI_GATEWAY_BILLING_URL_PRIMARY`
   and the billing token. This fixed HTTPS endpoint receives a Bearer GET with
   `start_time` and `end_time` in Unix seconds. Return JSON such as
   `{"spentMicros":600,"balanceMicros":4400}`. Balance may be null. Replace
   `PRIMARY` with the slot ID. Reports do not change workspace budgets or limits.

The owner API uses session authentication, a trusted Origin on writes and
`GET` / `PUT /api/v1/gateway/admin`. Save the returned `revision`, `grants` and
`upstreams` together. Use `DELETE /api/v1/gateway/admin/keys/{id}` for revocation
and `GET /api/v1/gateway/admin/billing/{slot}` for reconciliation.

Set `WARNING_CONFIRMATION_ADMIN_ONLY=true` to limit browser warning overrides to
owners and administrators. The default preserves existing member confirmations.
Escape dismisses the warning and returns keyboard focus to the message composer.

### Make a request

Choose **Create key** next to the grant. Save the token immediately in the program's
secret store. Only the digest is stored. Revoke unused keys in Settings. Each user
can hold up to 20 keys. The browser management endpoints use session authentication
at `/api/v1/gateway/keys` with GET, POST and DELETE by ID.

Suspending or deprovisioning an account permanently revokes all its program keys.
Enrolling, replacing or removing an MFA authenticator does the same.
Starting setup without completing verification leaves keys in place. Reactivating
the account never restores revoked keys. Create replacements and update each
program's secret store before resuming requests.

The audit log records key creation, each revocation and gateway settings saved
through the management API. Key events identify the key by ID and omit the token
and its digest.

```sh
# Set BASE to the application origin and PROGRAM_KEY to the issued token.
curl -fsS "$BASE/api/gateway/v1/models" -H "Authorization: Bearer $PROGRAM_KEY"
curl -fsS "$BASE/api/gateway/v1/chat/completions" \
  -H "Authorization: Bearer $PROGRAM_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"MODEL","messages":[{"role":"user","content":"Summarize this note."}],"stream":false}'
```

Read `choices[0].message.content` and `usage`. Send up to 128 messages containing
at most 100,000 text characters in total. Place an optional system or developer
message first, then user and assistant turns. End with a user message or the
results of all pending calls. Each request supplies its own history.

```sh
curl -fsSN "$BASE/api/gateway/v1/chat/completions" \
  -H "Authorization: Bearer $PROGRAM_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"MODEL","stream":true,"messages":[{"role":"user","content":"Suggest a city."},{"role":"assistant","content":"Taipei."},{"role":"user","content":"Which month is best?"}]}'

curl -fsS "$BASE/api/gateway/v1/files" -H "Authorization: Bearer $PROGRAM_KEY" \
  -F "projectId=$PROJECT_ID" -F "file=@report.txt"
```

- **SSE** reads `choices[0].delta`, the final usage and `data: [DONE]`.
  A request that fails before any output returns an HTTP status with a JSON
  error instead of a stream: 401 for a revoked token, 403 for denied access or
  a policy stop, 429 for throttling or an exhausted allowance and 502 for a
  provider failure. Once output has started, check for an `error` frame before
  `[DONE]`. Cancelling the stream aborts generation.
- **Finish reasons** are `stop`, `length`, `content_filter` and `tool_calls` in
  both formats. A function call cut short by `length` or `content_filter` is
  refused, and a reply the provider ended without a usable reason is an error,
  not a completion.
- **Files** require the caller's project and file permissions. Include
  `"fileIds":["FILE_ID"]` in a completion after a ready upload. Up to ten
  distinct files from one project share the browser's extraction and policy checks.
- **Functions** use a tool-capable model and add the following fields. The client
  validates the requested arguments and decides whether to run the function.
  Return the assistant message with `tool_calls`, followed by one
  `{"role":"tool","tool_call_id":"CALL_ID","content":"Sunny"}` per call.
  The gateway checks each call before release and passes results as quoted
  conversation data. Use `"tool_choice":"none"` to disable new calls.

```json
{"tools":[{"type":"function","function":{"name":"weather","parameters":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}}],"tool_choice":"auto"}
```

From `server/`, run `npm run build && node scripts/gateway-smoke.mjs` to exercise
local owner login, delegation, file upload, streaming, concurrency, reconciliation
and revocation with simulated provider responses. From `web/`, set `CHROMIUM` to
a Chromium executable and run `node scripts/gateway-admin-audit.mjs` and
`node scripts/warning-keyboard-audit.mjs` for the browser checks.

### Gate performance

The gate collects detector evidence before computing the final verdict. Cancellation
stops dispatch, and normalization preserves original Unicode spans without building
an array per character. In a local Node 24.22.1 benchmark of 96,000 mixed code
points, median normalization time fell from 21.58 ms to 11.04 ms over 31 measured
runs after 10 warmups. This measures normalization alone.

Direct sends and warning confirmations now share the same gated output path.
For a plain stream of 96,000 mixed code points, the median time to split the
held suffix fell from 0.91564 to 0.02396 ms across 41 measured runs. This
local benchmark excludes network latency and model generation.

## What you need

- One Linux `amd64` or `arm64` host you control. Ubuntu Server 24.04 LTS is the reference OS.
  2 vCPU and 4 GB RAM is the supported starting point, not a universal capacity guarantee; size and
  load-test it for your concurrency and upload/extraction volume.
- At least 10 GiB free on both the checkout and Docker-root filesystems as an installation floor,
  followed by a documented capacity plan for database/WAL growth, uploads, images, temporary work,
  and off-host backups. SQLite and its WAL must stay on a real local filesystem.
- A domain name routed to it. **HTTPS is required**, not recommended: session cookies are issued
  with the `Secure` attribute and the `__Host-` prefix, so nobody can sign in over plain HTTP.
  Standard Caddy obtains a certificate automatically; the dedicated Cloudflare Tunnel mode uses
  Cloudflare edge TLS and keeps Caddy on host loopback.
- Synchronized host time and an exact clean release checkout, or a history-free source archive.
- Docker with the Compose plugin. Direct Caddy requires free host TCP 80/443 and UDP 443 mappings.
  Dedicated Tunnel mode requires Engine 28.0.0+, Compose 2.24.4+, Python 3, and free loopback TCP
  18080.
- At least one API-provider credential of your own.
- [Supported Deployment Standard](docs/SUPPORTED-DEPLOYMENT.md), the normative v1.0.x baseline and
  customer/implementation-partner acceptance checklist.
- [Message Dispatch and Routing Architecture](docs/DISPATCH.md) for developers.
- [Deployment guide](docs/DEPLOY.md) for installation, upgrades, backup, and operations.
- Cloud recipes for [Azure](docs/cloud/azure.md), [AWS](docs/cloud/aws.md),
  [Google Cloud](docs/cloud/gcp.md), [Oracle Cloud](docs/cloud/oracle.md), and
  [front-door proxies](docs/cloud/front-door.md).

Cloudflare and Vercel can sit in front of this as DNS, CDN, or TLS. A tracked
`install.sh --cloudflare-tunnel` mode is available when a dedicated locally managed Tunnel is the
safer front door for a shared VM. The installer prepares only the loopback app origin; the
customer-approved Cloudflare account, tunnel credential, service, and DNS remain manual. Cloudflare
and Vercel cannot **host** the application itself: the application keeps a file-backed database,
runs background workers on timers in a long-lived process, and holds decrypted policy state in
memory—none of which exists on an edge or serverless runtime.

## Repository layout

| Path | Contents |
|---|---|
| `server/` | API, gate, audit, providers, governance, identity |
| `web/` | Chat application and admin console |
| `infra/` | Reverse-proxy configuration |
| `scripts/` | Safe Compose operations, smoke/acceptance verification, and release qualification |
| `docs/api/API.md` | API reference and developer usage documentation |

## Legal and project policies

[MIT License](LICENSE) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) ·
[Privacy](PRIVACY.md) · [Disclaimer](DISCLAIMER.md) · [Trademarks](TRADEMARKS.md) ·
[Export notice](EXPORT.md) · [Compliance guides](docs/compliance/) · [Changelog](CHANGELOG.md)

## Security posture

- Provider credentials are sealed with AES-256-GCM and bound to both the workspace and the
  provider, so a stolen ciphertext cannot be replayed into another slot. The full credential is
  never returned over HTTP; the console shows only the last four characters.
- The key protecting provider credentials is deliberately separate from the key rooting the audit
  chain, so you can rotate a leaked provider-credential key without destroying your audit history.
- Stored provider credentials are sealed under versioned keys. If an enabled credential uses a key
  version absent from the configured environment, the application refuses to start, so mistaken key
  removal fails closed instead of silently making stored credentials unreadable.
- Before removing an old key, an operator can run
  `scripts/compose.sh exec -T app npm run check-key-coverage`. It reads the database without writing
  and lists stored provider-key versions: exit 0 means every listed version is held, exit 1 means a
  stored version is missing from the configured keys, and exit 2 means the database or configuration
  could not be checked.
- The `PROVIDER_CREDENTIAL_KEY` rotation documented in
  [the deployment guide](docs/DEPLOY.md) can be rehearsed end to end with
  `scripts/rotation-rehearsal.sh` against a disposable install of committed `HEAD`, including the
  early-removal startup refusal and recovery from it.
- User- or model-generated code is never executed; code blocks are rendered as code. Attachments
  reach the model only as gate-checked extracted text.
- **We hold no certifications.** This software implements controls that support your compliance
  programme. It does not make you SOC 2, HIPAA, or ISO certified, and we will never claim it does.
