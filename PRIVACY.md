# Project Privacy Notice

This notice describes the public Control AI Chat project and this release (v1.0.x). It is not an operator's privacy notice.

## Public browser demo

GitHub Pages serves the static site. Use fictional examples only. Selected text checks run in your browser. The demo code does not transmit edits or call a model. Chat history, mock keys and audit events stay in page memory. Reload or reset to restore the examples. Model replies were recorded in advance using a fixed fictional example. In the separate policy lab, the eight most recent checks are kept in page memory. The optional JSON download includes time, decision, rule categories and the replayed model ID, without message text. Reset clears the earlier entries and loads the initial example. Files you download remain on your device. The project homepage remembers the selected language. The site host handles normal requests for page assets.

## The maintainers do not receive deployment data

The maintainers publish source code. They do not operate a Control AI Chat service, host deployments, provide a relay, or receive prompts, uploaded files, conversations, account data, audit records, or configuration from an operator's deployment. There is no project account to which a deployment reports.

Each operator installs the software on its own server and determines what personal data to collect, which model endpoints to configure, who may use the deployment, and how long data is retained. The operator is responsible for its own privacy notice, lawful basis, contracts, security, rights handling, retention, and other legal obligations.

## Verified outbound connections

The running application in this release makes outbound connections only for:

* chat and assistant-drafting requests, including chat-gateway requests made with program keys, to AI model endpoints configured by the operator;
* an HTTP(S) page that an administrator expressly submits when asking the software to draft a policy from a web page, with private- and special-network, DNS, redirect, size, port, and timeout safeguards; the fetched text may then be included in a configured model request;
* a provider billing endpoint, only when the Owner of a workspace with delegated gateway management asks for the monthly statement of an upstream key for which the operator set a billing credential; and
* the operator's SMTP relay, when configured, to send account-setup, application-invitation and password-reset mail to the user's own address.

A statement request is made only on that Owner's request; there is no scheduled call. It needs `AI_GATEWAY_BILLING_TOKEN_<ID>` together with either `AI_GATEWAY_BILLING_KEY_ID_<ID>` for an OpenAI upstream, in which case it goes to `https://api.openai.com/v1/organization/costs`, or an HTTPS `AI_GATEWAY_BILLING_URL_<ID>`, in which case it goes to that URL. It carries the billing credential as a Bearer token and, as query parameters, the start of the current UTC month and the current time; an OpenAI request also carries the configured key ID, a grouping parameter and a page cursor. It contains no user, prompt or conversation data. Redirects are refused, each response is limited to 1 MiB, the request times out after 8 seconds, and an OpenAI statement is read in at most 10 pages. The URL is set by the operator, so the private-network safeguards of the page fetch do not apply to it. The returned totals are shown to the Owner and are not stored.

Without an SMTP relay, the application sends no mail, does not offer self-service password reset on the sign-in page, and cannot approve applications.

The installer performs no public-address lookup. Building or installing dependencies may contact the package and container registries configured for the operator's tooling.

The source review found no project telemetry, remote product-usage analytics, crash reporting, or automatic update check. Code named analytics performs local administrative reporting over the deployment's own SQLite database and does not send those reports to the maintainers. Operators should review the release they actually deploy and any local modifications.

## Data sent to connected services

Prompts, extractable text from permitted uploads, conversation context, assistant instructions, or fetched web-page text may be sent to the selected model endpoint as needed for the requested operation. For a gateway request, this includes every message the program sends in that request. When SMTP is configured, account mail to the user's address contains the workspace name, a one-time link and an expiry shown in the user's language and the workspace time zone, with the zone named; the invitation sent when an application is approved shows the expiry in UTC. The admin console also formats displayed dates in the workspace zone and names it. SQLite data and uploaded files otherwise remain on the operator's server. Each external recipient processes data under the operator's arrangement with that recipient.

## Account setup, recovery, and privileged access

Mail is sent in four cases: an invitation setup link created by an Owner or Admin; an invitation setup link sent when an application is approved (see the next section); a reset link created for a user by an Owner or Admin; and a reset link that the user requests through “Forgot password?”. Setup links last 7 days, Owner/Admin reset links 24 hours, and self-service reset links 1 hour. Each link is single use. A new link supersedes the user's open link of the same kind, and self-service mail is sent at most once every 5 minutes per user.

The server stores only the token's SHA-256 hash; for an approved application the same hash is also kept in the application row. It does not put the token in application logs or audit events. Credential-link rows (the user, purpose, issuer, timestamps and token hash) are kept indefinitely: the release has no path that deletes them, and deprovisioning a user does not remove them. “Forgot password?” gives the same response whether the address exists. If it matches, the final audit log records `identity.password_reset_requested`, including the verified client IP address and user agent. Sign-in, forgot-password and reset are each limited to 30 requests per minute per verified client address. A reset ends all of the user's sessions. Changing a password, enabling a TOTP second factor, and disabling it each end the user's other sessions. Suspending or deprovisioning an account revokes all of its sessions, and deprovisioning also cancels the account's unused setup and reset links. An operator with shell access can print a one-time link with `issue-password-link`; issuance is audited with a system actor. That command does not issue a setup link for an account created by approving an application.

Only the Owner can assign the Compliance reviewer role. An Owner may create a reset link for anyone except themselves; an Admin may create one only for a Member. Any account action—suspension, re-enablement, deprovisioning, forced sign-out, role change, or setup/reset link—requires the actor to hold every permission held by the target. Thus the Owner manages everyone else; an Admin manages Members and other Admins; only the Owner manages a Compliance reviewer's account; and nobody can suspend, remove, demote, or issue a link for the Owner. Only the Owner can sign out the Owner's sessions. Both permission matrices withhold legal-hold management from Admins; the governance matrix also withholds audit-transcript reading, and the relevant routes check those permissions. This keeps Admins from releasing legal holds or reading audit transcripts.

A setup or reset link that an Owner or Admin creates is also displayed to its issuer. An Owner or Admin who resets a Member could therefore set that Member's password and read the Member's conversations. When SMTP is configured the Member receives the reset mail; completing the reset ends every existing session; and the audit log records link issuance and password completion. Enable TOTP for Compliance reviewers and Admins. A password reset does not remove TOTP, so the link alone cannot sign in to an account that uses it. The invitation sent when an application is approved is not displayed to the reviewer.

## Applications with manual approval

Applications are closed unless the operator sets `COMMUNITY_TENANT_SLUG` to the slug of an active workspace. The form at `/login?register=community` asks for a display name (up to 100 characters) and an email address and also sends the interface language. The server stores these with the request time and an HMAC-SHA-256 digest of the verified client address, keyed with a server-side secret; it does not store the address itself. The response is the same whether or not an application is stored. No new application is stored when the address already has an account in that workspace, already has a pending application, or had an application reviewed in the last 24 hours. Each client address may submit 20 applications per hour; the counter keeps the same digest and expires after one hour. Submission sends no mail. Each new application creates an anonymous `identity.registration_submitted` audit event with the application ID. The event metadata excludes the applicant's details.

An Owner or Admin sees each pending application's email address, display name and request time in the user administration page and approves or rejects it. The application row records the decision, the reviewer and the review time. A rejection sends no mail. The `admin.registration_rejected` audit event identifies the reviewer and application without copying applicant details into metadata. An approval requires SMTP. It creates a Member account in the workspace's default group, records `admin.user_invited` with the email domain and role, and mails the applicant a 7-day single-use setup link. If delivery fails, the link is cancelled. If delivery fails or the link expires before the account is set up, the application returns to the review list and a reviewer can send a new link. An application left unreviewed for 30 days can no longer be approved and leaves the review list.

An application row becomes eligible for deletion 30 days after its request or, once reviewed, 30 days after its review; an approved row is kept while its invitation is still outstanding. Deletion runs in batches of up to 64 rows when a later application is submitted. There is no scheduled deletion job, so eligible rows remain until another application arrives. The account created by an approval is an ordinary account and follows the rules in the previous section.

## Program keys and the chat gateway

The chat gateway is unavailable unless the operator assigns grants in `AI_GATEWAY_CONFIG` or, in the same setting, lists a workspace whose Owner may manage grants. A user with a grant can create up to 20 program keys in Settings. A key is shown once and kept only in page memory; the server stores its SHA-256 hash with the key ID, workspace, user, grant and creation time. Revoking a key, either by its user or by a delegated Owner, deletes that row, and so does a delegated Owner's removal of the user's grant; removing a grant from `AI_GATEWAY_CONFIG` stops the key without deleting the row. A key works only while its user is active, holds chat permission and still has the grant.

Suspending or deprovisioning an account permanently deletes all of the user's program key rows. Enrolling, replacing or removing an MFA authenticator also deletes them. Reactivation cannot restore the keys. The audit log records key creation, each revocation and gateway settings saved through the management API. Key events identify the key by ID and exclude its token and digest.

A chat-completion request runs through the browser chat pipeline. The policy gate checks every message in the request, subject to the grant's gate mode: `enforce` (the default) applies the rules and turns Warn and Require approval into Block; `monitor` turns every non-Allow action into Flag; and `off` applies no rules. The final user message and the reply are stored as a conversation owned by the key's user and follow the same retention; earlier messages in the request are sent to the model but not stored. Files uploaded through the gateway are stored like browser uploads. Unless the grant sets `monitor` to false, the server writes one line per gateway request to its standard output with the workspace ID, key ID, grant ID, module and HTTP status, and no message content.

Upstream provider keys for the gateway come from the operator's environment (`AI_GATEWAY_KEY_<ID>`) and are not stored in the database. For each upstream key the database keeps request, token and cost counters per workspace for the lifetime, for each UTC day and for each UTC month. These counters are not kept per user, and the release has no path that deletes them.

## Browser storage and third-party content

The web app's Content-Security-Policy limits scripts, styles, fonts, images, and connections to the deployment's own origin, except that images may also use data: sources. Fonts are bundled; the web app loads no third-party browser resource.

The server sets two strictly necessary authentication cookies: __Host-session for the access session (10 minutes) and __Host-refresh for refresh and rotation (up to 30 days). Both use Path=/, HttpOnly, Secure, and SameSite=Lax; logout expires both immediately. Program keys are sent as a Bearer header and use no cookie.

The web app writes four user-preference keys to localStorage: app.appearance.v2 (color mode, density, and update time), app.locale.v1 (language), app.chat.effort (reasoning-effort choice), and app.metadata (whether message metadata is shown). None of these cookies or keys is used for tracking or analytics.

## Project interactions

Issues, pull requests, discussions, commits, and other activity on the source-hosting platform are governed by that platform's [privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement). Public contributions and DCO sign-offs form part of the public project record.

Private security reports are used only to handle and fix the reported security issue, including receiving, assessing, reproducing, coordinating, remedying, and disclosing it. Do not include personal data or secrets beyond what is necessary. See [SECURITY.md](SECURITY.md).
