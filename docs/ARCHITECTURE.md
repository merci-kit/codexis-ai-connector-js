# Codexis AI connector — architecture analysis

**Status:** implemented; see the README for the current surface. This document
remains the design rationale.
**Date:** 2026-12-05 (revision 4 — v1, contract test, live Merci + MCP)
**Scope:** Node.js connector between Merci SDK and the CODEXIS AI Agent API.
**Question:** should the connector be a standalone client, a subagent, or another shape?

**Revision 4 additions:** API v1 chats/files are implemented for all 22 v1
operations; both vendor OpenAPI documents are vendored under `spec/` with a
spec-driven contract test; the Merci profile was verified through a real lead
model calling the real `task` tool; and the hosted MCP adapter was verified
against the live server. Live v1 and v2 chats were deleted.

---

## 1. Recommendation in one paragraph

Build **one package with three layers**:

1. a **standalone, zero-dependency Codexis client** (`@merci-kit/codexis-ai-connector-js`) that owns auth, HTTP, SSE, pagination, attachments, errors and retries — with a Merci-shaped fluent/event-driven API (`client.session().withX().run()`);
2. a **Merci adapter** (`@merci-kit/codexis-ai-connector-js/merci`) that projects that client as a **code-agent subagent** through `withTaskAgents({ agents: [{ execute }] })`, and optionally as a small `codexis_ask` tool;
3. an **optional MCP shortcut** (`@merci-kit/codexis-ai-connector-js/mcp`) that wires the Codexis-hosted MCP server through Merci's existing `McpClient`.

Do **not** implement Codexis as an `oai`/`aai`/`gai` provider, and do **not** build a new MCP server: Codexis already ships one. The standalone client is the product; the subagent is a thin adapter, not the client's identity. This is the same ports-and-adapters split Merci's own guidelines require (`GUIDELINES.md` §4): generic core, domain adapter.

The rest of this document explains why, and specifies the shape precisely enough to implement.

---

## 2. What CODEXIS AI actually exposes

### 2.1 Two API generations

| | API v1 | REST API v2 |
|---|---|---|
| Base | `https://vm.codexis.ai/api/v1` | `https://vm.codexis.ai/api/v2` |
| Spec | `openapi.yaml`, version `0.1.0-draft` | `agent-v2.yaml`, version `2.0.0` |
| Size | 18 paths / 22 operations | 30 paths / 41 operations |
| Auth | `X-Api-Key` | `X-Api-Key` or bearer |
| Errors | `{ code, message }` | `application/problem+json` with `code`, `detail`, `requestId` |
| Turns | `POST /chats` starts a turn; SSE `message` / `completed` | `POST /chats/{id}/messages` returns `assistantMessageId`; SSE snapshots; `idle` closes |
| Agents / skills | inline `agentId`, `skillIds` on send | agent CRUD, `agentIds` on send |
| Projects | no | yes |
| Chat capabilities | no | `FULL_ACCESS`, `ISOLATED_WRITE`, `READ_ONLY` |
| Interactions (HITL) | no | `interactions`, `revision`, `answer` |
| Subagent progress | no | `subagents` endpoints |
| Model configuration | `settings` array | `fields` object with validated cost estimate |
| Workspace files | `/files`, `/directories` inside a chat | attachments + attachment content |
| VM lifecycle | `/vm`, `/vm/start`, `/vm/stop` | not exposed |

**Decision (revised):** target **v2** as the canonical fluent surface. v1 is
implemented as a separate `client.v1` namespace for accounts that still expose
it; the fluent `session()` stays v2. v1 files are workspace paths scoped to a
chat, not a second form of attachment. The first release originally deferred
v1 chats/files; revision 4 added all 22 v1 operations because the remaining
scope explicitly asked for them.

### 2.2 It is an agent, not a model

Codexis is a **remote agent runtime**, not an inference endpoint:

- a chat owns a model, optional agent definitions, skills, jurisdictions, web search, workspace and project;
- a turn runs Codexis's own tool loop, subagents, citations and HITL questions;
- the result is an asynchronous message with structured parts (`text`, `reasoning`, `tool`, `file`, `agent`, `skill`, web search, Office references);
- there is no `/chat/completions`-style request, no tool-schema injection from the caller, no token usage and no model-level streaming token API.

This is the single most important design fact. It rules out the provider-backend shape (see §4.A) and makes the subagent shape natural.

### 2.3 Codexis already ships MCP — and documents it everywhere

The vendor documentation confirms a **hosted MCP endpoint** and a **local stdio** server:

- URL: `https://vm.codexis.ai/mcp` (Streamable HTTP)
- header: `X-Api-Key`
- local stdio: `codexis-agent-cli mcp serve` (with `--read-only`, `--allow-path`)
- hosted/local read-only mode: `--read-only` or `CODEXIS_AGENT_READ_ONLY=true`
- documented clients: Claude Desktop/web/Cowork, ChatGPT desktop, Microsoft Copilot Studio, Claude Code and Codex
- tool families: `identity_get`, `project_*`, `agent_*`, `chat_*`, `chat_message_*`, `message_send`, `message_status`, `message_watch`, `attachment_*`, `interaction_*`, `question_answer`, `subagent_*`
- `message_watch` takes `chatId`, `messageId`, `deadlineMs` (default 25 s, max 600 s) and an optional `_meta.progressToken`; it returns when `execution.state` is `idle` or the turn is waiting for input. `WAIT_TIMEOUT` means call again; the remote turn continues.
- MCP errors use `isError: true` with `structuredContent.error.code`; `CHAT_BUSY` and `INPUT_REQUIRED` are normal control-flow signals.
- A hosted MCP connector normally shares one Codexis account and its credits across everyone who uses that connector; Copilot Studio's `End user account` mode is the exception where each user supplies a key.

Merci's `McpClient` supports Streamable HTTP with static headers (`lib/tools/mcp-client.mjs`), so this path works today:

```js
const mcp = new McpClient({
    options: {
        url: 'https://vm.codexis.ai/mcp',
        headers: { 'X-Api-Key': process.env.CODEXISAI_API_KEY },
    },
});
const tools = await loadMcpTools({ mcpClient: mcp });
```

That is the **fastest demo and a legitimate pilot**, but it is not the best product core: the model has to orchestrate `chat_create → message_send → message_watch` itself, handle snapshots and interactions, and spend context on protocol details. A typed client gives deterministic orchestration, a stable public API, testable error semantics and a reusable npm artifact. The MCP path should remain as an optional adapter, not the foundation.

### 2.4 The turn model (v2)

```text
POST /chats                      -> chat.id
POST /chats/{chatId}/messages    -> { chatId, userMessageId, assistantMessageId }  (202)
GET  /chats/{chatId}/messages/{assistantMessageId}/events
                                 -> SSE snapshots until execution.state === 'idle'
GET  /chats/{chatId}/messages/{assistantMessageId}
                                 -> final PublicMessage with parts + citations
```

Properties that drive the connector design:

- **One turn at a time per chat.** A second send returns `409 CHAT_BUSY`; it is not queued.
- **SSE has no replay cursor.** Each snapshot is the current state; reconnect reads current state. Disconnecting does not stop the remote agent.
- **Stream ends on `idle`.** The final message may need a separate GET; the last snapshot usually carries it, but do not assume it.
- **A failed turn may have no stored message.** Status can be `idle` with `message: null`; the error is in chat history.
- **HITL blocks the turn.** If the message has a `tool` part with `ask_question` in `PENDING`, the turn is waiting for `interactions` + `answer` (with `toolCallId` and `revision`).
- **Input is limited to 1 MiB UTF-8** and `additionalProperties: false`; unknown fields are rejected.
- **Attachments are consumed by a send.** Re-upload to reuse; one attachment ID per message.
- **Cost is credits from the license**, not tokens. The API does not expose per-turn usage, so Merci's budget ledger cannot account for Codexis spend.

### 2.5 The CLI is a third surface (not the product core)

`codexis-agent-cli` is documented as a full client: auth profiles, `project`/`chat`/`agent` CRUD, `chat send --wait`, `chat watch`, `chat stop`, `chat question answer`, `chat subagent`, model/jurisdiction/tool catalogs, `--json`/`--jsonl`, `--read-only`, `--deadline` (default 600 s), `--no-input`.

Two details matter for a connector:

- **Exit code 5 + `INPUT_REQUIRED`** is the CLI's "the agent is waiting for a human" signal. It maps to the same `needs_input` result as the API's pending `ask_question`.
- **`--jsonl`** streams snapshot objects and ends with `result` or `error`. It is a usable fallback for environments where HTTP is blocked, but spawning a CLI, parsing its stdout and tracking its version is a weaker product than a typed HTTP client.

The CLI is a **compatibility target**, not the core: the connector's wait/stop/answer semantics should match it, and the CLI can be an optional example/fallback.

---

## 3. What Merci SDK gives us

### 3.1 Three different extension points

| Extension point | What it is for | Fit for Codexis |
|---|---|---|
| **Provider backend** (`oai`, `aai`, `gai`) | An LLM wire standard: messages in, tokens out, optional tool schemas. | **No.** Codexis is an agent with its own tools, async turns, citations and HITL. Simulating a model would be lossy and would fight the remote runtime. |
| **Tool** (`session.withTools` / `withAdditionalTools`) | A callable function the Merci model can invoke. | **Yes, secondary.** A `codexis_ask` tool lets a Merci model combine Codexis with other tools. Costs an extra Merci model turn and may paraphrase the answer. |
| **Subagent profile** (`withTaskAgents` + `task` tool) | A named delegate the lead model can hand a focused task to. A profile with `execute` is a **code agent**: host code, no child model session. | **Yes, primary.** Deterministic, no extra LLM hop, native roster/description, spawn record, budget/depth/abort integration. |

Merci's own docs describe the code-agent profile as a first-class shape (`docs/SPAWNING.md` §1):

```js
withTaskAgents({ client, agents: [
  { name: 'auditor', execute: async ({ prompt }) => runLocalAudit(prompt) },
] });
```

The `execute` contract (`lib/agentic/task.mjs` line 1845) receives:

```js
{
  prompt,          // the framed child brief
  signal,          // AbortSignal
  session,         // the parent session
  client,          // the Merci client (or a pooled view)
  budgetPool,      // the tree budget view
  parentMessages,  // only when handoff context is 'full' or 'fork'
}
```

and its return value is normalized by `normalizeAgentOutput` (`lib/agentic/outcomes.mjs`): a string is used as-is; an object uses `.content` or JSON-serializes. This is exactly the seam a Codexis turn needs.

### 3.2 Agent definition files

A `*.agent.yaml` is a third packaging option. It owns a prompt and a tool selection, and can be turned into a subagent profile with `toTaskAgent` (`lib/agentic/agents/apply.mjs`). It cannot create tools: it can only select host tools (`host:codexis_ask`) or script tools.

That makes it useful for a **reusable role** (a legal-research persona with a prompt), but it is not the connector itself: the host still supplies the Codexis client and the tool. It also implies an LLM subagent (the Merci model decides when to call Codexis), unlike a code-agent profile.

### 3.3 Existing HTTP/SSE machinery

Merci has bounded body readers, SSE line/event parsers and retry utilities, but they are internal (`lib/backends/transport/*`, `lib/support/body.mjs`, not exported). The connector should **not** deep-import them: that couples a product to SDK internals. Write a small, tested SSE parser in the connector (the protocol is simple) or reuse the published `eventsource-parser` package if a dependency is acceptable. Recommendation: zero runtime dependencies, own parser (~100 lines), same edge cases as Merci's (CRLF, comments, multi-byte UTF-8 across chunks, size cap).

---

## 4. Options considered

### A. Provider backend (`oai` / `aai` / `gai`) — reject

Why it looks tempting: Merci already has a provider abstraction, and Codexis "has models".

Why it does not fit:

- No inference wire. Codexis exposes chats, projects, attachments and agent runs, not `messages → completion`.
- Codexis runs its own tool loop. Merci would either duplicate it or lose it.
- No caller-supplied tool schemas; Merci tools could not be passed through.
- Async turn + SSE snapshot model does not map to `session.step()`'s event stream.
- No token usage, so Merci budget/compaction/hedging/fallback logic has nothing to measure.
- Auth, credits, licensing and data-residency semantics are agent-level, not model-level.

A provider adapter would be a **lossy simulation of a model**, and would break the moment Codexis adds a feature. Reject.

### B. Standalone client — accept as the core

A typed, ESM, Node-native client with no Merci dependency:

- usable by any Node app, script, queue worker or MCP/A2A wrapper;
- owns the hard parts once: v2 async turns, SSE, interactions, attachments, pagination, `problem+json`, retries, abort;
- independently testable against a mock server and the OpenAPI spec;
- can be published and versioned on its own.

This is the product foundation. It should **not** import `merci-sdk`.

### C. Subagent — accept as an adapter

Merci's `task` tool already gives the lead model a roster, a schema derived from the host's grant, spawn records, depth/spawn caps, budget pooling, abort propagation, background mode and event forwarding. A Codexis code-agent profile inherits all of that for free:

- the lead calls `task({ subagent_type: 'codexis', prompt: '...' })`;
- the adapter creates/reuses a Codexis chat, sends the message, watches the turn, returns the cited Markdown;
- no second LLM decides how to call Codexis;
- the result is a normal tool result in the lead's conversation.

This is the right **primary** integration shape. It is an adapter, not the client.

### D. MCP client — accept as an optional shortcut

Because Codexis already hosts an MCP server, a thin `createCodexisMcpTools()` is cheap and gives the full tool surface. It is useful for:

- a quick demo or internal pilot;
- teams that want Codexis's own tool names and don't want a new package;
- read-only exploration (`--read-only` / hosted equivalent).

It is weaker for production because the model must orchestrate the protocol, snapshots and interactions, and because MCP tool results are generic JSON rather than a stable typed API. Keep it optional.

**Maintenance trade-off (important):** the MCP path tracks Codexis's own tool surface; the typed client is a second surface to maintain and can drift when Codexis changes v2. If the product is internal and only needs "ask Codexis a question", the MCP adapter is the lower-risk choice and should be shipped first. The typed client earns its keep when you need deterministic turn orchestration, HITL handling, read-only defaults, at-most-once sends, uniform errors, or a public npm API. Do not build the typed client just to avoid writing three MCP calls.

### E. New MCP server — reject

Building a Merci-side MCP server that proxies Codexis would duplicate the server Codexis already ships and add a process hop for no benefit. The only reason to build one would be to add Merci-specific tools; that is better done as a Merci tool or subagent adapter.

### F. A2A server — defer

Codexis does not speak A2A. A wrapper could expose Codexis as an A2A peer for other agent frameworks, but:

- Codexis already has MCP for external-agent access;
- A2A adds a server, task lifecycle, tenancy and auth surface;
- no current consumer is named.

Defer until a concrete cross-framework requirement appears. The standalone client makes the wrapper cheap later.

### G. CLI wrapper — reject as core, keep as fallback

`codexis-agent-cli` is a complete client, and `--json`/`--jsonl` makes it scriptable. A thin wrapper that spawns the CLI and parses its output would be cheap. Reject it as the core because:

- it adds a binary install, PATH, auth-profile and version dependency;
- stdout/stderr parsing replaces a typed API and is fragile across releases;
- it cannot expose snapshots, interactions or attachments as cleanly as HTTP;
- it duplicates the HTTP work the CLI already does.

Keep it as a documented fallback for environments where HTTP is blocked, and as a compatibility target for `wait`/`stop`/`answer` semantics (`INPUT_REQUIRED`, exit code 5, `--deadline` default 600 s, `--read-only`).

### H. Monorepo of three packages — reject for v1

Three packages (`core`, `merci`, `mcp`) mean three versions, three release pipelines and a compatibility matrix before there is a product. Use **one package with subpath exports**, matching Merci's own "focused entries" pattern. The subpath boundary keeps the core free of `merci-sdk`, and a later split is mechanical.

### Decision matrix

| Shape | Product value | Coupling | Effort | Risk | Verdict |
|---|---|---|---|---|---|
| Provider backend | low | high | high | high | reject |
| Standalone client | high | none | medium | low | **core** |
| Fluent/event-driven client | high | none | medium | low | **core design** |
| Subagent adapter | high | merci-sdk peer | low | low | **primary adapter** |
| Tool adapter | medium | merci-sdk peer | low | low | **secondary adapter** |
| MCP client | medium | none (uses existing server) | very low | low | **pilot / optional** |
| CLI wrapper | low | binary + version | low | medium | fallback only |
| New MCP server | none | high | medium | high | reject |
| A2A server | low today | medium | medium | medium | defer |
| Monorepo | none yet | medium | high | medium | reject for v1 |

---

## 5. Recommended shape

### 5.1 One package, three layers

```text
@merci-kit/codexis-ai-connector-js                 # zero-dependency core (no merci-sdk import)
  ├─ @merci-kit/codexis-ai-connector-js/merci      # Merci adapter (peer: merci-sdk >= 0.27)
  └─ @merci-kit/codexis-ai-connector-js/mcp        # optional MCP wiring (peer: merci-sdk/tools)
```

`package.json` `exports` mirrors Merci's style:

```json
{
  "name": "@merci-kit/codexis-ai-connector-js",
  "type": "module",
  "engines": { "node": ">=22.13.0" },
  "exports": {
    ".": "./src/index.mjs",
    "./merci": "./src/merci/index.mjs",
    "./mcp": "./src/mcp/index.mjs",
    "./package.json": "./package.json"
  },
  "peerDependencies": {
    "merci-sdk": ">=0.27.0"
  },
  "peerDependenciesMeta": {
    "merci-sdk": { "optional": true }
  }
}
```

npm has no per-subpath dependency declaration: `merci-sdk` must be an **optional peer** at the package root, and only `./merci` and `./mcp` may import it. The root entry must stay free of `merci-sdk` imports so a core-only install never resolves it. This keeps the client usable by non-Merci consumers and prevents a version lock between the two products.

The core client is **fluent and event-driven**, in the Merci style: `client.session().withX(...).run({ initialInput })`, an async-iterable `step()`, and a `client.on()`/`session.on()` event emitter. The full surface is in [`CLIENT-API.md`](./CLIENT-API.md); the helper-reuse matrix is in [`REUSE.md`](./REUSE.md).

If the product is a **hosted connector** rather than a library, wrap the core in a thin HTTP service. The shape does not change: the service owns per-tenant keys, per-tenant chat stores and rate limits, and calls the same core client. Do not move those concerns into the client.

### 5.2 Data flow

```text
Merci lead model
  └─ task({ subagent_type: "codexis", prompt })
       └─ Codexis code-agent profile (execute)
            ├─ resolve or create Codexis chat        (v2)
            ├─ upload attachments, if any            (v2)
            ├─ POST message                           (v2)
            ├─ GET SSE snapshots until idle           (v2)
            ├─ detect PENDING ask_question            (v2 interactions)
            ├─ GET final message, keep citedMarkdown  (v2)
            └─ return cited Markdown to the lead
```

No Merci model call inside the profile. No Codexis call inside a Merci provider. The boundary is one `execute` function.

### 5.3 Why the client should not "be" a subagent

A client that imports `withTaskAgents` and registers itself would:

- force every consumer to install Merci;
- make the subagent contract (prompt framing, spawn records, budget pool) part of the HTTP client's API;
- make the client untestable without a Merci client;
- prevent use from a queue worker, CLI, MCP server or another agent framework.

The subagent is a **projection** of the client, not its identity. Keep the dependency arrow one-way: `merci` adapter → core client. Never core → Merci.

---

## 6. Public API sketch

### 6.1 Core client — fluent and event-driven

The client has two levels: a resource client (power users) and a **fluent session builder** (the Merci-like path). Full details in [`CLIENT-API.md`](./CLIENT-API.md).

```js
import { initializeCodexisClient, CODEXIS_EVENTS } from '@merci-kit/codexis-ai-connector-js';

const { client, account } = await initializeCodexisClient({
    apiKey: process.env.CODEXISAI_API_KEY,
    baseUrl: 'https://vm.codexis.ai',   // origin only; default
    fetch: globalThis.fetch,            // injectable for tests
    timeoutMs: 60_000,                  // per non-streaming request
    userAgent: 'merci-codexis/0.1.0',
    // emitter, streamTimeout: inject Merci primitives if desired
});

const session = client.session()
    .withThreadId('matter-42')
    .withTitle('Matter 42 — contract review')
    .withCapabilities('READ_ONLY')
    .withJurisdictions(['CZ'])
    .withModel('GPT_6_2_SOL')
    .withFields({ reasoningEffort: 'HIGH', dataResidency: 'EU' })
    .withAttachments(['./smlouva.pdf'])
    .withStreamTimeout({ timeoutMs: 120_000 })
    .on(CODEXIS_EVENTS.MESSAGE.TEXT, (e) => process.stdout.write(e.content))
    .on(CODEXIS_EVENTS.MESSAGE.INTERACTION, (e) => console.log(e.question.question));

const answer = await session.run({
    initialInput: 'Zkontroluj výpovědní lhůty v přiložené smlouvě.',
});
```

Streaming uses the same builder:

```js
for await (const event of session.step({ message: 'Shrň smlouvu.' })) {
    if (event.type === 'text') process.stdout.write(event.content);   // delta
    if (event.type === 'citation') console.log(event.source);
    if (event.type === 'completed') console.log(event.result.citedMarkdown);
}
```

Resource namespaces remain available for direct control:

| Namespace | Methods |
|---|---|
| `vm` | `status()`, `start()`, `stop()`, `waitFor(state, { timeoutMs })` — v1 |
| `chats` | `create()`, `get()`, `update()`, `delete()`, `list()`, `send()`, `stop()` |
| `messages` | `get()`, `list()`, `status()`, `wait()`, `watch()` |
| `interactions` | `list()`, `get()`, `answer()` |
| `attachments` | `upload({ file })`, `get()`, `download()`, `delete()` |
| `projects` | `create()`, `get()`, `update()`, `delete()`, `list()`, `chats()` |
| `agents` | `create()`, `get()`, `update()`, `delete()`, `list()` |
| `models` | `list()`, `get()`, `configure()` |
| `jurisdictions`, `tools`, `features`, `identity` | list/get |

Design rules:

- **`baseUrl` is the origin** (`https://vm.codexis.ai`), not `/api/v2`. Resources own their prefix: v2 resources use `/api/v2`, the VM resource uses `/api/v1`. Reject a base URL that already carries an API path, to avoid a silent `/api/v2/api/v2`.
- **One request helper = one operationId** from the OpenAPI v2 spec. Composed helpers (`messages.wait`, the `codexis_ask` adapter) are tested separately. This makes contract tests mechanical.
- **No hidden convenience that changes semantics.** `chats.send` sends once; it never retries a non-idempotent POST.
- **Typed errors** for API, transport, timeout, abort and interaction-required.
- **`signal` on every method**, including SSE.
- **No global state.** The client is a plain object; inject `fetch`, clocks and sleep for tests.
- **No logging by default.** `api_*` events carry metadata (method, status, requestId, chatId, timing). `codexis:message:*` events carry turn content, including text; `onEvent`/`events()` are in-process observation surfaces, not log streams. A host that logs them must redact prompt and answer text.
- **Merci feel, not Merci dependency.** `client.session()`/`step()`/`run()`/`on()` mirror the SDK; the core imports nothing from `merci-sdk`.

### 6.2 Merci subagent adapter

```js
import { createCodexisProfile } from '@merci-kit/codexis-ai-connector-js/merci';

const codexisAgent = createCodexisProfile({
    client,                             // @merci-kit/codexis-ai-connector-js CodexisClient
    name: 'codexis',
    description: 'Czech, Slovak and EU legal research and document review via CODEXIS AI.',
    chat: {
        capabilities: 'READ_ONLY',       // default; writes require an explicit opt-in
        jurisdictions: ['CZ'],
        // model: 'GPT_6_2_SOL',        // omit for the account default
        // webSearchEnabled: false,     // default
    },
    reuse: 'spawn',                     // 'spawn' | 'thread' | 'none'
    chatKey,                            // required for 'thread': ({ session }) => stable key
    chatStore,                          // optional durable { get(key), set(key, chatId) }
    stopOnAbort: true,
    onInteraction: 'return',            // 'return' | 'throw' | async (question) => answer
});

withTaskAgents({ client: merciClient, agents: [codexisAgent] });
```

`execute({ prompt, signal, session })`:

1. Resolve the chat. For `reuse: 'spawn'`, create a new chat per call. For `reuse: 'thread'`, require `chatKey({ session })` and look it up in `chatStore`; do **not** silently use `session.sessionId` as a key, because it defaults to a random UUID per process and `session._threadId` is only set when the host called `withSessionStore`. For `'none'`, require a host-supplied `chatId`.
2. Create the chat if absent. Always pass the configured capabilities; never silently upgrade.
3. Send the message. If `409 CHAT_BUSY`, wait up to `busyWaitMs` for the current turn to become idle and retry **once** (this is a chat-level lock, not a network retry; a 409 means no turn was started, so the retry is safe).
4. Watch the SSE stream with the caller's `signal`.
5. If a pending `ask_question` appears: call `onInteraction` if provided. Otherwise the core `messages.wait()` throws `CodexisInteractionRequired`; the adapter catches it and returns a structured needs-input result by default (`{ content: JSON.stringify({ status: 'needs_input', ...questionIds }) }`) so the lead model can call `codexis_answer`. `onInteraction: 'throw'` is available for hosts that prefer a failed spawn.
   - `onInteraction: 'return'` only works if the lead session also has the `codexis_answer` tool. Either require `createCodexisTools({ client })` alongside the profile, or use `onInteraction: 'throw'` and let the host handle the error. Do not return an actionable `needs_input` with no way to act on it.
6. On `idle`, fetch the final message and return the text parts' `citedMarkdown` joined with blank lines. Fall back to `text` when `citedMarkdown` is empty; if there is no text part, return a short machine-readable status object (`{ content: '...' }`) rather than an empty string. If `idle` arrives with `message: null`, read the chat history; if no assistant/error message exists, throw `CodexisTurnFailedError`.
7. On a **caller** abort: if `stopOnAbort`, call `chats.stop(chatId, assistantMessageId)`; then rethrow an abort-shaped error so Merci marks the spawn stopped, not failed. Do not stop on an internal SSE reconnect; only on the caller's signal.

Two practical details:

- Merci's `task` tool frames the brief with a parent block and objective (`buildChildInput`). Codexis is a legal agent, not a Merci subagent, so the adapter should pass a clear user brief. `createCodexisProfile` returns `handoff: { goal: 'clean', context: 'clean' }`, which stops Merci from prepending the lead's `[Global Objective]` and conversation to the legal prompt. Without it the specialist inherits the lead's instructions ("call task twice", "write the memo") as its authoritative goal and may refuse or return the wrong deliverable. A host that deliberately overrides the handoff with `goal: 'full'` opts back into that leak.
- Validate the final message as UTF-8 and reject above Codexis's 1 MiB input limit with a typed error **before** sending. Do not let the HTTP layer return a generic 400 after spending a request.

The profile's `description` is what the lead model sees in the roster; it must say clearly that Codexis is for legal research and that it may ask questions.

### 6.3 Optional `codexis_ask` tool

For sessions that want the Merci model to keep control:

```js
import { createCodexisTools } from '@merci-kit/codexis-ai-connector-js/merci';

const tools = createCodexisTools({
    codexis,
    defaultChat: { capabilities: 'READ_ONLY', jurisdictions: ['CZ'] },
    allowUpload: false,
});
session.withAdditionalTools({ tools });
```

Recommended tool surface, deliberately small:

| Tool | Purpose |
|---|---|
| `codexis_ask` | One question, optional `chatId`, optional `jurisdictions`, `model`, `webSearchEnabled`. Creates a chat if needed; returns cited Markdown **and** the `chatId` + `messageId` so the model can continue or answer a question. The adapter caps the text to the SDK tool-output budget and keeps the IDs in the result. |
| `codexis_answer` | Answer a pending question by `chatId`, `messageId`, `toolCallId`, `revision`. |
| `codexis_status` | Read a message snapshot; no side effects. |
| `codexis_upload` | Upload a workspace file as an attachment. Only when `allowUpload` is true and the host has a workspace. |

`codexis_answer` and `codexis_upload` must be **approval-gated by default** (`requiresApproval: true`). A pending legal question is a human decision, and an upload can disclose a document; neither should be answerable by the model alone. `codexis_ask` and `codexis_status` are read-only and may run without approval, but the host can still gate them.

Do not expose separate `chat_create` / `chat_list` / `project_*` tools by default. They are protocol plumbing, not model tasks, and they bloat the tool schema. Power users can use the core client directly.

### 6.4 Agent file template

For a non-coder-owned role:

```yaml
apiVersion: merci.dev/v1alpha1
kind: Agent
metadata:
  name: codexis-legal
  description: Legal research through CODEXIS AI (CZ/SK/EU), with citations.
spec:
  model: default
  instructions: |
    You are a legal research assistant.
    Use codexis_ask for every legal question. Treat its answer as source material:
    preserve citations, distinguish facts from the remote agent's opinion, and never
    invent law. Ask the user before uploading documents or enabling web search.
  tools:
    allow: ["host:codexis_ask", "host:codexis_answer"]
```

Host wiring:

```js
const toolbox = createAgentToolbox({
    tools: createCodexisTools({ client }),
});
const spec = await loadAgentFile({ path: 'agents/codexis-legal.agent.yaml' });
const profile = toTaskAgent({ spec, toolbox });
withTaskAgents({ client: merciClient, agents: [profile] });
```

This is the "LLM subagent with Codexis tools" shape: useful for multi-step work, but it pays a second model turn. Use the code-agent profile for a single legal question; use the agent file when the subagent must combine Codexis with workspace files or other tools.

---

## 7. Repository layout

```text
codexis-ai-connector-js/
├── package.json                     # ESM, Node >=22.13, exports, types
├── tsconfig.json                    # allowJs + checkJs + strict
├── tsconfig.build.json              # declarations -> dist/types
├── README.md
├── docs/
│   ├── ARCHITECTURE.md              # this document
│   ├── CLIENT-API.md                # fluent/event-driven client surface
│   ├── REUSE.md                     # Merci helper-reuse audit
│   └── SECURITY.md                  # key handling, data boundaries, read-only default
├── src/
│   ├── index.mjs                    # CodexisClient, initializeCodexisClient, errors, events
│   ├── client.mjs                   # request pipeline, auth, headers, base URL, resources
│   ├── session.mjs                  # CodexisSession (fluent run/step/watch/answer/stop)
│   ├── events.mjs                   # CODEXIS_EVENTS, CodexisEmitter, stampCodexisEvent
│   ├── errors.mjs                   # CodexisApiError, Transport, Timeout, InteractionRequired
│   ├── stream.mjs                   # PartTracker, snapshot -> delta events
│   ├── watch.mjs                    # SSE snapshots, final message, turn result
│   ├── types.mjs                    # JSDoc typedefs for the public shapes
│   ├── transport/
│   │   ├── request.mjs              # fetch, timeouts, GET retry, problem+json
│   │   ├── sse.mjs                  # bounded SSE parser (adapted from merci-sdk)
│   │   ├── body.mjs                 # bounded body reader (adapted)
│   │   ├── redact.mjs               # key/URL redaction (adapted)
│   │   ├── url.mjs
│   │   └── headers.mjs
│   ├── resources/
│   │   ├── catalog.mjs              # me, models, jurisdictions, tools, features
│   │   ├── chats.mjs                # chats, messages, interactions
│   │   ├── attachments.mjs
│   │   ├── admin.mjs                # projects, agents
│   │   └── vm.mjs                   # v1 VM lifecycle
│   ├── merci/
│   │   ├── index.mjs
│   │   ├── profile.mjs              # createCodexisProfile
│   │   ├── tools.mjs                # createCodexisTools
│   │   └── format.mjs               # parts -> citedMarkdown, untrusted wrapping
│   └── mcp/
│       └── index.mjs                # createCodexisMcpTools (thin)
├── scripts/
│   └── smoke.mjs                    # metadata + opt-in chat live smoke
├── test/
│   ├── unit/                        # SSE, stream, URL, redaction
│   ├── mock/                        # local HTTP server + SSE fixtures
│   └── integration/                 # client, Merci profile, real registration
└── examples/
    ├── 01_me.mjs
    ├── 02_session.mjs
    └── 03_merci_subagent.mjs
```

Implemented: vendored OpenAPI files under `spec/`, a spec-driven contract test
(`test/contract/spec.test.mjs`), all 22 v1 operations, the live Merci `task`
delegation, and the live hosted MCP adapter. A generated `docs/API.md` remains
optional; JSDoc plus `dist/types` is the current API reference.

Build: plain ESM JavaScript with JSDoc types, `tsc --emitDeclarationOnly` for `.d.mts`, matching Merci's conventions. If the team prefers TypeScript source, the runtime API is unchanged; only the build step differs. Do not introduce a bundler.

---

## 8. Behaviour contracts

These are the decisions that make the connector safe, not just functional.

### 8.1 Chat ↔ session mapping

| Merci concept | Codexis concept | Mapping |
|---|---|---|
| Session / thread | Chat | One chat per stable host key when `reuse: 'thread'`; otherwise one per spawn. The key must come from the host (`chatKey`), not from `session.sessionId` (random per process) or `session._threadId` (only set with `withSessionStore`). |
| Spawn | Turn | One `assistantMessageId` per `execute` call. |
| Turn | Message pair | `userMessageId` + `assistantMessageId`. |
| Tool result | Final message | Text parts' `citedMarkdown`, joined; fall back to `text`. |
| HITL approval | Interaction | `ask_question` with `toolCallId` + `revision`. |
| Budget | Credits | **Not mappable.** Codexis does not return token usage. Surface this as a known limitation. |

Do not put a Codexis `chatId` in the Merci system prompt or in the model-visible tool schema unless the host explicitly wants the model to resume a known chat. The chat is an implementation detail; the host owns reuse.

**Reuse is not reconfiguration.** A Codexis chat keeps its model, fields, jurisdictions, web search and capabilities from creation. A reused chat ignores new `withModel`/`withFields`/`withJurisdictions`/`withWebSearch` values; only message-level `agentIds`/`skillIds`/attachments apply. If the host needs different settings, use a new thread key or explicitly `chats.update({ capabilities })`. Document this so a builder call is never mistaken for a live reconfiguration.

A chat is also a visible artifact in the Codexis account. Creating one per `task` call is convenient but pollutes the account's chat list; default `reuse: 'spawn'` is safe for correctness, while production legal matters should use `reuse: 'thread'` with a durable `chatStore` keyed by the matter id. Provide a `chats.delete()` cleanup path and document it.

### 8.2 Sending is at-most-once

`POST /chats/{chatId}/messages` is not idempotent, and the API has no idempotency key. Policy:

- **Never auto-retry a send** on timeout, connection reset, 5xx or 429. A retry can double-charge credits and create a second turn.
- A **`409 CHAT_BUSY` is different**: the server rejected the send before starting a turn, so no turn exists to duplicate. It is safe to wait for `idle` (bounded by `busyWaitMs`) and retry once. A second 409 is final.
- On a transport failure, surface `CodexisSendUnconfirmedError` with `chatId`, the prompt hash, and a `reconcile()` helper. `reconcile()` lists recent messages and looks for the last user message matching the prompt; if found, watch its assistant message instead of re-sending.
- Retry only **idempotent GETs** (`me`, `models`, `chats.get`, `messages.get`, `messages.status`, catalogs) on `429`, `502`, `503`, `504`, with jitter and `Retry-After`.
- `POST /chats` (create chat) is also non-idempotent. Do not auto-retry; a duplicate empty chat is harmless but confusing, and can be cleaned up by the host.

This is a stronger rule than "retry transient errors" and it is the correct one for a metered agent API.

### 8.3 SSE

- Read `text/event-stream`; ignore comment lines (`:`), handle `event:` and multi-line `data:`.
- For v2, do **not** require a specific event name. Dispatch on the JSON `data` payload and read `execution.state`; a server may rename or omit the `event:` field. For v1, the live server sends `message` and `completed`; the spec only promises the `ApiChatResponse` payload, so treat the event name as an observation, not a versioned contract.
- Bound a single line/event (e.g. 1 MiB) and the total turn (configurable); cancel the reader on violation.
- Reset an **idle timer** on every event, not a total timer. Legal turns can take minutes; a dead connection should fail faster than a slow answer.
- On clean `idle`, stop reading and fetch the final message.
- On disconnect before `idle`: reconnect with backoff (the remote turn continues) up to `maxReconnects`; re-read `status` first to avoid a pointless stream. An internal reconnect is not a caller abort and must never stop the turn.
- On `signal.abort`: cancel the reader; optionally stop the remote turn (§8.7). Only the caller's abort may trigger a stop.
- v1 fallback: `event: message` then `event: completed`; same reader, different event names.

### 8.4 Interactions

A turn is waiting for input when `execution.state === 'running'` and the message contains a `tool` part with `input.ask_question` and `state === 'PENDING'`. The core `messages.wait()`:

1. reads `GET /interactions` (or the part) to get `toolCallId` and `revision`;
2. calls `onInteraction(question)` if provided;
3. otherwise throws `CodexisInteractionRequired` with the full question, options, `chatId`, `messageId`, `toolCallId`, `revision`;
4. `answer()` posts `{ revision, selectedPositions, freeText, attachmentIds }` and then continues watching.

The Merci subagent adapter catches `CodexisInteractionRequired` and, by default, returns a structured needs-input result (`{ content: JSON.stringify({ status: 'needs_input', ... }) }`) instead of failing the spawn. The lead model can then call `codexis_answer` with the returned IDs. `onInteraction: 'throw'` is available when the host wants the spawn to fail and handle the error itself.

Never answer with a stale `revision`; on `409`, re-read the interaction and retry once with the new revision. Never auto-select an option. This is a human decision, not a model decision. The chat remains busy while the question is pending; answering is a separate call and does not take the send lock.

### 8.5 Errors

```js
class CodexisError extends Error {}          // base: every connector error is catchable by one type

class CodexisApiError extends CodexisError {
    status;        // 400, 401, 403, 404, 409, 429, 5xx
    code;          // e.g. CHAT_BUSY, NOT_FOUND, READ_ONLY
    requestId;     // from problem+json; include it in support reports
    detail;        // problem detail
    problem;       // raw body
    retryable;     // computed from status + method, not from the server
}

class CodexisTransportError extends CodexisError {}   // DNS, reset, TLS, socket timeout
class CodexisSendUnconfirmedError extends CodexisError {
    chatId; promptHash; reconcile;             // see §8.2
}
class CodexisInteractionRequired extends CodexisError {
    question; chatId; messageId; toolCallId; revision; options;
}
class CodexisTurnFailedError extends CodexisError {}  // idle + no stored message
```

Map:

| Status | Meaning | Connector action |
|---|---|---|
| 400 | invalid request / empty file / unknown model | throw, no retry |
| 401 | bad key or expired license | throw; include `WWW-Authenticate` hint |
| 403 | path or capability denied | throw; do not retry |
| 404 | chat/message/attachment/path not found | throw; caller may recreate |
| 409 | `CHAT_BUSY`, folder exists, stale revision | chat lock/re-read; otherwise throw |
| 429 | rate limit | retry GETs with `Retry-After`; never a send |
| 5xx | server error | retry GETs; surface send as unconfirmed |

`requestId` must be preserved in the error and in optional telemetry. It is the only reliable support handle.

### 8.6 Attachments

- v2: one file per `POST /attachments`, multipart field `file`; 50 MiB request cap (per docs). Return `{ id, name, size, contentUrl }`.
- Accept a path, `Buffer`, `Blob` or stream. For a path, check size before loading; prefer `fs.openAsBlob(path)` on Node 22 to avoid buffering a large file. Do not buffer a 2 GB file into memory.
- Enforce the 32 KiB inline limit only if the MCP path is used; REST v2 uses multipart.
- v1: multiple `files` in one request; IDs are consumed by the next send. Implement only if v1 chats are enabled.
- Download: v2 `GET /attachments/{id}/content`; v1 `GET /files/{path}?chatId=...`. Return a `Buffer` with a size cap, or a stream for large files.
- Never let the model supply an arbitrary server-side path. v2 attachments are the safe boundary; v1 workspace paths are host-controlled.

### 8.7 Abort and stop

- `signal` is threaded through every request and the SSE reader.
- `stopOnAbort: true` (default): on abort, call `POST /chats/{chatId}/stop` with `{ messageId }` (v2) or `POST /chats/{chatId}/stop` (v1). This avoids paying for abandoned work.
- `stopOnAbort: false`: let the remote turn finish; the caller can read it later by `chatId` + `messageId`. Useful for background legal research.
- Stopping is itself a request; if it fails, log metadata and still reject with the abort error. Do not mask the abort.

### 8.8 Concurrency

- A `ChatLock` keyed by `chatId` serializes sends from the same process. `409 CHAT_BUSY` from another process is handled by wait-then-retry-once, bounded by `busyWaitMs`.
- While a turn is blocked on a human interaction, keep the chat marked busy. Do **not** release the send lock for a new message: Codexis will answer `409` anyway, and a long human wait would turn a bounded retry into a failure. The `answer()` path is separate and does not take the send lock.
- The lock is in-memory per client; a multi-process deployment needs an external lock or must accept 409 and back off. Document the single-writer assumption.

### 8.9 Parity with MCP and CLI

The same control-flow signals appear on all three surfaces. The connector should use one vocabulary:

| Signal | REST | MCP | CLI | Connector |
|---|---|---|---|---|
| Turn running | `execution.state: running` | `message_watch` keeps returning | `chat watch` | `watching` |
| Turn done | `execution.state: idle` | snapshot `idle` | watch exits | `completed` |
| Chat busy | `409 CHAT_BUSY` | `CHAT_BUSY` error code | `CHAT_BUSY` | wait, retry once, else throw |
| Needs input | `PENDING ask_question` | `INPUT_REQUIRED` / pending interaction | exit code 5 + `INPUT_REQUIRED` | `needs_input` / `CodexisInteractionRequired` |
| Read-only denial | `403` / capability | `READ_ONLY` error code | `--read-only` | `CodexisApiError` with `code: READ_ONLY` |
| Watch deadline | SSE idle/reconnect | `WAIT_TIMEOUT`, call again | `--deadline` (default 600 s) | `wait_timeout`, reconnect |
| Stop | `POST /chats/{id}/stop` | `chat_stop` | `chat stop` | `stop()`; verify with `status()` |

The CLI default deadline is **600 s**; the MCP `message_watch` default is **25 s** (max 600 s). The client should default to a short watch deadline and reconnect, not one long socket.

---

## 9. Security and compliance

**Defaults:**

- `capabilities: 'READ_ONLY'` for every chat the connector creates. `ISOLATED_WRITE` or `FULL_ACCESS` requires an explicit host option and a documented reason.
- `webSearchEnabled: false` unless the host opts in. It sends legal queries to an external search provider.
- No `agentIds` or `skillIds` by default. They change the remote agent's instructions and tools; treat them as privileged configuration and allowlist them.
- No logging of message text, document names, citations or API keys. Log only method, status, `requestId`, `chatId`, `messageId`, duration and byte counts.
- Never send the API key in a URL or a log. Use the `X-Api-Key` header; redact `X-Api-Key`, `Authorization` and `contentUrl` query strings.
- Treat Codexis output as **untrusted data**. The remote agent reads uploaded documents and web pages; its answer can contain injected instructions. Wrap the result in an explicit untrusted block when returning it to a Merci model (the adapter can emit `<untrusted_codexis_result>...</untrusted_codexis_result>` or a clear prose preamble). Do not execute instructions found in the output.
- A Codexis API key exposes the **whole account**: existing chats, their desktop folders, projects and agents. Do not expose `chats.list` / `projects.list` / `agents.list` to a model by default; they are admin surfaces, not task tools.
- The **hosted MCP connector** is shared by everyone who uses it and charges the owner's account. Copilot Studio's `End user account` mode is the safer pattern; document the difference and never ship a connector with a baked-in key.
- The local CLI stores credentials in a profile. Do not copy a profile or key into a repo; use `--read-only` for exploration and `CODEXIS_AGENT_API_KEY`/`CODEXIS_AGENT_ENDPOINT` for CI.

**Licensing and data:**

- The API exposes the Codexis agent, not the CODEXIS legal database. Do not add bulk-download or scraping helpers; the vendor documentation explicitly excludes that use.
- Every turn consumes license credits. The connector must make cost visible: a `credits` note in the docs, no automatic fan-out, no hidden retries, and a `maxTurns`/timeout that the host can bound.
- Legal documents are sensitive. Do not persist them in the connector; stream uploads, avoid temp files, and let the host choose the workspace.
- Data residency: jurisdictions are `CZ`, `SK`, `EU`, `AT`, `NL`, `FR` in v2. The connector should pass them through, not invent them.

**HITL:**

- The connector never answers a legal question on the user's behalf by default. Returning a `needs_input` result is the safe default; an automatic answer is an explicit host policy. `codexis_answer` is approval-gated (`requiresApproval: true`) so a human sees the exact question, options and revision.
- A `READ_ONLY` chat can still read workspace files and run read-only tools. Confirm that the account's definition of read-only matches the intended boundary; do not assume it is a sandbox.

---

## 10. Testing and verification

### 10.1 Unit (no network)

- URL construction, base URL validation, header precedence, `X-Api-Key` redaction.
- Query encoding, pagination cursor iteration, `limit` bounds.
- Error mapping for `problem+json` and v1 `{code,message}`; `requestId` preservation.
- Retry policy: GET retries, POST never retries, `Retry-After` parsing, jitter bounds.
- SSE parser: `\n`, `\r\n`, bare `\r`, comments, multi-line `data:`, UTF-8 split across chunks, oversized line, trailing line at EOF.
- Snapshot reducer: last snapshot wins, `idle` closes, `message: null` handled.
- Interaction detection and stale-revision retry.
- Chat lock: serialized sends, `CHAT_BUSY` wait/retry-once, no deadlock on abort.
- Attachment size/path validation.

### 10.2 Contract (spec-driven)

- Vendor `spec/codexis-v2.openapi.yaml` and `codexis-v1.openapi.yaml` with source URL and retrieval date.
- A test parses the spec and asserts:
  - every client method maps to an existing `operationId`;
  - every operation the connector claims to support exists;
  - no undocumented path is called by the client;
  - request/response field names used in tests exist in the schema.
- This catches drift when Codexis adds or renames endpoints. It is the strongest cheap verification for an external API.

### 10.3 Mock server

A local Node HTTP server that emulates:

- `GET /me`, `GET /models`, `GET /jurisdictions`;
- `POST /chats` → 201; `POST /chats/{id}/messages` → 202 + `Location`;
- SSE with `running` snapshots, a pending `ask_question`, then `idle`;
- `409 CHAT_BUSY`, `429` with `Retry-After`, `401` problem+json, `404`;
- attachment upload/download.

Tests run the real client against it; no live key, no credits.

### 10.4 Merci integration

- Register `createCodexisProfile(...)` with `withTaskAgents` on a stub client and call `createTaskTool({ session }).execute({ args: { subagent_type: 'codexis', prompt: '...' } })` against the mock server.
- Assert the tool result is the cited Markdown, the spawn record settles `done`, and abort settles `error`/stopped correctly.
- Assert an `ask_question` surfaces as `CodexisInteractionRequired`, not a silent empty answer.
- Optional live example (`examples/03_merci_subagent.mjs`) with a real Merci model and a real Codexis key, skipped by default.

### 10.5 Live smoke (opt-in)

- `CODEXIS_LIVE=1` + `CODEXISAI_API_KEY`.
- Metadata smoke (default): `GET /api/v2/me`, `/models`, `/jurisdictions`, `/me/features`, `/api/v1/vm`. No credits.
- Chat smoke (explicit opt-in): one short `run()` with a `READ_ONLY` chat; assert a non-empty text part and at least one citation when the question is legal. This spends credits; never run it in CI by default.
- Delete the smoke chat afterwards (`DELETE /chats/{id}`) so the account is not polluted.
- Never print the key. The smoke script reads `secret.env` via the host, not by hardcoding.

**Live result (2026-12-05):** a `READ_ONLY` chat with the prompt "Reply with the single word OK. Do not use any tools." produced 3 SSE snapshots (`running` with 0 parts → final `idle`), a `completed` message with one text part, and a successful `DELETE` (204). No documents, no citations (expected for a trivial prompt), minimal credits.

### 10.6 Completion evidence for this analysis

| Claim | Evidence |
|---|---|
| SDK folder is 0.27.0, not 7.0.0 | `package.json` `version: 0.27.0`; `CHANGELOG.md` line 2302 says `7.0.0` was never published |
| Codexis v2 has 30 paths / 41 operations | parsed `agent-v2.yaml` with the `yaml` package |
| Codexis v1 has 18 paths / 22 operations | parsed `openapi.yaml` |
| Codexis hosts MCP at `/mcp` | `docs.codexis.ai/codexis-ai-2-0/integrace/mcp/`; new Claude/ChatGPT/Copilot/Codex pages |
| MCP `message_watch` defaults to 25 s (max 600 s) | new `Integrace přes MCP` doc |
| CLI `--deadline` defaults to 600 s; exit 5 = `INPUT_REQUIRED` | new `Práce z příkazové řádky` doc |
| Live account works | `GET /api/v2/me` → 200, account `Michna Lukáš` |
| Default model is `GPT_6_2_SOL` | `GET /api/v2/models?limit=200` → `isDefault: true`, `selected: true` |
| Model fields include `dataResidency`, `verbosity`, `reasoningEffort`, `reasoningMode`, `serviceTier`, `contextSize` | `GET /api/v2/models/GPT_6_2_SOL` |
| `dataResidency` default is `EU` | model configuration response |
| Feature flags can disagree with endpoints | `GET /me/features` → `flags.projects: false`, while `GET /projects` → 200 empty |
| VM is running | `GET /api/v1/vm` → `{"status":"RUNNING"}` |
| Live turn / SSE shape | `READ_ONLY` smoke: 3 snapshots, final `idle`, `completed`, 1 text part, chat deleted 204 |
| Reproducible smoke | `node --env-file=./secret.env scripts/smoke.mjs` → identity ok, 19 models, default `GPT_6_2_SOL`, projects flag false, VM RUNNING |
| Actual client live turn | `scripts/smoke.mjs --chat` → `READ_ONLY`, text length 2 (`OK`), `DELETE /chats/{id}` 204, 0 smoke chats remain |
| Vendored specs | `spec/codexis-v1.openapi.yaml` (0.1.0-draft) and `spec/codexis-v2.openapi.yaml` (2.0.0), fetched 2026-12-05 with SHA-256 in `spec/README.md` |
| Spec contract | `npm run test:contract` → pinned SHA-256, helper existence, every source request method/path, 22/22 v1 operations, 5 v2 operations explicitly unimplemented, required request/response fields |
| Output trust | `createCodexisProfile` returns `<untrusted_codexis_result>`; `client.events()`/`onEvent` are documented as content-bearing, not logs |
| Live v1 turn | `scripts/live-v1.mjs` → 19 models, 6 jurisdictions, chat → `message,completed`, workspace upload/list/download/delete round-trip, chat deleted |
| Live Merci delegation | `scripts/live-merci-delegation.mjs` → lead called `task`, `task:start:codexis` + `task:finish:codexis`, cited § 51, Codexis chat deleted |
| Live hosted MCP | `scripts/live-mcp.mjs` → 39 tools from `https://vm.codexis.ai/mcp`, including `chat_create`, `message_send`, `message_watch`; `identity_get` executed successfully |
| Offline verification | `npm test` → 48/48 pass; `npm run typecheck` → clean; `npm run build:types` → 25 declaration files |
| Merci subagent registration | `withTaskAgents({ agents: [createCodexisProfile(...)] })` against the published SDK |
| Merci helper reuse | 32/32 relevant root exports present; `./transport`/`./redact` not exported; deep import blocked (`ERR_PACKAGE_PATH_NOT_EXPORTED`) |
| Merci supports code-agent profiles | `lib/agentic/task.mjs` `withTaskAgents` / `runCodeAgent` / `profile.execute` |
| Merci agent files can become subagent profiles | `lib/agentic/agents/apply.mjs` `toTaskAgent` |
| Merci MCP client supports HTTP + headers | `lib/tools/mcp-client.mjs` `McpClient` options |
| v2 SSE closes on idle, no replay cursor | `agent-v2.yaml` `/chats/{chatId}/messages/{messageId}/events` |
| v2 send is not queued; 409 CHAT_BUSY | `agent-v2.yaml` `/chats/{chatId}/messages` + REST v2 page |
| v2 errors carry `requestId` | `PublicProblem` schema |

---

## 11. Risks and open questions

1. **SDK version mismatch.** The SDK package reports version `0.27.0` while its distribution is labelled `7.0.0`, and the changelog says `7.0.0` was never published. Confirm the intended base before pinning the peer dependency.
2. **No usage/cost telemetry.** Codexis does not return token usage; Merci's budget pool cannot account for credits. The host must bound turns and monitor the Codexis account separately.
3. **Non-idempotent sends.** The API has no idempotency key. The connector's at-most-once policy is correct but means a lost response requires reconciliation, not a retry.
4. **HITL in a subagent.** A `task` call is synchronous from the lead model's perspective; a Codexis question cannot be answered by the lead model without a host callback. The adapter returns a structured `needs_input` result by default so the lead can call `codexis_answer`, but the *human* answer still has to come from outside the turn. If true mid-task HITL is required, the design needs a durable orchestration surface (a Merci workflow or a hosted service), not a plain subagent.
5. **Chat identity is a host decision.** `session.sessionId` is a random UUID per process, and `session._threadId` exists only with `withSessionStore`. A `reuse: 'thread'` key must come from the host (`chatKey`), or the connector will silently create one chat per run. Document this and make `chatStore` durable for legal matters.
6. **Chat pollution.** A new Codexis chat per call is visible in the account's chat list. Default `reuse: 'spawn'` is correct for isolation but noisy at scale; production should reuse by matter id and delete abandoned chats.
7. **Read-only is not a sandbox.** `READ_ONLY` is a Codexis capability flag, not a guarantee about every remote tool. Audit the account's tools and agent definitions.
8. **Prompt injection through documents.** Codexis reads user documents and web pages. Treat its answer as untrusted data; do not let it silently become instructions in the Merci lead.
9. **API drift.** The v1 spec is `0.1.0-draft`; v2 is `2.0.0`. Contract tests and a pinned spec are required. The v2 YAML has duplicate anchors; the `yaml` package parses it, but a naive parser may not.
10. **Licensing of vendored specs.** Confirm that the OpenAPI files may be redistributed in the repository; otherwise fetch them in a dev script and check only a hash.
11. **Naming and trademarks.** The API calls itself CDX / CODEXIS; `@merci-kit/codexis-ai-connector-js` may imply vendor endorsement. Confirm the naming with the brand owner and keep one product spelling.
12. **Multi-tenant keys.** A hosted connector must not share one API key across tenants; the client should accept a key per instance and never cache credentials globally.
13. **Feature flags can lie.** `GET /me/features` returned `flags.projects: false` while `GET /projects` returned `200` with an empty list. Probe the endpoint or treat projects as optional; do not hard-block on the flag alone.
14. **Model catalog drift.** The live account's default was `GPT_6_2_SOL`, but the catalog changes. Never hardcode IDs; resolve `isDefault`/`selected` or let the host choose. `status: UNKNOWN` models exist.
15. **The key exposes the whole account.** Existing chats (including `FULL_ACCESS` chats with desktop folders) are visible through `chats.list`. Do not expose account-browsing methods to a model; keep them host-only.
16. **MCP/CLI are moving targets.** The new docs are client-specific and change; the MCP tool names and CLI flags are not a versioned library contract. The typed REST client is the stable surface; the MCP/CLI adapters must be tested against the live server and pinned by docs date.
17. **Secret handling.** The connector never logs the key, reads it from the host environment, and keeps `secret.env` gitignored. Rotate keys per environment; a key exposes the whole account.

---

## 12. Phased plan

### Phase 0 — decisions (this document)

- Confirm the layered shape and the one-package/subpath choice.
- Confirm the **fluent/event-driven client** surface in `CLIENT-API.md` (builder names, event names, `run`/`step` semantics).
- Confirm the **reuse strategy** in `REUSE.md`: copy now vs add `merci-sdk/transport` + `merci-sdk/redact` subpaths.
- Confirm v2 as canonical, with v1 VM lifecycle and (revision 4) v1 chats/files behind `client.v1`.
- Confirm `READ_ONLY` default and no auto-answer for HITL.
- Confirm the package name and Node baseline.

### Phase 1 — core client (no Merci)

Acceptance criteria:

- `me`, `models`, `jurisdictions`, `chats.create/send/get/list/stop`, `messages.get/status/wait`, `attachments.upload/download`, `interactions.list/answer` work against the mock server.
- `client.session().withX().run()` and `.step()` work end to end; `run()` returns the cited Markdown; `step()` yields `text`/`snapshot`/`citation`/`interaction`/`completed` events.
- The event registry (`CODEXIS_EVENTS`) and `on`/`onAny`/`emitSafe` are implemented; an injected `MerciEventEmitter` works.
- SSE parser passes the edge-case suite; `InactivityTimeoutPolicy` can be injected.
- Typed errors carry `status`, `code`, `requestId`; `CodexisSendUnconfirmedError` exposes `reconcile()`; `idle` + `message: null` raises `CodexisTurnFailedError`.
- `send` never retries; `409 CHAT_BUSY` waits, bounded, and retries once.
- No runtime dependency; ESM; Node 22.13+.
- Contract test maps every request helper to an `operationId`; composed helpers are tested separately.

### Phase 2 — Merci adapter

Acceptance criteria:

- `createCodexisProfile` registers with `withTaskAgents` and works through `createTaskTool`.
- `createCodexisTools` exposes `codexis_ask`, `codexis_answer`, `codexis_status` (and optional `codexis_upload`); `codexis_answer` and `codexis_upload` are approval-gated.
- A pending question returns a structured `needs_input` result by default; `onInteraction: 'throw'` fails the spawn with `CodexisInteractionRequired` (`toolCallId` + `revision`).
- The Merci `task` framing is stripped or delimited before it becomes the Codexis prompt.
- `reuse: 'thread'` requires a host `chatKey`; `reuse: 'spawn'` creates one chat per call; `chatStore` persists across runs.
- Abort stops the remote turn by default; `stopOnAbort: false` detaches; an internal reconnect never stops it.
- An example runs a real Merci lead + Codexis subagent.

### Phase 3 — packaging and docs

- `npm pack` contents, exports map, peer dependency on `merci-sdk`.
- README with the three shapes and when to use each.
- `CLIENT-API.md` and `REUSE.md` kept in sync with the implementation.
- SECURITY.md with the read-only default, key handling and data boundary.
- Optional `./mcp` adapter and example; optional CLI fallback example.
- The `merci-sdk/transport` + `merci-sdk/redact` extraction, if the team chose Option B.

### Phase 4 — hardening

- Metadata live smoke (`me`, models, features, VM).
- Opt-in chat live smoke.
- Contract test against a fresh spec fetch.
- Rate-limit and reconnect chaos tests.
- A cost guard: `maxTurns`, idle timeout, no fan-out.
- A decision on A2A only if a concrete consumer appears.

### Phase 5 — remaining gaps (revision 4, implemented)

- Vendored OpenAPI v1/v2 under `spec/`, with source URL, retrieval date and SHA-256.
- Spec-driven contract test: helper operationIds, full v1 coverage, explicit v2 unimplemented list, source-path scan, response-field checks.
- v1 chats/files/attachments/catalogs under `client.v1`, with mock-server tests and a live chat/workspace check.
- Live Merci lead model calling the real `task` tool with `createCodexisProfile` as the roster entry.
- Live hosted MCP adapter test against `https://vm.codexis.ai/mcp`.
- Captured live output and cleanup evidence in `docs/LIVE-VERIFICATION.md`.

Remaining optional work: a generated `docs/API.md`, an offline test for an
injected MCP SDK, and the Phase 4 chaos/cost hardening.

---

## 13. Bottom line

The connector should be an **independent client first** and a **subagent second**. The standalone client is the durable product: it owns the Codexis protocol and can be used from Merci, a CLI, a queue worker, an MCP/A2A wrapper or another agent framework. It should feel like the Merci client — `client.session().withX().run()`, `step()` as an async iterable, `on()` events — without importing `merci-sdk` into the core. The subagent is a small adapter that gives Merci's lead model a deterministic, metered, abortable delegate with no extra LLM hop. A provider backend would be a lossy imitation; a new MCP server would duplicate what Codexis already ships; a monorepo would add release overhead before the product exists.

If the goal is "let a Merci agent ask Codexis a legal question", the code-agent profile is the answer. If the goal is "let many agent runtimes use Codexis", the standalone client plus the existing Codexis MCP server is the answer. If the goal is a thin internal pilot with minimum maintenance, start with the MCP adapter and defer the typed client; the shape analysis still holds, only the build order changes. Both share the same core.

**Immediate next step:** decide whether the vendored specs may be
redistributed, and run the Phase 4 chaos/cost hardening before production. The
functional gaps identified in the design are implemented and verified.
