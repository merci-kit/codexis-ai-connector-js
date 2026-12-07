# Client API — fluent, event-driven, Merci-shaped

**Status:** implemented for the core surface (`src/session.mjs`, `src/events.mjs`,
`src/stream.mjs`) plus API v1 resources (`src/resources/v1.mjs`). The Merci
adapter is in `src/merci/`, the hosted MCP adapter in `src/mcp/`, and the
vendored specs in `spec/`. See `npm test`.
**Goal:** the standalone `@merci-kit/codexis-ai-connector-js` client should feel like the Merci SDK client: fluent builders, terminal `run()`/`step()`, an async-iterable event stream, and a client/session event emitter. It must remain usable without `merci-sdk`.

---

## 1. Shape at a glance

```text
CodexisClient
  ├─ resources: me, models, chats, messages, interactions, attachments, projects, agents, catalogs, vm
  ├─ v1 resources: models, jurisdictions, skills, agents, chats, files, attachments
  ├─ events:    api_request, api_response, api_retry, codexis:*
  └─ session(): CodexisSessionBuilder
                    ├─ withTitle / withCapabilities / withJurisdictions / withModel / withFields
                    ├─ withAttachments / withAgentIds / withSkillIds / withProject
                    ├─ withThreadId / withChatStore / withChatId
                    ├─ withStreamTimeout / withSignal / withTimeout / withMaxReconnects
                    ├─ on / once / off / onAny
                    └─ terminal: step() | run() | runDetailed() | watch() | answer() | stop() | status()
```

This mirrors Merci's `client.session(model).withX(...).run({ initialInput })` and
`session.step({ messages })` while keeping Codexis's chat/turn semantics.

---

## 2. Initialization

```js
import { initializeCodexisClient, CODEXIS_EVENTS } from '@merci-kit/codexis-ai-connector-js';

const { client, account } = await initializeCodexisClient({
    apiKey: process.env.CODEXISAI_API_KEY,   // or options.apiKey
    baseUrl: 'https://vm.codexis.ai',        // origin only; default
    // fetch, timeoutMs, userAgent, emitter, streamTimeout, onEvent
});

account.id;      // account UUID
account.email;   // from GET /api/v2/me
```

`initializeCodexisClient` is the analogue of Merci's `initializeClient`: it
resolves credentials, constructs the client, performs `GET /me`, and returns
`{ client, account }`. For a pure construction without a network call:

```js
import { CodexisClient } from '@merci-kit/codexis-ai-connector-js';
const client = new CodexisClient({ apiKey });
```

Credential resolution order:

1. `options.apiKey`
2. `process.env.CODEXISAI_API_KEY`
3. `process.env.CODEXIS_API_KEY` (documented vendor name)
4. `secret.env` is **not** read by the library; examples and developer scripts
   load it through `scripts/load-env.mjs` (existing environment variables win,
   and `node --env-file` still works).

Never log the key. The client redacts `X-Api-Key` and `Authorization` in errors
and optional logs.

---

## 3. Fluent session

```js
import { CODEXIS_EVENTS } from '@merci-kit/codexis-ai-connector-js';

const session = client.session()
    .withThreadId('matter-42')                  // stable chat key
    .withTitle('Matter 42 — contract review')
    .withCapabilities('READ_ONLY')              // default; writes require an explicit call
    .withJurisdictions(['CZ'])
    .withModel('GPT_6_2_SOL')                   // omit for the account default
    .withFields({ reasoningEffort: 'HIGH', dataResidency: 'EU' })
    .withWebSearch(false)
    .withAgentIds(['codexis:explorer'])
    .withAttachments(['./smlouva.pdf'])         // uploaded on first send
    .withStreamTimeout({ timeoutMs: 120_000 })
    .on(CODEXIS_EVENTS.MESSAGE.TEXT, (e) => process.stdout.write(e.content))
    .on(CODEXIS_EVENTS.MESSAGE.INTERACTION, (e) => console.log(e.question.question));

const answer = await session.run({
    initialInput: 'Zkontroluj výpovědní lhůty v přiložené smlouvě.',
});
// answer === final cited Markdown (string), like Merci's session.run()
```

### 3.1 Builder methods

| Method | Purpose |
|---|---|
| `withChatId(id)` | Use an existing Codexis chat; disables creation. |
| `withChat({ title, capabilities, jurisdictions, model, fields, webSearchEnabled, agentId, projectId })` | Set several chat options at once. |
| `withTitle(title)` | Chat title; used only when creating. |
| `withCapabilities(cap)` | `READ_ONLY` (default), `ISOLATED_WRITE`, `FULL_ACCESS`. |
| `withJurisdictions(ids)` | `CZ`, `SK`, `EU`, `AT`, `NL`, `FR`. |
| `withModel(id)` | Model ID from `client.models.list()`. |
| `withFields(fields)` | Model `fields` object (`reasoningEffort`, `dataResidency`, …). |
| `withWebSearch(enabled)` | Requires a model with `WEB_SEARCH`. |
| `withAgentIds(ids)` | Stored agent definitions applied to the message. |
| `withSkillIds(ids)` | Skill IDs applied to the message. |
| `withAttachments(files)` | Paths, `Buffer`s, `Blob`s or pre-uploaded `{ id }`. |
| `withAttachmentIds(ids)` | Pre-uploaded attachment IDs. |
| `withProject(projectId)` | Project to create the chat in (if enabled). |
| `withThreadId(id)` | Stable key for chat reuse + `chatStore`. |
| `withChatStore(store)` | `{ get(key), set(key, chatId), delete(key) }`; default in-memory. |
| `withStreamTimeout(policyOrOptions)` | `InactivityTimeoutPolicy`, or `{ timeoutMs, firstChunkMs }`. |
| `withTimeout(ms)` | Total turn budget (client-side). |
| `withSignal(signal)` | External abort; links to the SSE reader and optional stop. |
| `withMaxTurns(n)` | Pass through to the send (`maxTurns`) when supported. |
| `withCompactionThresholdPercent(percent)` | Pass through to the send. |
| `withIntent('CHAT'|'CREATE_AGENT'|'CREATE_AUTOMATION')` | Pass through to the send. |
| `withStopOnAbort(boolean)` | Stop the remote turn on caller abort; default `true`. |
| `withMaxReconnects(n)` | SSE reconnect attempts; default 3. |
| `withBusyWait(ms)` | How long a `409 CHAT_BUSY` waits before the single retry; default 30 s. |
| `withOnInteraction(fn)` | Answer a pending question programmatically; return `false` to leave it pending. |
| `withPromptTransform(fn)` | Strip or delimit the Merci task framing before it becomes the Codexis prompt. |
| `on(event, fn)`, `once`, `off`, `onAny` | Session-scoped listeners; chainable. |

All builder methods return `this`.

### 3.2 Terminal methods

| Method | Returns | Mirrors Merci |
|---|---|---|
| `step({ message })` | `AsyncIterable<CodexisStreamEvent>` | `session.step({ messages })` |
| `run({ initialInput })` | `Promise<string>` — final cited Markdown | `session.run({ initialInput })` |
| `runDetailed({ initialInput })` | `Promise<CodexisTurnResult>` | — |
| `watch({ chatId, messageId })` | `AsyncIterable<CodexisStreamEvent>` | — |
| `answer({ toolCallId, revision, selectedPositions, freeText, attachmentIds })` | `Promise<CodexisTurnResult>` | HITL |
| `stop()` | `Promise<void>` | — |
| `status()` | `Promise<CodexisMessageSnapshot>` | — |
| `chat()` | `Promise<PublicChat>` | — |

`run()` consumes `step()` and returns the text. If the turn ends in
`needs_input`, `run()` throws `CodexisInteractionRequired`; `runDetailed()`
returns the structured result instead. The Merci adapter catches the error and
returns a `needs_input` payload (see the architecture doc).

`CodexisTurnResult`:

```js
{
  chatId, messageId, status,          // 'completed' | 'stopped' | 'failed'
  text,                               // text parts' text, joined
  citedMarkdown,                      // text parts' citedMarkdown, joined
  parts,                              // PublicMessagePart[]
  citations,                          // flattened { citationId, source }[]
  message,                            // PublicMessage | null
  elapsedMs,
}
```

---

## 4. Streaming

```js
const stream = session.step({ message: 'Shrň smlouvu a upozorni na rizika.' });

for await (const event of stream) {
    switch (event.type) {
        case 'text':
            process.stdout.write(event.content);   // delta
            break;
        case 'reasoning':
            process.stderr.write(event.content);   // delta
            break;
        case 'citation':
            console.log('source:', event.source);
            break;
        case 'tool':
            console.log('tool:', event.toolName, event.state);
            break;
        case 'interaction':
            console.log('question:', event.question.question);
            break;
        case 'completed':
            console.log('done:', event.result.citedMarkdown);
            break;
        case 'error':
            console.error(event.error);
            break;
    }
}
```

Codexis v2 sends **snapshots**, not token deltas. The session keeps a
`PartTracker` and yields:

| Event type | Payload | Notes |
|---|---|---|
| `session_start` | `{ sessionId, chatId, ts }` | Before the chat is resolved, `chatId` may be null. |
| `chat_created` | `{ chatId, chat }` | Emitted when a new chat is created. |
| `chat_reused` | `{ chatId, chat }` | Emitted when `withThreadId`/`withChatId` reuses one. |
| `attachment_uploaded` | `{ attachment }` | One per file. |
| `message_sent` | `{ chatId, messageId, userMessageId }` | After `POST /messages`. |
| `snapshot` | `{ snapshot }` | Full `PublicMessageSnapshot`; always emitted. |
| `text` | `{ partId, content, text, citedMarkdown }` | `content` is the delta; `text` is the full part. If `text` is null, diff `citedMarkdown` instead. |
| `text_replace` | `{ partId, text }` | The snapshot rewrote a part (not a prefix). |
| `reasoning` | `{ partId, content, text }` | Same delta logic. |
| `part` | `{ part }` | Fallback for any part type without a dedicated event (`commentary`, `compaction`, `web_search`, Office references, future types). Never drop a part silently. |
| `tool` | `{ partId, toolName, toolCallId, state, input, output }` | From `tool` parts. |
| `citation` | `{ partId, citationId, source }` | Emitted once per new citation. |
| `file` | `{ partId, file }` | Workspace file part. |
| `skill` | `{ partId, skill }` | Skill part. |
| `agent` | `{ partId, agent }` | Subagent part. |
| `interaction` | `{ interaction }` | `PENDING ask_question`; includes `toolCallId` + `revision`. |
| `wait_timeout` | `{ deadlineMs, attempt }` | SSE/`message_watch` deadline; the remote turn continues. |
| `reconnected` | `{ attempt }` | SSE reconnect; no replay cursor. |
| `completed` | `{ message, result }` | `execution.state === 'idle'`. |
| `stopped` | `{ message }` | `status === 'stopped'`. |
| `error` | `{ error }` | Typed `CodexisError`. |

`text`/`reasoning` deltas are computed from the full snapshot. If a later
snapshot replaces a part with a non-prefix string, the session emits
`text_replace` so a UI can reset the line instead of appending garbage.

---

## 5. Events

### 5.1 Event registry

```js
export const CODEXIS_EVENTS = Object.freeze({
    CLIENT: Object.freeze({
        API_REQUEST: 'api_request',
        API_RESPONSE: 'api_response',
        API_RETRY: 'api_retry',
        API_ERROR: 'api_error',
        ERROR: 'error',
        WARNING: 'warning',
    }),
    CHAT: Object.freeze({
        CREATED: 'codexis:chat:created',
        REUSED: 'codexis:chat:reused',
        UPDATED: 'codexis:chat:updated',
        DELETED: 'codexis:chat:deleted',
    }),
    MESSAGE: Object.freeze({
        SENT: 'codexis:message:sent',
        SNAPSHOT: 'codexis:message:snapshot',
        TEXT: 'codexis:message:text',
        TEXT_REPLACE: 'codexis:message:text_replace',
        REASONING: 'codexis:message:reasoning',
        TOOL: 'codexis:message:tool',
        CITATION: 'codexis:message:citation',
        FILE: 'codexis:message:file',
        SKILL: 'codexis:message:skill',
        AGENT: 'codexis:message:agent',
        INTERACTION: 'codexis:message:interaction',
        WAIT_TIMEOUT: 'codexis:message:wait_timeout',
        RECONNECTED: 'codexis:message:reconnected',
        COMPLETED: 'codexis:message:completed',
        STOPPED: 'codexis:message:stopped',
        FAILED: 'codexis:message:failed',
    }),
    SESSION: Object.freeze({
        START: 'codexis:session:start',
        END: 'codexis:session:end',
    }),
});
```

The `api_*` names deliberately match Merci's `EVENTS.CLIENT.*` strings, so a
host that already logs those events can consume them unchanged. The domain
events use a `codexis:` prefix to avoid collisions.

### 5.2 Envelope

Every event is a plain, JSON-serializable object:

```js
{
  event: 'codexis:message:text',
  ts: 1765000000000,
  runId: 'run_...',          // one per run()/step()
  sessionId: 'ses_...',
  chatId: '...',
  messageId: '...',
  ...payload
}
```

`stampCodexisEvent({ name, payload, runContext })` mirrors Merci's `stampEvent`.
The `error` event keeps the raw `Error` payload (Node convention), like Merci.

### 5.3 Emitter

The core extends `node:events` `EventEmitter` and adds:

- `onAny(fn)` — every event, returns an unsubscribe function.
- `emitSafe(name, payload)` — listener throws never break the run; they surface
  as `event:listener_error` (matching Merci's `MerciEventEmitter`).
- `on`/`once`/`off` return `this` for chaining.

The emitter is injectable:

```js
new CodexisClient({ apiKey, emitter: new MerciEventEmitter() });
```

The core only calls `on`, `once`, `off`, `emit`, `onAny`. `MerciEventEmitter`
adds globs (`client.on('codexis:message:*', ...)`), priority and isolation.
This is how the connector gets Merci's exact event feel without importing
`merci-sdk` in the core.

### 5.4 Event flow

```text
client.emit('api_request')
client.emit('api_response')
client.emit('codexis:chat:created' | 'codexis:chat:reused')
client.emit('codexis:message:sent')
  └─ session.emit('codexis:message:snapshot')
     session.emit('codexis:message:text')
     session.emit('codexis:message:citation')
     session.emit('codexis:message:tool')
     session.emit('codexis:message:interaction')
client.emit('codexis:message:completed')
client.emit('codexis:session:end')
```

Session events are also forwarded to the client, so one `client.on('codexis:*')`
listener sees the whole tree.

---

## 6. Chat reuse and durability

```js
const session = client.session()
    .withThreadId('matter-42')
    .withChatStore({
        async get(key) { return store.get(key); },
        async set(key, chatId) { await store.set(key, chatId); },
        async delete(key) { await store.delete(key); },
    });
```

Resolution rules:

1. `withChatId(id)` wins; no creation.
2. `withThreadId(key)` + `chatStore.get(key)` → reuse if found.
3. Otherwise create a chat, then `chatStore.set(key, chat.id)`.
4. No key → create a chat per session.

**Reuse semantics.** A Codexis chat keeps its model, fields, jurisdictions, web
search and capabilities from creation. On reuse, `withModel` / `withFields` /
`withJurisdictions` / `withWebSearch` are **not** applied; only message-level
options (`withAgentIds`, `withSkillIds`, `withAttachments`) vary per turn. If the
host needs different settings, create a new chat (new thread key) or call
`client.chats.update(id, { capabilities })` explicitly. Do not silently pretend
the builder changed an existing chat.

The default store is in-memory. For a durable matter, use a file/DB store.
`chatStore` is the only place a Codexis chat ID is persisted; the model never
sees it.

`withThreadId` does not read Merci's `session._threadId` implicitly. The Merci
adapter supplies a `chatKey` callback instead; this keeps the core independent.

---

## 7. Model and fields

```js
const config = await client.models.get('GPT_6_2_SOL');
// { model, fields, estimatedCostMultiplier, estimatedCostDeltaPercent }

const session = client.session()
    .withModel(config.model.id)
    .withFields({
        reasoningEffort: 'HIGH',
        reasoningMode: 'STANDARD',
        dataResidency: 'EU',
    });
```

GET retries are configured on the client (`new CodexisClient({ maxAttempts })`); the session never retries a send. Fan-out is host-owned: wrap `session.run()` in a Merci `createLimiter` if needed.

`withFields` is validated by the server at send/create time. The client also
offers `client.models.configure(id, { fields })` to validate and estimate cost
before creating a chat.

Do not hardcode model IDs. The account's catalog changes; the default is
`isDefault: true` and `selected: true`. Live check on 2026-12-05 returned
`GPT_6_2_SOL` as the default/selected model and `dataResidency: EU` as its
default.

---

## 8. Attachments

```js
const session = client.session()
    .withAttachments(['./smlouva.pdf', './priloha.docx']);
```

- A path is read with `fs.openAsBlob` where available; otherwise a bounded
  `Buffer`.
- One `POST /attachments` per file (v2), field `file`.
- The upload happens on the first `step()`/`run()`, so a builder that is never
  run does not upload anything.
- **Upload before creating the chat.** v2 attachments are account-level; doing
  the upload first means a failed upload leaves no empty chat behind. With
  `withChatId`, upload then send is still correct.
- Pre-uploaded IDs: `.withAttachmentIds([id])`.
- A failed upload aborts the turn before `POST /messages`, so no credits are
  spent on a turn without its evidence.
- `client.attachments.download(id)` returns a `Buffer` or stream; never write a
  server path supplied by the model.

---

## 8.1 API v1 resources

API v1 is exposed as `client.v1`; the fluent session remains v2. The v1 surface
is one request helper per v1 operationId:

```js
const models = await client.v1.models.list();
const receipt = await client.v1.chats.send({ input: 'Shrň smlouvu.', jurisdictions: ['CZ'] });

for await (const frame of client.v1.chats.streamMessage(receipt.chatId, receipt.id)) {
    console.log(frame.event, frame.data.status); // message / completed
}

const root = await client.v1.files.listHome({ chatId: receipt.chatId });
const bytes = await client.v1.files.download({ chatId: receipt.chatId, path: '/home/codexis/docs/a.txt' });
```

| Namespace | Methods |
|---|---|
| `v1.models` / `v1.jurisdictions` / `v1.skills` / `v1.agents` | `list()` |
| `v1.chats` | `list`, `send`, `get`, `delete`, `stop`, `getMessage`, `streamChat`, `streamMessage` |
| `v1.files` | `listHome`, `list`, `createDirectory`, `upload`, `download`, `delete` |
| `v1.attachments` | `upload` (multiple files in one multipart request) |

Every v1 method accepts `{ signal }` for cancellation. v1 paths are workspace paths, not local paths. `encodeWorkspacePath` removes a
leading slash and percent-encodes each segment while keeping the separators.
The client never lets a model choose an arbitrary server path.

`test/contract/spec.test.mjs` asserts that all 22 v1 operations are implemented
and that each maps to the pinned v1 operationId.

## 9. Errors and HITL

```js
try {
    const answer = await session.run({ initialInput: '...' });
} catch (error) {
    if (error instanceof CodexisInteractionRequired) {
        // error.chatId, error.messageId, error.toolCallId, error.revision
        const result = await session.answer({
            toolCallId: error.toolCallId,
            revision: error.revision,
            selectedPositions: [0],
            freeText: 'Použij české právo.',
        });
    } else if (error instanceof CodexisSendUnconfirmedError) {
        const recovered = await error.reconcile();
        // recovered: { chatId, messageId } or null
    } else {
        throw error;
    }
}
```

- `CodexisApiError` carries `status`, `code`, `requestId`, `detail`.
- `CodexisSendUnconfirmedError` means the POST may have landed; reconcile, do
  not retry.
- `CodexisInteractionRequired` means the turn is waiting for a human. The chat
  stays busy until `answer()`.
- `CodexisTurnFailedError` means `idle` arrived with no stored message.
- `CodexisWaitTimeoutError` means the SSE/`message_watch` deadline expired; the
  remote turn continues. `run()` reconnects by default up to `maxReconnects`.

---

## 10. Mapping to Merci

| Merci | Codexis client | Notes |
|---|---|---|
| `client.session(model)` | `client.session().withModel(id)` | Builder, not a live session. |
| `.withSystemMessage(text)` | — | Codexis has its own agent/instructions; use `withAgentIds`. |
| `.withTools(tools)` | — | Codexis tools are server-side; not injectable. |
| `.withApproval({ fn })` | `.on('interaction')` + `.answer()` | HITL is a Codexis question, not a tool approval. |
| `.withSessionStore({ store, threadId })` | `.withThreadId(id).withChatStore(store)` | Persists the chat mapping, not the transcript. |
| `.withBudget({ budget })` | — | Codexis has credits, not token usage. Use `withTimeout`/`withMaxTurns`. |
| `.withStreamTimeout({ policy })` | `.withStreamTimeout(policy)` | `InactivityTimeoutPolicy` is injectable. |
| `.step({ messages })` | `.step({ message })` | Async iterable of typed events. |
| `.run({ initialInput })` | `.run({ initialInput })` | Returns a string. |
| `EVENTS.CLIENT.API_REQUEST` | `CODEXIS_EVENTS.CLIENT.API_REQUEST` | Same string value. |
| `client.on('*')` | `client.onAny(fn)` / `MerciEventEmitter` globs | Emitter is injectable. |

---

## 11. Internal state machine

```text
idle
  → uploading           (attachments, if any; account-level, before chat creation)
  → resolving_chat      (withChatId / withThreadId / create)
  → sending             (POST /messages)
  → watching            (SSE)
      → waiting_for_input (PENDING ask_question)
          → watching    (after answer)
      → reconnecting    (SSE drop / WAIT_TIMEOUT)
  → completed | stopped | failed
```

Rules:

- A `CodexisSession` handles **one turn at a time**. `step()` while a turn is
  running throws `ConfigurationError` (`SESSION_BUSY`).
- Reset `PartTracker` and per-turn state at the start of every `step()`/`run()`;
  a second `run()` on the same chat must not replay the previous turn's deltas.
- `stop()` may be called during `watching`; it aborts the reader and calls
  `POST /chats/{id}/stop`.
- `answer()` is allowed only in `waiting_for_input`; it posts the answer and
  resumes `watching`.
- A session is reusable: `run()` twice sends two turns to the same chat (or
  creates a new chat if the previous one is gone).
- `withChatId` + `watch()` can attach to a turn started by another process.

---

## 12. Implementation notes

- `CodexisSession` is a **façade**, not a Merci `BaseChatSession`. It must not
  pretend to be a provider; it drives an agent turn.
- `step()` is an async generator that owns the SSE reader; `run()` consumes it
  and returns the final text. `runDetailed()` returns the whole result.
- The `PartTracker` diffs snapshots into deltas. It is pure and unit-testable.
- `request()` is the only place that knows `X-Api-Key`, base URL, `problem+json`
  and multipart. Resources call it.
- `send()` is at-most-once; no retry wrapper touches it.
- `GET` retries use the client's `maxAttempts` (default 3): `429`, `502`,
  `503`, `504`, jitter, `Retry-After`. Sends are never retried.
- `signal` is linked to the SSE reader and to `stopOnAbort`.
- When `InactivityTimeoutPolicy` is injected, wrap the **raw SSE byte/string
  stream** with `policy.wrapStream({ stream, signal })` before parsing. Do not
  wrap the parsed snapshot objects: the policy's timer is about bytes arriving,
  not about a JSON object being produced.
- No prompt/document text in default logs; `requestId`, `chatId`, `messageId`,
  status, duration and bytes only.
- The client is ESM-only, Node `>=22.13`, zero runtime dependencies.

---

## 13. A complete example

```js
import { initializeCodexisClient, CODEXIS_EVENTS } from '@merci-kit/codexis-ai-connector-js';

const { client, account } = await initializeCodexisClient({
    apiKey: process.env.CODEXISAI_API_KEY,
});

console.log(`Connected as ${account.email}`);

const session = client.session()
    .withThreadId('matter-42')
    .withTitle('Matter 42 — contract review')
    .withCapabilities('READ_ONLY')
    .withJurisdictions(['CZ'])
    .withModel('GPT_6_2_SOL')
    .withFields({ reasoningEffort: 'HIGH', dataResidency: 'EU' })
    .withAttachments(['./smlouva.pdf'])
    .on(CODEXIS_EVENTS.MESSAGE.SNAPSHOT, ({ snapshot }) => {
        process.stderr.write(`\r${snapshot.execution.state}`);
    })
    .on(CODEXIS_EVENTS.MESSAGE.INTERACTION, ({ interaction }) => {
        console.log('\nCODEXIS asks:', interaction.question);
    });

const answer = await session.run({
    initialInput: 'Zkontroluj výpovědní lhůty a upozorni na rizika.',
});

console.log(answer);
```

The same session can be registered as a Merci subagent:

```js
import { createCodexisProfile } from '@merci-kit/codexis-ai-connector-js/merci';
import { withTaskAgents } from 'merci-sdk';

withTaskAgents({
    client: merciClient,
    agents: [createCodexisProfile({ client, reuse: 'thread', chatKey: ({ session }) => session._threadId })],
});
```
