# Examples — standalone Codexis and the Merci connector

Eight end-to-end programs in the style of the Merci SDK examples: a live run, a
styled log, `[AUDIT-*]` frames, checks, artifacts on disk, and a stable run log
under `examples/.logs/<example>/`.

The first three are the foundation; 04–08 are the real-life workflows. Every one
is deliberately **not** a minimal snippet. Each answers a question a team
actually asks before shipping:

| # | Example | Shape | Turns | What it proves |
|---|---------|-------|-------|----------------|
| 01 | [`01_me.mjs`](./01_me.mjs) | Foundation | 0 | Verify the key and read the account, model, jurisdiction, tool, feature and VM catalogs without spending a credit. |
| 02 | [`02_session.mjs`](./02_session.mjs) | Foundation | 1 | One READ_ONLY question, streamed text/tools/citations, a host HITL policy, and the cited answer on disk. |
| 03 | [`03_merci_subagent.mjs`](./03_merci_subagent.mjs) | Foundation | 1 Codexis + lead | One Merci `task` delegation through `createCodexisProfile`, with the specialist answer and chat record persisted. |
| 04 | [`04_standalone_matter_review.mjs`](./04_standalone_matter_review.mjs) | Standalone | 2 | Upload a contract and an instruction, stream a cited review, then negotiate in the same chat; artifacts on disk. |
| 05 | [`05_standalone_portfolio_triage.mjs`](./05_standalone_portfolio_triage.mjs) | Standalone | 1 per item (3) | Bounded fan-out over a portfolio, tolerant JSON extraction, per-item artifacts and a CSV. |
| 06 | [`06_standalone_durable_matter.mjs`](./06_standalone_durable_matter.mjs) | Standalone | 1 per run (2) | A durable matter across two process restarts: the chat id survives in `state.json` and step 2 reopens it. |
| 07 | [`07_merci_delegation.mjs`](./07_merci_delegation.mjs) | Merci connector | 2 Codexis + lead | A Merci lead delegates twice through the `task` tool to one Codexis chat, then writes a board memo. |
| 08 | [`08_merci_direct_tools.mjs`](./08_merci_direct_tools.mjs) | Merci connector | 1 Codexis + lead | The Merci model calls `codexis_ask` and `codexis_status` itself, with a host approval policy and cleanup. |

The `task` profile path and the direct-tool path are both real integrations.
Use the profile when Codexis should own the turn; use the tools when the Merci
model should keep control.

Every example follows the boundary and audit rules in
[`docs/INTEROP-HARDENING.md`](../docs/INTEROP-HARDENING.md): a clean handoff, one
semantic check per claimed deliverable, separate model/fallback checks, anchored
host metadata, and untrusted wrapping for every remote payload. If you copy an
example, copy that shape too.

## Prerequisites

- Node `>= 22.13.0`.
- `secret.env` in this repository with `CODEXISAI_API_KEY` (see
  `secret.env.example`).
- For examples 03, 07 and 08, a Merci provider in the Merci SDK repository's
  `secret.env`, or `MERCI_SDK_ENTRY` pointing at the SDK's `lib/index.mjs`. The
  examples resolve the public SDK root; they do not deep-import `lib/**`.

The examples load `secret.env` automatically when the key is not already in the
environment. `node --env-file=./secret.env ...` still works and takes precedence.

## Run

```bash
# foundation
node examples/01_me.mjs                          # no credits
node examples/02_session.mjs                     # one Codexis turn
node examples/03_merci_subagent.mjs              # one Codexis turn + Merci lead

# standalone
node examples/04_standalone_matter_review.mjs
node examples/05_standalone_portfolio_triage.mjs
node examples/06_standalone_durable_matter.mjs   # run again to advance the matter

# Merci integration
node examples/07_merci_delegation.mjs
node examples/08_merci_direct_tools.mjs
```

Every example except 01 spends real credits: Codexis for each turn, and for
03, 07–08 also Merci provider tokens. Example 05 accepts `--items=N --concurrency=N` to keep a first
run small. Example 06 needs **two** runs to complete the matter.

Clean up the Codexis chats with `--delete`; without it the examples keep the
chat and print its id. Example 04 and 06 also keep a durable store, so a rerun
resumes instead of creating a new chat. `--reset` starts those over.

```bash
node examples/02_session.mjs --delete
node examples/03_merci_subagent.mjs --delete
node examples/04_standalone_matter_review.mjs --delete
node examples/05_standalone_portfolio_triage.mjs --items=1 --delete
node examples/06_standalone_durable_matter.mjs --delete
node examples/07_merci_delegation.mjs --delete
node examples/08_merci_direct_tools.mjs --delete
```

## Output

Two kinds of output, matching the SDK examples:

**Run logs** — written by the audit spine, ANSI-stripped and never truncated:

```text
examples/.logs/<example>/latest.log
examples/.logs/<example>/latest.json
examples/.logs/<example>/<timestamp>.{log,json}
```

**Business artifacts** — the deliverable, under `examples/.out/`:

```text
examples/.out/01_me/catalog/<timestamp>/
  account.json
  catalog.json

examples/.out/02_session/question/<timestamp>/
  answer.md
  citations.json
  result.json

examples/.out/03_merci_subagent/delegation/<timestamp>/
  lead-answer.md
  specialist.md
  task-events.json
  chat.json
  chats.json
  matter.json

examples/.out/04_standalone_matter_review/matter-2026-014/
  chats.json                       # durable: the chat id survives a rerun
  <timestamp>/
    answer-01-intake.md
    answer-02-negotiation.md
    citations.json
    result-01-intake.json
    result-02-negotiation.json
    matter.json

examples/.out/05_standalone_portfolio_triage/portfolio/<timestamp>/
  portfolio.csv
  summary.json
  items/<id>/answer.md
  items/<id>/result.json

examples/.out/06_standalone_durable_matter/matter-2026-021/   # stable across runs
  state.json
  step-1-amendment-review.md
  step-2-board-memo.md
  step-1.json
  step-2.json
  chats.json

examples/.out/07_merci_delegation/matter-2026-014/<timestamp>/
  memo.md
  lead-answer.md
  task-events.json
  spawns.json
  chat.json
  matter.json

examples/.out/08_merci_direct_tools/matter-2026-014/<timestamp>/
  answer.md
  tool-calls.json
  status.json
  matter.json
```

`[AUDIT-RESULT]` is the machine-readable footer; a failed check sets a non-zero
exit code. `[AUDIT-LOG]` names the full run log.

## Logging controls

The shared logger mirrors `merci-sdk`'s console vocabulary (same ANSI palette,
same prefixes, same JSON record shape) without making the standalone client
depend on the SDK.

| Flag / env | Effect |
|---|---|
| `-v`, `--verbose`, `--debug` | level `debug` (reasoning deltas and event catch-all) |
| `--trace` | level `trace` (the full event envelope where the wire allows it) |
| `-q`, `--quiet` | level `warn` |
| `--silent` | warnings/errors only |
| `--json` | NDJSON records, one per line (streamed text is suppressed to keep it parseable) |
| `--no-color` | disable ANSI (also `NO_COLOR=1`) |
| `--log-level=<l>`, `--log-format=<f>` | explicit overrides |
| `LOG_LEVEL`, `LOG_FORMAT` | env equivalents |

Codexis never puts prompt/document bodies in its transport events, so unlike
the SDK's LLM wire logs, `--trace` here shows the full **event** envelope and
still no document text. The answer text is streamed by the turn display and
mirrored into `latest.log`.

## What is synthetic

The contracts under `examples/fixtures/` are synthetic samples written for these
examples. They are not legal advice and are not based on a real client. The
integration path is real: a real Merci lead, a real `task` tool, a real Codexis
chat, a real READ_ONLY boundary and real cleanup.
