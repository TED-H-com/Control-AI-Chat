# Changelog

All notable changes to Control AI Chat are recorded here. Versions follow semantic versioning; dates
use ISO 8601.

## [Unreleased]

## [1.0.0] - 2026-12-23

First tagged release. Install it from source on a server you operate. It adds two opt-in ways into
a governed workspace: program keys for the chat gateway, and applications with manual approval.

### Added

- Program keys and a chat gateway for programs. A user with an operator-assigned grant creates
  revocable keys in **Settings → Program keys**. A program then calls `/api/gateway/v1/models`,
  `/api/gateway/v1/chat/completions` (JSON or SSE) and `/api/gateway/v1/files` with a Bearer key.
  Each call passes the same input policy, budget reservation, output policy, settlement and audit
  as browser chat. The gateway is opt-in: with no grant, no key can be issued.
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
  `AI_GATEWAY_BILLING_KEY_ID_<ID>`, `AI_GATEWAY_BILLING_URL_<ID>`) and lists reservations for calls
  still in flight separately.
- Applications with manual approval. Setting `COMMUNITY_TENANT_SLUG` opens a public application
  form for one workspace at `/login?register=community`. An owner or administrator approves or
  rejects each request in `/admin/users`, and only the emailed invitation activates the member.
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
- The warning dialog traps keyboard focus. Escape dismisses it and returns focus to its trigger.
- Changing a second factor or an account's status ends that account's other sessions.

### Fixed

- Gemini thinking tokens are metered as output, and local usage estimates include tool
  definitions.
- A reply that is interrupted or stopped by the gate is priced from the usage the provider
  reported or from an estimate of the text produced, instead of settling as zero.
- A gateway request that fails before any output returns an HTTP status with a JSON error in both
  formats. Finish reasons `length` and `content_filter` are reported as such, and a reply the
  provider ended without a usable reason is an error rather than a completion.
- Request cancellation reaches live, confirmed and replayed streams, and a live replay ends when
  its run is gone.
- Stream leases are isolated per request and renewed during quiet periods and pending
  confirmations.
- Warning redemption is authorized before the run is claimed.
- A whole-word keyword rule counts only whole-word hits toward its match limit, the keyword
  separator option is honoured, and a card match ends at its last digit.
- The first conversation action after a run succeeds, blob writes are serialized and skill links
  are checked.
- Audit maintenance verifies a broken chain, retries a busy checkpoint, removes expired exports
  and releases fired timer handles.
- Providers require complete tool turns, keep Gemini call identifiers separate and cancel streams
  that are no longer read.
- The admin API refuses a provider this server does not support.
- Chat submissions reject non-object bodies and coerced enum values.
- Each invitation retry from the review list is sent as its own request.
- `community-check` exits 2 when a stored provider credential names a key version the configured
  keys cannot decrypt.
- `scripts/verify-install.sh` tells an owner account protected by MFA apart from a rejected or
  successful sign-in.

### Security

- The outbound address check rejects IPv4-compatible IPv6 addresses.
- Updated the locked direct runtime dependencies Hono to 4.13.28 and `@hono/node-server` to 2.1.13,
  and the build tool Vite to 6.4.6. The full and production-only npm audits of the server and web
  packages report no advisory.

### Known limits

- Gateway limits are enforced by the one supported application process. A reservation whose
  process stops before settlement stays counted against its window, so compare the provider
  statement before raising a limit.
- A streamed gateway response sends its headers when the first output arrives, so a slow first
  token is subject to the same proxy idle timeout as a non-streamed call.
- A program key stays valid when its owner's account is reactivated or its second factor changes.
  Revoke the key in Settings or through the gateway administration API to end it.

[1.0.0]: https://github.com/TED-H-com/Control-AI-Chat/releases/tag/v1.0.0
