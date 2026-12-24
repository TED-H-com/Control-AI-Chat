# Changelog

All notable changes to Control AI Chat are recorded here. Versions follow semantic versioning; dates
use ISO 8601.

## [Unreleased]

## [1.0.4] - 2026-12-24

This patch adds no migration or new environment variable and changes no dependencies.

### Security

- Writes without a request body, such as deleting a file, a program key or a session, and warning
  confirmations now check the session and the route's permission again inside the transaction
  that writes, like writes with a body. A warning confirmation checks again, with its
  administrator requirement when configured, when it spends the token and before the resumed run
  calls the provider. A profile change checks the session and `profile:write` inside its
  transaction.
- Checks that need a role or a second permission, such as owner-only and compliance-only
  actions, `admin:settings` for organization skills, the rule tester's policy permission and the
  confirmation's administrator requirement, use the caller's current access inside the transaction
  that writes. Project, conversation, preference and skill writes recheck the caller there too.
- Approving held content checks release availability, the owner or compliance role and MFA
  freshness before anything is written, including the expiry of a past-due approval.
- An approved application whose reviewer lost access while the invitation email was being sent
  kept an active link. The link is now withdrawn like a failed delivery, the application can be
  approved again, and only then is the refusal returned.
- Drafting an assistant from a URL resolves model access again after the page is fetched, and
  reads group membership again before policy is applied to the drafted output.
- Gateway settings are validated only after the owner check. A stored idempotent result is
  returned only to a caller who still passes the session and permission check.

### Fixed

- Warning redemption checks the policy again after the run lookup. A change returns 409 without
  spending the confirmation. A demotion during reservation prevents an administrator-only send.
- Unrelated gateway saves during budget reservation no longer invalidate a pooled dispatch.
  Rate-limited uploads retain `Retry-After`. A lost stream lease before output returns 429.
- Concurrent chat submissions allocate message positions under the write lock. A failed dispatch
  closes unclaimed multi-model plans and releases the budget reservation.

- Since 1.0.3 a browser request that outlasted its access token, such as a chat run after its
  policy check, a run resumed after a warning confirmation or a slow upload, was refused with
  `401` although its session was still live. The token is now verified once when the request
  arrives; later checks ask whether the session is still live and what the account may do now.
- Since 1.0.3 a write was refused with `403` when the caller lost any role while the request was
  being read, even a role the write does not need. The recheck now confirms the session and the
  route's permission, and the checks above decide the rest.
- Since 1.0.3 saving gateway settings made program key requests that were in flight fail with
  `401 Invalid key`. A request now fails only when its grant changed: a deleted key or grant, or a
  new holder, answers `401 Invalid key`, and a blocked grant or changed modules, models, gate or
  upstream limits answer `403 Access denied`. The last check before a chat completion is sent to
  the provider answers the same way instead of `403 Policy intervention required`, and a chat
  completion that lost access and then failed for another reason answers `401` or `403` instead
  of `502 Chat failed`.
- Since 1.0.3 denying held content required the owner or compliance role. It again needs only the
  `approval:decide` permission; approving still needs the role and fresh MFA.
- Refusals from the program key `/files` route are answered in the gateway error format, and a
  chat completion with attachments whose account lost `file:read` answers `403` instead of `401`.
- Route trees mounted behind `requireAuth` can write again: it now provides the recheck that
  writes run inside their transaction, and takes an optional `currentPrincipal` argument. Without
  it, a resolver that can only answer asynchronously still refuses writes with `401`.
- A failed sign-in is counted against the account as it is when the password check finishes. An
  attempt that finishes after a password reset, a suspension or a lockout by another attempt no
  longer changes the account, its `auth.login_failed` event records the reason as of then,
  `updated_at` never moves backwards, and the counter and the event commit together.
- Rule tester results, warning confirmations, file deletion, profile changes, session revocation
  and new chat runs take their time inside the transaction that writes them.
- Tests for URL drafts, program key deletion and program key uploads and chat completions run the
  real code paths, and the application approval test checks that the emailed link cannot be used.

## [1.0.3] - 2026-12-23

This patch adds no migration or new environment variable and changes no dependencies.

### Security

- A sign-in that was still checking the password could finish after a password change, a
  suspension or newly enabled MFA, and sign in with the old password or without MFA. Sign-in now
  reads the account again when it issues the session or MFA challenge. Changing or resetting a
  password cancels pending MFA sign-ins.
- A password change, MFA setup, verification or removal, or **Sign out other sessions** could
  still complete after the session that started it was signed out or expired, or its account or
  workspace was suspended. Each now checks the session and the account when it saves the change.
- Browser writes checked the session and permissions before the request body arrived. A session
  that ended, or an administrator who lost a role or permission, while a slow request was still
  being sent could complete the write with the earlier access, for example issue a password reset
  link or change a role. After reading the body the server now checks the session and the route's
  permission again and answers `401` or `403`, and writes that wait on other work recheck inside
  their transaction. This covers user and group administration, application decisions, provider
  credentials, settings and the brand icon, rules, detectors, budgets, models, assistants, the
  violation workflow, approval decisions, audit exports, project file uploads, browser chat and
  program key deletion.
- Program key requests check the key, its grant and the account again after reading the request,
  so a key deleted or an account suspended during an upload or chat request is refused.
- While the audit log could not be written, community registration answered `500` for a new
  address and `202` for a known one. Every address now gets the same retryable `503`, and repeated
  attempts are still limited.

### Fixed

- **Sign out other sessions** revoked the sessions even when its audit event could not be written.
  Both now commit together. Sign-out of other sessions, password changes and resets, and an
  administrator's forced sign-out, suspension or deprovisioning count only sessions that had not
  expired, and record the time of the change.

## [1.0.2] - 2026-12-23

### Added

- A first-install section in `README.zh-TW.md` for Traditional Chinese readers. It links to the
  English deployment guide and acceptance gates for every step it summarizes.

### Fixed

- Suspending or deprovisioning an account and changing MFA permanently revoke
  all its program keys. Reactivation also clears keys left by earlier suspensions.
- A browser session revoked while the server read a request could still create a program key
  or save gateway settings. The server now checks the session inside each write transaction.
- The audit log now records program key creation and revocation, gateway settings
  saved through the management API, and community application submissions and rejections.
- The audit log stored the applicant's IP address digest and user agent when someone submitted
  a community application. The submission event now omits both fields.
- Caddy could keep restarting with `open /etc/caddy/Caddyfile: permission denied` when the checkout
  was made under `umask 077` or `027` and Docker used `userns-remap`. `install.sh` and
  `scripts/compose.sh` now set the selected Caddyfile, which holds no secrets, to mode 644.
- As root, `install.sh`, `scripts/compose.sh` and `scripts/verify-install.sh` stopped with
  `could not inspect the deployment checkout state` when another account owned the checkout, for
  example after `su -`. They now trust only the deployment directory for their Git commands. A
  non-root account now sees Git's own ownership message, and a `.env` it cannot read, such as one
  written under `sudo`, stops the scripts with `.env is not readable by this account` instead of a
  misleading parse error.
- The documented backup now sets `umask 077`, so `data.tar.gz` and `SHA256SUMS` are created mode
  600. The restore procedure now explains a staged `deployment.env` that is not mode 600 instead of
  stopping without a message. [Accounts and file modes](docs/DEPLOY.md#accounts-and-file-modes)
  states which accounts, umasks and Docker modes are supported.
- `scripts/clean-install-e2e.sh` sets its TLS proxy's Caddyfile to mode 644, so the proxy starts
  under a restrictive umask, and its backup step checks that the archive is mode 600.
- `scripts/verify-install.sh` runs `scripts/smoke.sh` through `bash`, and `scripts/test-install.sh`
  copies its scripts with mode 755, so missing execute bits no longer cause `Permission denied`.
  The archive-based acceptance and rotation rehearsals check the execute bit on each documented
  entry point they use.

## [1.0.1] - 2026-12-23

### Added

- `scripts/test-image-umask.sh` builds and starts the app from a checkout made under `umask 077`.
  It checks database health, the release version, file access, the sign-in page and a public
  asset. The verification workflow runs it on every pull request.

### Fixed

- After a build from a checkout created with `umask 077` or `027`, the app container could keep
  restarting with `ERR_INVALID_PACKAGE_CONFIG` and `permission denied` on `/app/server/package.json`.
  Public assets could also be unreadable. The image build now adds missing read and directory
  traversal permissions under `/app` and checks access as `node` before the build finishes.

## [1.0.0] - 2026-12-23

First tagged release. Install it from source on a server you operate. It adds two opt-in ways into
a governed workspace: program keys for the chat gateway, and applications with manual approval.

### Added

- Program keys and a chat gateway for programs. A user with an operator-assigned grant creates
  revocable keys in **Settings → Program keys**. A program then calls `/api/gateway/v1/models`,
  `/api/gateway/v1/chat/completions` (JSON or SSE) and `/api/gateway/v1/files` with a Bearer key.
  Chat completions run through the browser chat pipeline (input policy, budget reservation,
  output policy, settlement and audit), subject to the grant's gate mode; model listing and file
  uploads use their own handlers. The gateway is opt-in: with no grant, no key can be issued.
- Gateway requests accept multi-turn history, project file attachments and function calling. Tool
  calls are checked before release, and client results are passed on as quoted conversation data.
- Operator-provisioned upstream keys (`AI_GATEWAY_CONFIG`, `AI_GATEWAY_KEY_<ID>`) with call, token
  and spend limits per lifetime, UTC day or UTC month. Keys are selected by priority or at random,
  and capacity is reserved in SQLite before dispatch.
- Delegated gateway management. Owners of a workspace listed in `adminTenants` edit grants,
  modules, gate mode, monitoring and limits in **Settings → Program keys → Manage gateway**, with
  revision checks and key revocation.
- Monthly statement reconciliation. It compares local month-to-date cost with the provider's own
  report through a separate billing credential (`AI_GATEWAY_BILLING_TOKEN_<ID>`,
  `AI_GATEWAY_BILLING_KEY_ID_<ID>`, `AI_GATEWAY_BILLING_URL_<ID>`). The billing API reports
  reservations for calls still in flight separately as `pendingMicros`.
- Applications with manual approval. Setting `COMMUNITY_TENANT_SLUG` opens a public application
  form for one workspace at `/login?register=community`. An owner or administrator approves or
  rejects pending applications in `/admin/users`, an application left unreviewed expires after
  30 days, and only the emailed invitation activates the member.
- A read-only `community-check` command that reports missing registration, reviewer, mail, model
  and credential-key prerequisites without contacting mail or model services.
- `WARNING_CONFIRMATION_ADMIN_ONLY=true` limits browser warning overrides to owners and
  administrators. The default keeps member confirmations.
- A sign-out control in Settings.
- Migrations 002–009 for program keys, gateway usage windows, tenant gateway settings, stream
  leases and the application review queue. They add tables and indexes and alter no table from the
  baseline schema.

### Changed

- Direct sends and warning confirmations share one gated delivery and settlement path. Both renew
  their budget reservation every 60 seconds while a run is in progress.
- A multi-model run is checked under the rules of every model it is sent to.
- Gate normalization keeps original Unicode offsets without building an array per character. In a
  local Node.js 24.22.1 benchmark of 96,000 mixed code points, median normalization time fell from
  21.58 ms to 11.04 ms, and the median time to split the held-back tail of a plain stream fell
  from 0.91564 ms to 0.02396 ms.
- The application review queue orders pending requests without reading rejected history. On a
  local SQLite fixture with 50,000 rejected and 100 pending applications, the first-page median
  fell from 5.42 ms to 0.178 ms.
- The warning dialog traps keyboard focus. Escape dismisses it and returns focus to the message
  composer.
- Enabling or disabling a second factor ends the account's other sessions, and suspending or
  removing an account revokes all of its sessions.

### Fixed

- Gemini thinking tokens are metered as output, and local usage estimates include tool
  definitions.
- A reply that is interrupted or stopped by the gate is priced from the usage the provider
  reported or from an estimate of the text produced, instead of settling as zero.
- A gateway request that fails before any output returns an HTTP status with a JSON error in both
  formats. Finish reasons `length` and `content_filter` are reported as such for text replies, a
  function call cut short by either is refused, and a reply the provider ended without a usable
  reason is an error rather than a completion.
- Request cancellation reaches live, confirmed and replayed streams, and a live replay ends when
  its run is gone.
- Each open stream, including a confirmation request, holds its own lease and renews it during
  quiet periods.
- Warning redemption is authorized before the run is claimed.
- A whole-word keyword rule counts only whole-word hits toward its match limit, the keyword
  separator option is honoured, and a card match ends at its last digit.
- A keyword rule that masks or redacts rewrites every occurrence. Its match limit no longer
  applies, and a message part with more than 10,000 hits for one such rule is blocked instead of
  being sent with occurrences left in place. For other keyword rules the limit is counted per
  rule and per message part. Hits that cover the same characters count once, and a candidate that
  fails the whole-word check no longer hides an occurrence that overlaps it.
- Keyword and institution matching follow Unicode canonical equivalence. Decomposed accents,
  halfwidth katakana with separate sound marks and conjoining Hangul jamo match their composed
  forms, a term no longer matches the bare base letter of a decomposed accented character, and a
  match covers each combined character whole.
- When a rule ignores case, `İ` and its two-character lowercase spelling both fold to `i`, and a
  final sigma folds to `σ`. Matches after an `İ` map to the right characters, a match at the end
  of such text no longer blocks the request, and a Greek term matches wherever it stands in a
  word.
- With the `allowSeparators` keyword option, up to three separators between a letter and its
  combining mark no longer hide a term, and unpaired surrogates no longer shift the text that is
  rewritten. An unpaired surrogate in a term matches another one and no longer half of a character.
- Testing a draft rule in the policy editor checks the draft's own terms. Drafts shared one
  compiled entry, so the test of a second draft could report the matches of the first.
- A conversation action that meets a stale version is retried once when the field it changes is
  unchanged, blob writes are serialized and skill links are checked.
- The audit integrity check can verify a chain already marked broken, and audit maintenance
  retries a busy checkpoint, removes expired exports and releases fired timer handles.
- Providers require complete tool turns, keep Gemini call identifiers separate and cancel streams
  that are no longer read.
- The admin API refuses a provider this server does not support.
- Chat submissions reject non-object bodies and coerced enum values.
- Each invitation retry from the review list is sent as its own request.
- `community-check` exits 2 when an enabled stored provider credential names a key version that
  is not configured.
- `scripts/verify-install.sh` tells an owner account protected by MFA apart from a rejected or
  successful sign-in.

### Security

- The outbound address check rejects IPv4-compatible IPv6 addresses.
- Unicode normalization of request text runs in linear time. ICU orders a run of combining marks in
  quadratic time (several seconds for 96,000 marks on a workstation), and the 1 MiB request limit
  admits runs more than five times as long. Sign-in, application, profile, administration, audit
  and file-extraction paths now normalize such a run in pieces of at most 30 marks, and the policy
  gate takes at most 30 marks into one combined character.
- Updated the locked direct runtime dependencies Hono to 4.13.28 and `@hono/node-server` to 2.1.13,
  and the build tool Vite to 6.4.6. The full and production-only npm audits of the server and web
  packages report no advisory.

### Known limits

- Gateway limits are enforced by the one supported application process. A reservation whose
  process stops before settlement stays counted against its window, so compare the provider
  statement before raising a limit.
- A streamed gateway response sends its headers when the first output arrives, so a slow first
  token is subject to the same proxy idle timeout as a non-streamed call.
- In 1.0.0 and 1.0.1, program keys could survive account reactivation or a second
  factor change. See the fix in [1.0.2].

[1.0.4]: https://github.com/TED-H-com/Control-AI-Chat/releases/tag/v1.0.4
[1.0.3]: https://github.com/TED-H-com/Control-AI-Chat/releases/tag/v1.0.3
[1.0.2]: https://github.com/TED-H-com/Control-AI-Chat/releases/tag/v1.0.2
[1.0.1]: https://github.com/TED-H-com/Control-AI-Chat/releases/tag/v1.0.1
[1.0.0]: https://github.com/TED-H-com/Control-AI-Chat/releases/tag/v1.0.0
