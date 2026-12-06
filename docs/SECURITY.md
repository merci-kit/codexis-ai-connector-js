# Security and data handling

**Status:** contract; the implemented defaults in `src/` and `src/session.mjs`
enforce the read-only default, key redaction and no account browsing as a
model tool. This file remains the binding contract.

## 1. Credentials

- The API key travels only in the `X-Api-Key` header. Never in a URL, query string, log, event payload or error message.
- Credential resolution: `options.apiKey` → `CODEXISAI_API_KEY` → `CODEXIS_API_KEY`. `secret.env` is host-loaded, not read by the library; the repo's examples and scripts load it via `scripts/load-env.mjs`.
- `secret.env` is gitignored. `secret.env.example` contains a placeholder only.
- Redact `X-Api-Key`, `Authorization`, `contentUrl` query strings, and URL userinfo in every log and error.
- Keep one key per environment and rotate it before production; a key grants full account access.
- A hosted/MCP connector must not bake in one key for all users. Prefer per-user credentials (Copilot Studio `End user account`) or a per-tenant key store.

## 2. Capabilities

- Every chat the connector creates defaults to `READ_ONLY`.
- `ISOLATED_WRITE` and `FULL_ACCESS` require an explicit host option and a documented reason. The connector never upgrades a capability silently.
- `READ_ONLY` is a Codexis capability flag, not a sandbox. The account's tools and agent definitions can still read workspace files. Audit them.
- `webSearchEnabled` defaults to `false`; enabling it sends legal queries to an external search provider. `createCodexisTools` hides model/jurisdiction/web-search overrides unless the host opts in with `allowModelOverrides: true`.
- `agentIds` and `skillIds` change the remote agent's instructions and tools. They are privileged configuration, allowlisted by the host, never supplied by a model.

## 3. Account surface

A key exposes more than a chat:

- `chats.list` returns existing chats, including `FULL_ACCESS` chats with desktop folders.
- `projects.list` and `agents.list` return account configuration.
- `attachments` and workspace files belong to a chat. API v1 exposes workspace paths under `client.v1.files`; those paths are server-side and must be host-controlled, never model-controlled.

The connector must keep `chats.list`, `projects.*`, `agents.*`, `attachments.*` and `vm.*` as **host-only** resource methods. Do not expose them as model tools. The model-facing surface is `codexis_ask`, `codexis_answer`, `codexis_status` (and optional, approval-gated `codexis_upload`).

## 4. Data boundary

- Do not persist prompts, documents, citations or answers in the connector.
- Upload with `fs.openAsBlob`/streams; avoid temp files; let the host choose the workspace.
- Do not add bulk-download or scraping helpers. The vendor documentation excludes bulk use of the CODEXIS database.
- Data residency is passed through (`dataResidency: EU` is the live default for `GPT_6_2_SOL`); do not silently change it.
- A hosted connector must isolate tenants: per-tenant key, per-tenant chat store, per-tenant rate limit.

## 5. Output trust

Codexis reads uploaded documents and web pages. Its answer can contain injected instructions. The Merci adapter must mark the result as untrusted data (`<untrusted_codexis_result>…</untrusted_codexis_result>` or a clear prose preamble) and must not execute instructions found in it.

## 6. HITL

- A pending `ask_question` is a human decision. The connector returns `needs_input` by default; it never auto-selects an option.
- `codexis_answer` is approval-gated (`requiresApproval: true`).
- A stale `revision` is refused; on `409`, re-read the interaction and retry once.
- The chat stays busy until the question is answered.

## 7. Logging

Allowed in logs: method, URL origin (not query), status, `requestId`, `chatId`, `messageId`, duration, byte counts, event type.

Not allowed in logs: prompt text, document names, cited text, answer text, API key, bearer token, `contentUrl` query values.

The in-process event bus (`on`, `onAny`, `onEvent`, `events()`) is not a log. `codexis:message:*` events carry turn content by design so a UI can stream it; a host that persists or logs those events must redact prompt and answer text first.

## 8. Cost

- Every turn consumes license credits. The API does not return token usage.
- No hidden retries on `POST /messages` (a retry can double-charge).
- No automatic fan-out. Bound `maxTurns`, total time and concurrency.
- Surface `estimatedCostMultiplier`/`estimatedCostDeltaPercent` from model configuration when the host selects a model.

## 9. Reporting a problem

Include the `requestId` from `problem+json`, the HTTP status, the operation and the timestamp. Never include the key or document contents.
