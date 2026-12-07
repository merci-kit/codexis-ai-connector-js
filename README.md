# codexis-ai-connector-js

[![npm version](https://img.shields.io/npm/v/@merci-kit/codexis-ai-connector-js.svg?color=brightgreen)](https://www.npmjs.com/package/@merci-kit/codexis-ai-connector-js)

Standalone Node.js client for the [CODEXIS AI Agent API](https://docs.codexis.ai/codexis-ai-2-0/integrace/api/),
pluggable into Merci SDK as a code-agent subagent.

> **Unofficial project.** This client is developed by Merci and is not affiliated
> with, endorsed by, or supported by ATLAS Software or CODEXIS AI. It is built
> against the public CODEXIS AI API specification. CODEXIS AI itself is a licensed
> commercial product of ATLAS Software; using it requires a separate licence and
> an API key created in the CODEXIS AI application.

**Status:** implemented and verified against the live API. The core client, fluent
v2 session, Merci adapter, API v1 chats/files, vendored OpenAPI specs and the
hosted MCP adapter are in `src/` and `spec/`; 48 offline tests pass. Live checks
covered v2 metadata and a `READ_ONLY` turn, v1 chat plus workspace read, a real
Merci lead delegating through the `task` tool, and the hosted MCP server. Every
live test chat was deleted. No production deployment yet.

## Install

```bash
npm install @merci-kit/codexis-ai-connector-js
```

## Why this shape

CODEXIS AI is a **peer agent**, not an LLM provider. It owns chats, tools,
citations and HITL. The connector is therefore:

- a **standalone client** (`@merci-kit/codexis-ai-connector-js`) with no `merci-sdk` dependency;
- a **Merci adapter** (`@merci-kit/codexis-ai-connector-js/merci`) that returns the plain profile
  `withTaskAgents` accepts;
- an **optional MCP shortcut** (`@merci-kit/codexis-ai-connector-js/mcp`) for the hosted
  `https://vm.codexis.ai/mcp` server.

It is **not** an `oai`/`aai`/`gai` provider, and it does **not** reimplement the
MCP server Codexis already ships.

## Development

```bash
npm install
npm test             # 48 offline tests, no key, no credits
npm run test:contract # spec-only contract test
npm run typecheck    # tsc --noEmit (JSDoc types, strict)
npm run build:types  # dist/types/*.d.mts
```

The library is ESM (`"type": "module"`), Node `>=22.13.0`, and written as
`.mjs` with `// @ts-check` and JSDoc types — the same convention as Merci SDK.

```bash
node scripts/smoke.mjs        # v2 metadata only
node scripts/smoke.mjs --chat # one trivial v2 turn, then delete
node scripts/live-v1.mjs      # one trivial v1 turn + workspace file round-trip, then delete
node scripts/live-mcp.mjs     # list the hosted MCP tools, no turn
node scripts/live-merci-delegation.mjs # real Merci lead -> task -> Codexis
node examples/01_me.mjs
```

Examples and scripts load the repository's `secret.env` automatically when the
key is not already in the environment. `node --env-file=./secret.env ...` still
works and takes precedence. `secret.env` is gitignored; use
`secret.env.example` as the template.

## Examples

The [`examples/`](https://github.com/merci-kit/codexis-ai-connector-js/tree/main/examples) directory contains eight end-to-end
programs in the style of the Merci SDK examples: styled logging, `[AUDIT-*]`
frames, checks, run logs and artifacts on disk. 01–03 are the foundation; 04–08
are the real-life workflows.

| # | Example | Shape |
|---|---------|-------|
| 01 | `01_me.mjs` | Foundation: verify the key and read the account, model, jurisdiction, tool and VM catalogs, no credits |
| 02 | `02_session.mjs` | Foundation: one READ_ONLY question, streamed citations, persisted cited answer |
| 03 | `03_merci_subagent.mjs` | Foundation: one Merci `task` delegation through `createCodexisProfile` |
| 04 | `04_standalone_matter_review.mjs` | Standalone: contract upload, cited intake review, negotiation plan in the same chat |
| 05 | `05_standalone_portfolio_triage.mjs` | Standalone: bounded fan-out over three contracts, JSON triage, CSV |
| 06 | `06_standalone_durable_matter.mjs` | Standalone: a two-step matter resumed across process restarts |
| 07 | `07_merci_delegation.mjs` | Merci: a lead delegates twice through the `task` tool to one Codexis chat |
| 08 | `08_merci_direct_tools.mjs` | Merci: the model calls `codexis_ask` / `codexis_status` directly |

```bash
node examples/01_me.mjs
node examples/02_session.mjs
node examples/03_merci_subagent.mjs
node examples/04_standalone_matter_review.mjs
node examples/05_standalone_portfolio_triage.mjs --items=1
node examples/07_merci_delegation.mjs
```

Every example except 01 spends real credits, and they keep their chats unless `--delete` is passed. See
the examples README for artifacts, flags and cleanup.

## Fluent client

```js
import { initializeCodexisClient, CODEXIS_EVENTS } from '@merci-kit/codexis-ai-connector-js';

const { client, account } = await initializeCodexisClient({
    apiKey: process.env.CODEXISAI_API_KEY,
});

const session = client.session()
    .withThreadId('matter-42')
    .withTitle('Matter 42')
    .withCapabilities('READ_ONLY')
    .withJurisdictions(['CZ'])
    .withModel('GPT_6_2_SOL')
    .withFields({ reasoningEffort: 'HIGH', dataResidency: 'EU' })
    .on(CODEXIS_EVENTS.MESSAGE.TEXT, (event) => process.stdout.write(String(event.content ?? '')));

const answer = await session.run({
    initialInput: 'Zkontroluj výpovědní lhůty v přiložené smlouvě.',
});
```

`step({ message })` returns an async iterable of typed events (`text`,
`reasoning`, `tool`, `citation`, `interaction`, `snapshot`, `completed`, …).
`run()` returns the final cited Markdown, like Merci's
`session.run({ initialInput })`.

## Merci subagent

```js
import { withTaskAgents } from 'merci-sdk';
import { createCodexisProfile } from '@merci-kit/codexis-ai-connector-js/merci';

withTaskAgents({
    client: merciClient,
    agents: [
        createCodexisProfile({
            client: codexisClient,
            reuse: 'thread',
            chatKey: ({ session }) => String(session?._threadId),
        }),
    ],
});
```

The profile is a plain object with `name`, `description`, `execute`, `requiresAnswerTool` and `handoff`; the test suite registers it with the real
`withTaskAgents` when `merci-sdk` is installed. The `handoff` declares a
**clean** goal and context so Merci's `task` tool does not prepend the lead's
`[Global Objective]` or conversation to the Codexis prompt. Keep a global
objective at matter-goal level: the specialist inherits it, so it must not
contain the lead's own tool instructions.

See [`docs/INTEROP-HARDENING.md`](https://github.com/merci-kit/codexis-ai-connector-js/blob/main/docs/INTEROP-HARDENING.md) for the full
boundary rules, the example audit checklist, and the suggested Merci SDK
changes.

## Direct tools (optional)

```js
import { createCodexisTools } from '@merci-kit/codexis-ai-connector-js/merci';

const tools = createCodexisTools({ client: codexisClient });
session.withAdditionalTools({ tools });
```

Exposes `codexis_ask`, `codexis_answer`, `codexis_status` and (opt-in)
`codexis_upload`. `codexis_answer` and `codexis_upload` are approval-gated.
The model cannot choose `chatId`, `model`, jurisdictions or web search unless the host
passes `allowChatOverride: true` / `allowModelOverrides: true`.
Every remote payload, including the `codexis_status` JSON, is wrapped in
`<untrusted_codexis_result>`. The `chatId` / `messageId` footer is host
metadata outside that wrapper; parse it with `parseCodexisFooter`, which anchors
at the end so a forged footer inside an answer is ignored.

## API v1 chats and workspace files

API v2 remains the canonical surface. Accounts that still expose v1 can use the
`client.v1` namespace without switching clients or models:

```js
const receipt = await client.v1.chats.send({
    input: 'Shrň tento dokument.',
    jurisdictions: ['CZ'],
});

for await (const frame of client.v1.chats.streamMessage(receipt.chatId, receipt.id)) {
    if (frame.data.status === 'completed') console.log(frame.data.text);
}

const root = await client.v1.files.listHome({ chatId: receipt.chatId });
const listing = await client.v1.files.list({ chatId: receipt.chatId, path: '/home/codexis/docs' });
await client.v1.files.upload({
    chatId: receipt.chatId,
    file: './smlouva.pdf',
    destination: '/home/codexis/docs',
});
const bytes = await client.v1.files.download({ chatId: receipt.chatId, path: '/home/codexis/docs/smlouva.pdf' });
```

The v1 surface covers all 22 operations in the vendored v1 spec: VM lifecycle,
catalogs, chats (list/send/get/delete/stop/streamChat/streamMessage/getMessage),
workspace files (list/mkdir/upload/download/delete) and multi-file attachments.
The fluent `session()` stays v2.

## Hosted MCP adapter

```js
import { createCodexisMcpTools } from '@merci-kit/codexis-ai-connector-js/mcp';

const tools = await createCodexisMcpTools({ apiKey: process.env.CODEXISAI_API_KEY });
// tools: 39 hosted Codexis MCP tools, e.g. chat_create, message_send, message_watch
await tools.stop();
```

The adapter uses Merci's existing `McpClient`; it does not reimplement the
protocol or host a second server. `live-mcp.mjs` verified 39 tools and executed the read-only `identity_get`
tool against `https://vm.codexis.ai/mcp`.

## Documents

- [`docs/ARCHITECTURE.md`](https://github.com/merci-kit/codexis-ai-connector-js/blob/main/docs/ARCHITECTURE.md) — shape analysis, options, phases, risks.
- [`docs/CLIENT-API.md`](https://github.com/merci-kit/codexis-ai-connector-js/blob/main/docs/CLIENT-API.md) — fluent/event-driven surface.
- [`docs/REUSE.md`](https://github.com/merci-kit/codexis-ai-connector-js/blob/main/docs/REUSE.md) — exactly which Merci helpers are reusable.
- [`docs/SECURITY.md`](https://github.com/merci-kit/codexis-ai-connector-js/blob/main/docs/SECURITY.md) — credentials, capabilities, data boundary.
- [`docs/LIVE-VERIFICATION.md`](https://github.com/merci-kit/codexis-ai-connector-js/blob/main/docs/LIVE-VERIFICATION.md) — captured live output, commands and cleanup.
- [`docs/INTEROP-HARDENING.md`](https://github.com/merci-kit/codexis-ai-connector-js/blob/main/docs/INTEROP-HARDENING.md) — instruction boundaries, audit honesty, untrusted output, concurrency, and Merci SDK asks.

## Repository map

```text
src/index.mjs                 public surface
src/client.mjs                CodexisClient + initializeCodexisClient
src/session.mjs               fluent CodexisSession (run/step/watch/answer/stop)
src/stream.mjs                snapshot -> text delta tracker
src/watch.mjs                 SSE snapshots, final message, turn result
src/errors.mjs                typed errors
src/events.mjs                CODEXIS_EVENTS + CodexisEmitter
src/transport/                URL, headers, body caps, SSE, request pipeline, redaction
src/resources/                catalog, chats/messages/interactions, attachments, admin, vm, v1
src/merci/                    profile + tools + formatting
src/mcp/                      optional hosted MCP wiring
spec/                         vendored OpenAPI v1 + v2, source and checksums
test/                         unit + mock server + integration + contract
scripts/smoke.mjs             live metadata / opt-in chat smoke
scripts/live-v1.mjs           live v1 chat + workspace read
scripts/live-mcp.mjs          live hosted MCP tool listing
scripts/live-merci-delegation.mjs  live Merci lead -> task -> Codexis
examples/                     01_me, 02_session, 03_merci_subagent,
                              04_standalone_matter_review, 05_standalone_portfolio_triage,
                              06_standalone_durable_matter, 07_merci_delegation,
                              08_merci_direct_tools, _shared/, fixtures/
```

## Live verification (2026-12-05)

- `GET /api/v2/me` → 200
- 19 models; default/selected `GPT_6_2_SOL`; `dataResidency` default `EU`
- Jurisdictions `AT, CZ, EU, FR, NL, SK`
- `GET /me/features` → `flags.projects: false` while `GET /projects` → 200 empty
- `GET /api/v1/vm` → `RUNNING`
- Real v2 client turn: `READ_ONLY` chat → one text part (`OK`) → `DELETE /chats/{id}` → 204
- Real v1 turn: 19 models, 6 jurisdictions, chat created → `message,completed` → `textLength=2` → workspace upload/list/download/delete round-trip (`14` bytes) → chat deleted
- Real Merci delegation: provider `openrouter`, model `meta/muse-spark-1.3-contributor`, lead called `task`, events `task:start:codexis | task:finish:codexis`, answer cited § 51, Codexis chat deleted
- Hosted MCP: 39 tools listed, including `chat_create`, `message_send`, `message_watch`; read-only `identity_get` executed successfully
- Smoke chats left in the account: 0

## Security

The client sends the key only in `X-Api-Key` and redacts it from errors and
optional logs. Every created chat defaults to `READ_ONLY`, and account browsing
(`chats.list`, `projects.*`, `agents.*`) is host-only — never exposed as a model
tool. `secret.env` is gitignored; `secret.env.example` holds a placeholder. Keep
keys per environment, rotate them on a schedule, and never commit them.

## Sources

- Vendored specs and checksums: [`spec/README.md`](https://github.com/merci-kit/codexis-ai-connector-js/blob/main/spec/README.md)
- OpenAPI v1: <https://docs.codexis.ai/content-assets/api/openapi.yaml>
- OpenAPI v2: <https://docs.codexis.ai/content-assets/api/agent-v2.yaml>
- Codexis MCP: <https://docs.codexis.ai/codexis-ai-2-0/integrace/mcp/>
