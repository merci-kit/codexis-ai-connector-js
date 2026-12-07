# Reuse audit — Merci SDK helpers for the Codexis client

**Status:** implemented. The core uses its own `src/transport/*`; the Merci
adapter accepts injected `MerciEventEmitter`, `InactivityTimeoutPolicy` and
`createLimiter`. See `docs/REUSE.md` §4 for the long-term extraction plan.
**Question:** can the standalone Codexis client reuse Merci SDK helpers (JSON, SSE, HTTP, events, retry, redaction, limits) without becoming a Merci-dependent library?

**Short answer:** yes, selectively. Some primitives are already public and safe to import; the most useful transport/redaction helpers are internal and should be **extracted** into a shared subpath or **copied with attribution**. The core client must not deep-import `merci-sdk/lib/*` or depend on the whole SDK. The Merci adapter may import public SDK exports directly.

---

## 1. The boundary

| Layer | May depend on `merci-sdk`? | Why |
|---|---|---|
| `@merci-kit/codexis-ai-connector-js` core | **No** (optional injected interfaces only) | Must work in any Node app, CLI, worker or other agent framework. |
| `@merci-kit/codexis-ai-connector-js/merci` | **Yes**, optional peer | It is the Merci integration layer; using Merci's emitter, timeout policy and limits is the point. |
| `@merci-kit/codexis-ai-connector-js/mcp` | **Yes**, optional peer | It uses `McpClient` / `loadMcpTools` from `merci-sdk/tools`. |

The core can still **accept** Merci primitives through narrow interfaces:

```js
import { MerciEventEmitter, InactivityTimeoutPolicy } from 'merci-sdk';
import { CodexisClient } from '@merci-kit/codexis-ai-connector-js';

const client = new CodexisClient({
    apiKey: process.env.CODEXISAI_API_KEY,
    emitter: new MerciEventEmitter(),                 // default: node:events EventEmitter
    streamTimeout: new InactivityTimeoutPolicy({ timeoutMs: 120_000 }),
});
```

This is dependency injection, not a dependency: the core only calls `on`/`emit`, `wrapStream`, and `run`.

---

## 2. Directly reusable — public exports

These are covered by the package `exports` map. Import them; do not copy.

| Export | Entry | Use in the connector |
|---|---|---|
| `MerciEventEmitter` | `merci-sdk` | Optional emitter for exact glob/priority/isolation behavior. |
| `EVENTS`, `stampEvent`, `stampStreamEvent`, `RunContext` | `merci-sdk` | Event envelope and correlation conventions. The connector can define `CODEXIS_EVENTS` with the same shape. |
| `InactivityTimeoutPolicy` | `merci-sdk` | SSE idle timeout; reset on every snapshot/keepalive. |
| `createLimiter`, `runBatch` | `merci-sdk` | Host-side fan-out: `limiter.run(() => session.run(...))`; no ad-hoc `Promise.all` stampede. |
| `ExponentialBackoffPolicy`, `NoRetryPolicy`, `createStreamingRetryPolicy`, `CircuitBreaker`, `getCircuitBreaker`, `runGuardedStep`, `isTransientError`, `HEADER_TIMEOUT_CODE`, `BODY_TIMEOUT_CODE`, `BREAKER_OPEN_CODE`, `hasTimeoutCode` | `merci-sdk` | GET retry/backoff and failure classification. Do **not** apply the policy to a Codexis send (see §5). |
| `MerciError`, `BackendError`, `ConfigurationError`, `AbortedError`, `isAbortError`, `wrapError` | `merci-sdk` | Adapter-side error mapping; core keeps its own `CodexisError` hierarchy. |
| `getLimits`, `setLimits`, `LIMITS`, `resolveLimit` | `merci-sdk` | Shared limit registry if the host already configures Merci. |
| `attachEventLogger`, `createStreamLogger`, `canonicalEventNames` | `merci-sdk` | Optional event logging bridge. |
| `EventEmitterApiObserver`, `CompositeApiObserver` | `merci-sdk` | Optional API observation; the connector can emit `api_request`/`api_response` in the same shape. |
| `createOtlpExporter`, `otelAttribute` | `merci-sdk` / `merci-sdk/otel` | Optional telemetry; map `chatId`/`messageId` to attributes. |
| `createCassette`, `cassetteKey`, `CASSETTE_MODES` | `merci-sdk` / `merci-sdk/cassette` | Test record/replay. The cassette wraps an adapter with `executeVendorRequest` + `consumeStream`; a Codexis adapter can implement both (send + SSE) or the connector can record raw HTTP fixtures instead. |
| `guardedParse`, `validateStrict`, `validateValue`, `extractAndParseJson` | `merci-sdk/json` | MCP text content and model-provided JSON. **Not** for Codexis REST bodies: those are strict JSON and should fail, not heal. |
| `flattenContent`, `raceWithAbort`, `withToolTimeout`, `capToolOutput`, `capToolOutputValue` | `merci-sdk/tools` | Merci tool-result formatting; cap long cited Markdown before it reaches the lead model. |

Verification: these names are exported from `lib/index.mjs`, `lib/support/json.mjs` (subpath `./json`), `lib/tools/index.mjs` (subpath `./tools`), and `lib/support/cassette.mjs` (subpath `./cassette`). The package is ESM-only and requires Node `>=22.13.0`.

---

## 3. Internal but reusable — copy or extract

These are generic and well-tested, but the package `exports` map does **not** expose them. A deep import such as `merci-sdk/lib/backends/transport/sse.mjs` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED` under Node's exports resolution, and would break on a package layout change.

| Module | What to reuse | Why it fits Codexis | Recommended action |
|---|---|---|---|
| `lib/backends/transport/sse.mjs` | `iterateSseLines`, `iterateSseEvents`, `iterateSseJson`, `sseLineTooLong` | Handles `\n`/`\r\n`/bare `\r`, comments, multi-line `data:`, UTF-8 split across chunks, line caps, abort, cleanup. Codexis v2 is SSE snapshots. | **Extract** to `merci-sdk/transport` (best) or **copy** into `src/transport/sse.mjs` with attribution and tests. |
| `lib/backends/transport/http.mjs` | `joinUrl`, `buildHeaders`, `defaultRequestTimeoutMs` | URL joining, header layering, timeout resolution. | **Copy** the two pure helpers; do not copy `postJson`/`getJson`/`postStream` (see §5). |
| `lib/support/body.mjs` | `readBodyTextCapped`, `readBodyTextCappedResult` | Bounds error bodies and JSON reads; cancels oversized bodies. Codexis `problem+json` can be large. | **Extract** or **copy**. |
| `lib/support/redact.mjs` | `redactUrl`, `scrubSecrets`, `scrubSecretsDeep` | Redacts bearer/API-key shapes, URL userinfo, PEM keys; keeps JSON parseable. | **Extract** to `merci-sdk/redact` or **copy**. Critical for logs/errors. |
| `lib/support/retry-policy.mjs` | `runWithRetry`, `sleepAbortable`, `retryAfterFromError`, `rateLimitDelayFromError` | Abortable retry loop and `Retry-After` parsing. The policy classes are public; the loop/helpers are not. | **Extract** the loop/helpers, or write a small GET-only retry wrapper around the public policies. |
| `lib/support/utils.mjs` | `canonicalJson`, `safeStringify`, `truncateForPrompt`, `estimateTokens` | Stable keys for cassette/idempotency; safe logging; prompt truncation. | **Copy** the few functions or expose a `merci-sdk/utils` subpath. |
| `lib/support/fs-store.mjs` | `writeJsonAtomic`, `readStoredJson`, `updateJsonAtomic` | Durable chatId store (Codexis chat per matter). | **Copy** or use a tiny own JSON store. |
| `lib/support/file-lock.mjs` | `withFileLock` | Cross-process chat lock for a multi-process deployment. | **Copy** only if the product needs multi-process writers; otherwise in-memory lock is enough. |
| `lib/core/emitter.mjs` | `MerciEventEmitter` | Glob/priority/isolation. | **Already public** at root; inject it. |

### Why not just add `merci-sdk` as a dependency?

- The core would pull the entire SDK (protocols, agent runtime, optional Playwright) for four small helpers.
- A core consumer who is not a Merci user would inherit Merci's environment, limits and release cadence.
- A version lock between the connector and the SDK would make independent release impossible.
- The connector's HTTP layer is genuinely different: `X-Api-Key`, multipart, binary download, `application/problem+json`, at-most-once sends.

### Why not deep-import?

- `exports` blocks it; a consumer would need `--experimental` hacks or a patched resolution.
- The internal path is not a contract; Merci can move it in a minor release.
- It couples the product to an unexported implementation detail.

---

## 4. Recommended extraction plan

### Option A — copy now, extract later (recommended for v1)

1. Copy `sse.mjs`, `body.mjs`, `redact.mjs` and the two pure URL/header helpers into `src/transport/` with:
   - the Apache-2.0 header and a comment naming the upstream file and commit (`merci-sdk` `v0.27.0` / commit `f6eb4c2`);
   - the connector's own tests for the edge cases (CRLF, comments, UTF-8 split, oversized line, abort, trailing line).
2. Write a Codexis-specific `request()`:
   - `X-Api-Key` header, `Accept: application/json` or `text/event-stream`;
   - JSON, multipart (`FormData`), binary download;
   - `problem+json` mapping (v2) and `{code,message}` (v1);
   - `requestId`, `WWW-Authenticate`, `Retry-After`;
   - no retry on POST.
3. Keep the core zero-dependency; expose injection points for `emitter` and `streamTimeout`. Fan-out, JSON healing and logging stay on the host/adapter side.

This ships fast and keeps the standalone promise. The cost is a small fork of ~600 lines that must be kept in sync.

### Option B — add public subpaths to Merci (recommended long-term)

In the SDK repo:

```json
"./transport": {
  "types": "./dist/types/lib/backends/transport/index.d.mts",
  "import": "./lib/backends/transport/index.mjs"
},
"./redact": {
  "types": "./dist/types/lib/support/redact.d.mts",
  "import": "./lib/support/redact.mjs"
}
```

Expose `iterateSse*`, `joinUrl`, `buildHeaders`, `readBodyTextCapped*`, `redactUrl`, `scrubSecrets*`. Add a small index with JSDoc and tests. Then the connector imports `merci-sdk/transport` and `merci-sdk/redact` as an **optional peer**, or a new `@merci/transport` package can be shared by both.

This is the cleanest: one implementation, one test suite, no fork. It requires an SDK release and a peer-dependency bump. Do it when the connector is no longer a prototype.

### Option C — depend on the whole SDK

Reject. The core would no longer be standalone, and the dependency graph would be disproportionate to the four helpers used.

---

## 5. What **not** to reuse

| Candidate | Why not |
|---|---|
| `postJson`, `getJson`, `postStream` from `http.mjs` | Tailored to bearer auth, JSON-only, vendor error factories. Codexis needs `X-Api-Key`, multipart, binary, `problem+json`, and different retry semantics. Reuse `joinUrl`/`buildHeaders` only. |
| `RetryPolicy` on `POST /chats/{id}/messages` | The send is not idempotent. A retry can double-charge credits and create a second turn. Use retry only for idempotent GETs. |
| `cassette` as a drop-in | It records normalized vendor stream events (`text`, `thought`, `tool_calls`), not raw HTTP. A Codexis adapter can implement `executeVendorRequest`/`consumeStream`, but raw HTTP fixtures or the mock server are simpler. |
| `guardedParse` for REST bodies | Codexis returns valid JSON. Healing a malformed body hides a real API/proxy error. Use strict `JSON.parse`; use `guardedParse` only for MCP `text` content or model-authored JSON. |
| `MerciError` as the core error type | It would force a Merci dependency and blur the boundary. Core defines `CodexisError`; the adapter maps to `MerciError`/`BackendError` where useful. |
| `OAI/AAI/GAI` transports | Wrong wire, wrong auth, wrong lifecycle (synchronous LLM streams vs asynchronous agent turns). |

---

## 6. Concrete reuse examples

### 6.1 Emitter injection

```js
import { MerciEventEmitter } from 'merci-sdk';
import { CodexisClient } from '@merci-kit/codexis-ai-connector-js';

const client = new CodexisClient({
    apiKey: process.env.CODEXISAI_API_KEY,
    emitter: new MerciEventEmitter({ strict: false }),
});
```

The core only requires `on`, `once`, `off`, `emit`, `onAny`. `MerciEventEmitter` adds globs (`codexis:*`), priority and listener isolation.

### 6.2 SSE idle timeout injection

```js
import { InactivityTimeoutPolicy } from 'merci-sdk';

const policy = new InactivityTimeoutPolicy({ timeoutMs: 120_000 });
const session = client.session().withStreamTimeout({ policy });
```

The core calls `policy.wrapStream({ stream, signal })`; a plain `{ timeoutMs }` uses the core's own fallback.

### 6.3 JSON

```js
import { guardedParse } from 'merci-sdk/json';

// MCP tool text or a model-authored JSON block:
const parsed = guardedParse({ input: text, options: { heal: true } });
// REST body: strict
const body = JSON.parse(await response.text());
```

### 6.4 Tool-result cap

```js
import { capToolOutput } from 'merci-sdk/tools';

const result = capToolOutput({ text: citedMarkdown, maxLength: 60_000 });
```

### 6.5 Cassette (tests)

```js
import { createCassette } from 'merci-sdk/cassette';
```

Use it only if the connector's transport exposes the adapter shape. Otherwise record raw HTTP exchanges in `test/fixtures/` and replay them with a local server; that is simpler and keeps the core independent.

---

## 7. Decision summary

| Need | Decision |
|---|---|
| Event emitter | Inject `MerciEventEmitter` in the adapter; core defaults to `node:events`. |
| SSE | Copy `sse.mjs` now; extract `merci-sdk/transport` later. |
| HTTP primitives | Copy `joinUrl`/`buildHeaders`; write a Codexis-specific request layer. |
| Body caps | Copy `body.mjs` or extract. |
| Redaction | Copy `redact.mjs` or extract; **must** be used in logs/errors. |
| Retry | Use public `ExponentialBackoffPolicy`/`isTransientError` for GETs; own at-most-once send policy. |
| Concurrency | Host-side: wrap `session.run()` with `createLimiter`/`runBatch`; no client option. |
| JSON | `merci-sdk/json` for MCP/model JSON; strict parse for REST. |
| Errors | Own `CodexisError` hierarchy; map in the adapter. |
| Tests | Mock server + raw fixtures; optional `merci-sdk/cassette`. |

**Bottom line:** reuse the **semantics and public primitives**, not the **vendor-specific transport**. The core stays standalone; the adapter gets the Merci feel. Extract the four generic internals into a public subpath when the connector graduates from prototype.

---

## 8. Verification performed

- 32/32 relevant root exports present in `lib/index.mjs`.
- `merci-sdk/json` exports `guardedParse`, `validateStrict`, `validateValue`, `extractAndParseJson`.
- `merci-sdk/tools` exports `flattenContent` and `capToolOutput`.
- `package.json` exposes `./json`, `./tools`, `./cassette`, `./otel`, but **not** `./transport` or `./redact`.
- A deep import of `merci-sdk/lib/backends/transport/sse.mjs` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`.
- `MerciEventEmitter`, `InactivityTimeoutPolicy`, `createLimiter`/`runBatch`, retry policies, errors and `attachEventLogger` are all public root exports.

