# Live verification evidence

**Date:** 2026-12-05
**Environment:** local developer machine, real CODEXIS AI account and real Merci provider credentials.
**Status:** local evidence, not CI. These checks need network access, keys and credits, so
`npm test` never runs them. They are reproducible with the commands below.

No API key is printed or stored in this file. Every Codexis chat created by a check was
deleted afterwards.

## v2 metadata and turn

```bash
node scripts/smoke.mjs
node scripts/smoke.mjs --chat
```

```text
identity: ok (email present)
models: 19, default=GPT_6_2_SOL
jurisdictions: AT, CZ, EU, FR, NL, SK
features: projects=false
vm: RUNNING
chat: completed (textLength=2)
cleanup: DELETE 204
```

## v1 chat and workspace files

```bash
node scripts/live-v1.mjs
```

```text
v1 catalogs: models=19 jurisdictions=6
v1 chat: created <uuid> message <uuid> status=in_progress
v1 stream: events=message,completed textLength=2
v1 readback: status=completed messages=2
v1 files: root=/home/codexis entries=0 upload=/home/codexis/merci-v1-smoke.txt
v1 files: listed=true bytes=14
v1: live chat and workspace files OK
cleanup: deleted v1 chat <uuid>
```

## Merci lead -> real task tool -> Codexis

```bash
node scripts/live-merci-delegation.mjs
```

```text
merci: provider=openrouter model=meta/muse-spark-1.3-contributor
merci: task tool calls=true (task)
merci: task events=task:start:codexis | task:finish:codexis
codexis: chat=<uuid> capabilities=READ_ONLY
answer: Výpovědní doba je podle § 51 zákoníku práce ... [1](https://next.codexis.cz/doc/CR13986_2026_11_01#paragraf51)
merci: live delegation through the task tool OK
cleanup: deleted Codexis chat <uuid>
```

The Merci lead model is the SDK's configured default for the local credentials; the
connector does not add or switch a model route.

## Hosted MCP adapter

```bash
node scripts/live-mcp.mjs
```

```text
mcp: 39 tools
mcp tools: agent_create, ..., chat_create, message_send, message_watch, ...
mcp: identity_get executed successfully
mcp: hosted Codexis MCP adapter OK
```

## Post-check account state

```text
v2 smoke chats: 0
v1 live-check chats: 0
```

## Offline counterpart

`npm test` covers the same code paths without keys or credits: mock-server v1 chat/file
operations, the real Merci `createTaskTool` executing the profile, MCP wiring with an
injected SDK, and the spec contract. Only the live network/account claims above need the
commands in this file.
