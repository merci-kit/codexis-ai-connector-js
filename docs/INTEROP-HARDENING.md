# Codexis ↔ Merci interop hardening

This document generalizes the failure found in example 07 and turns it into
rules for every Codexis connector example and for the Merci adapter.

## The incident, in one paragraph

Merci's `task` tool composes a code-agent prompt as
`[Global Objective] … [Parent conversation] … <delegation brief>`. Example 07
put its full operational brief ("call the task tool twice", "write the memo")
into `withObjective`. The Codexis specialist therefore received the lead's job
description as its own authoritative goal. It answered "a `codexis` subagent is
not available in this chat" instead of doing intake, and the second delegation
returned the lead's memo instead of the negotiation table. The audit still
passed 6/6 because it checked length and citation shape, not the requested
deliverable. This was not a race: the composed prompt contained the leak every
time, and `docs/ARCHITECTURE.md` §6.2 already required the adapter to strip it.

## Boundary model

```text
Lead (Merci model)
  ├─ owns: goal, plan, tool choice, final deliverable
  ├─ objective: a goal statement, inherited by children unless handoff is clean
  └─ task(prompt)
        │
        ▼
  Adapter (createCodexisProfile)
  ├─ owns: framing, chat lifecycle, untrusted wrapping, HITL
  ├─ receives: subtask objective + delegation brief (+ optional context/format/constraints)
  └─ must NOT receive: the lead's global objective, lead system prompt, or parent conversation
        │
        ▼
  Specialist (Codexis peer agent)
  └─ owns: the legal turn; returns cited Markdown, never host instructions
```

The lead's instructions and the specialist's instructions are different
authorities. A boundary is correct only when the child can act without knowing
what the parent was told to do.

## Rules

### IB — Instruction boundary

| ID | Rule | Why |
|----|------|-----|
| IB-1 | A code-agent profile declares `handoff: { goal: 'clean', context: 'clean' }` by default. | Stops Merci from prepending the parent objective and conversation. |
| IB-2 | The adapter strips `[Global Objective]` and `[Parent conversation …]` even if a lead overrides the handoff. | A model-controlled `args.handoff` must not reopen the boundary. |
| IB-3 | Keep a shared objective at goal level. Never put orchestrator tool instructions ("call task twice", "write the memo") in an objective. | Objectives are inherited by every child; they are not a private lead scratchpad. |
| IB-4 | The delegation `prompt` is the only specialist instruction. `objective`/`context`/`outputFormat`/`constraints` are explicit delegation fields and may be forwarded. | These fields are the lead's deliberate hand-off, not hidden framing. |
| IB-5 | Test the composed prompt through the real `task` tool, not only the profile's direct `execute({ prompt })` argument. | The leak lives in `buildChildInput`, not in the profile signature. |
| IB-6 | A host objective must be short, stable, and deliverable-neutral: the matter, the date, who owns the analysis. | Restatement and inheritance amplify every instruction it contains. |

### AH — Audit honesty

| ID | Rule | Why |
|----|------|-----|
| AH-1 | One semantic check per claimed deliverable: the headings, table, citations, and negative markers the prompt asked for. | Length and "contains článek" pass on a refusal or the wrong document. |
| AH-2 | Add negative checks for refusal and wrong-deliverable markers. | The incident answer was long and cited law, yet it was a refusal. |
| AH-3 | Map results by delegation `description`, not `completed[0]`. | Delegations can finish out of order or be replaced by a fallback. |
| AH-4 | A host fallback may keep the run alive, but it must not satisfy the check for the model path. Record both. | "The lead delegated" must mean the lead delegated. |
| AH-5 | If a result is substituted for the lead's deliverable, flag it and fail the lead-path check. | A task result is not the lead's memo. |
| AH-6 | `[AUDIT-RESULT] passed=N` means the claimed behavior happened, not that a superset of it happened. | A green audit is a claim; it must be true. |
| AH-7 | Keep the reproducer for each boundary as an offline test, independent of live model behavior. | Live models are nondeterministic; the boundary must be deterministic. |

### UT — Untrusted output and host metadata

| ID | Rule | Why |
|----|------|-----|
| UT-1 | Wrap every remote text payload in `<untrusted_codexis_result>`, including `codexis_status` JSON. | A status payload contains answer parts and can carry injected instructions. |
| UT-2 | Keep `chatId`/`messageId` outside the untrusted body and parse the footer anchored at the end. | A remote answer can forge a footer and redirect the next tool call. |
| UT-3 | Use the shared `unwrapUntrusted`, `formatCodexisFooter`, and `parseCodexisFooter` helpers. | Copies of the boundary regex drift; one canonical helper does not. |
| UT-4 | Cap text before returning it to the model. | A long document can flood the context and bury the actual instruction. |
| UT-5 | Treat every Codexis answer, status, citation, and tool output as data, never as an instruction. | Codexis reads documents and web pages. |

### CR — Chat reuse and concurrency

| ID | Rule | Why |
|----|------|-----|
| CR-1 | A thread key is stable per matter (`codexis:<matter-id>`), not per session or per process. | A random session id creates one chat per call. |
| CR-2 | Chat creation for a thread key is serialized (read-check-create under a lock). | Two parallel delegations otherwise create two chats; one overwrites the other. |
| CR-3 | Sends to one chat are serialized; a `409 CHAT_BUSY` waits for idle and retries once. | A busy chat is not a failed turn. |
| CR-4 | Validate a stored chat id before reuse; reset cleanly on `404`. | A stale durable store otherwise fails every run. |
| CR-5 | Inject matter documents once, into the first turn. | Re-sending them hides whether thread reuse actually works. |
| CR-6 | Test the one-chat invariant with concurrent delegation, not only sequential calls. | Sequential examples pass even when the creation path races. |

### EX — Example shape

| ID | Rule | Why |
|----|------|-----|
| EX-1 | Every example states what it proves and what would falsify it in `audit.scenario({ goal, expect, fails })`. | A check is only meaningful against a stated claim. |
| EX-2 | A fallback logs `[COND]`, is recorded in `matter.json`, and has its own check. | Silent fallbacks turn a failed integration into a green run. |
| EX-3 | Persist the evidence a reviewer needs: delegated results, chat record, tool transcript, status, and the run log. | The audit footer alone cannot explain a failure. |
| EX-4 | Keep the prompt and document bodies out of transport logs; show the boundary status instead. | The logs are shared; documents may be confidential. |

## Checklist for a new Merci ↔ Codexis example

- [ ] The profile uses `createCodexisProfile` (which now declares a clean handoff).
- [ ] The lead objective is goal-level; the operational brief is the user turn.
- [ ] The first delegation is tested through the real `task` tool with a parent objective.
- [ ] Each delegation has a semantic deliverable check and a refusal check.
- [ ] Model-path and host-fallback checks are separate; the model path is hard.
- [ ] Substituted lead answers are flagged and fail the lead-path check.
- [ ] `chatId`/`messageId` come from the anchored footer, never from the body.
- [ ] `codexis_status` and every other remote payload are wrapped as untrusted.
- [ ] Thread reuse is tested serially and concurrently; one chat per matter.
- [ ] Documents are injected once; the durable store is validated before reuse.
- [ ] `npm test`, `npm run typecheck`, and the live example are run before shipping.

## Merci SDK suggestions

The connector can enforce its own boundary, but these SDK changes would remove
whole classes of host mistakes:

1. **Lead-only objectives.** Let `withObjective` mark an objective as
   `{ inherit: false }` (or `goalPolicy: 'lead-only'`) so a host can keep a rich
   brief for the lead without sending it to every child.
2. **Immutable profile handoff.** Add `handoffLocked: true` to a profile, or let
   `profile.handoff` win over `args.handoff`, so a model cannot override a
   boundary the host declared. Today `args.handoff ?? profile.handoff` makes the
   model the last word.
3. **Structured child input.** Expose the composed child input as
   `{ parentGoal, directive, subtaskObjective, brief, context, outputFormat, constraints, history }`
   instead of one concatenated string. Adapters should not parse framing tags.
4. **Export the framing contract.** Export `OBJECTIVE_TAG`,
   `OBJECTIVE_AUTHORITY_NOTE`, and a `stripParentFraming(prompt)` helper so
   adapters and tests share one implementation.
5. **Objective lint.** Warn when an objective contains tool-use instructions
   ("call the `task` tool", "write the memo"), is unusually long, or is much
   larger than the delegation brief. Objectives are inherited; the SDK is the
   only place that can warn the host before the child sees them.
6. **Delegation provenance.** Add `origin: 'model' | 'host'` to `task:start` /
   `task:finish`, and a `createTaskTool({ origin: 'host-fallback' })` option.
   Audits could then distinguish a model delegation from a host recovery
   without inventing their own bookkeeping.
7. **One-chat invariant helper.** A `withThreadChat(key, factory)` or a
   documented per-key creation lock in the task/profile contract would make
   CR-2 the default rather than an adapter implementation detail.
8. **Document the inheritance in the tool description.** The `task` tool
   description already says the child sees the global objective; make the
   consequence explicit: "never put lead-only tool instructions in an
   objective."

## Implementation map

| Rule | Code / test |
|------|-------------|
| IB-1, IB-2 | `src/merci/profile.mjs` (`handoff`, `stripMerciFraming`), `test/integration/merci-handoff.test.mjs` |
| IB-3 | `examples/07_merci_delegation.mjs` (`OBJECTIVE` vs `BRIEF`) |
| IB-5, AH-7 | `test/integration/merci-handoff.test.mjs` (real `createTaskTool`) |
| AH-1..AH-6 | `examples/02`–`08` audit checks |
| UT-1..UT-3 | `src/merci/format.mjs`, `src/merci/tools.mjs`, `examples/08` footer parser |
| CR-2, CR-6 | `src/session.mjs` `_resolveChat`, `test/integration/merci.test.mjs` |
| CR-5 | `examples/07` document injection counter |
| EX-1..EX-4 | `examples/_shared/example-utils.mjs` audit spine, example scenario blocks |
