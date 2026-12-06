#!/usr/bin/env node
// @ts-check
/**
 * Example 07 — Merci integration: a lead agent delegates twice to Codexis.
 *
 * The real-life shape: a Merci "matter partner" owns the matter and a Codexis
 * subagent owns the legal analysis. Both delegations go through the SDK's `task`
 * tool and the connector's `createCodexisProfile`.
 *
 * What it demonstrates:
 *   - `withTaskAgents` / `withAgentDelegation` with a Codexis profile;
 *   - one durable Codexis chat for the matter (`reuse: 'thread'`), so the second
 *     delegation continues the first analysis; the documents are injected once,
 *     into the first delegation, and stay in the chat history;
 *   - `task:start` / `task:finish` events and the spawn registry;
 *   - a host policy that answers Codexis clarifying questions;
 *   - a lead budget and a persisted board memo.
 *
 * The contract and the client instruction are injected by the host into the
 * first Codexis delegation only. That is the realistic pattern when the profile
 * has no per-call attachment slot: the host owns the matter documents and the
 * chat owns the context after the first turn.
 *
 * Run: node examples/07_merci_delegation.mjs
 *      node examples/07_merci_delegation.mjs --delete
 *      node examples/07_merci_delegation.mjs -v
 * Spends Merci provider tokens and Codexis credits (two Codexis turns).
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
    createAudit,
    configureLogging,
    connectCodexis,
    connectMerci,
    wireCodexisClient,
    wireCodexisTextStream,
    wireMerciClient,
    memoryChatStore,
    createOutputDir,
    writeJson,
    writeText,
    deleteChats,
    log,
} from './_shared/example-utils.mjs';
import { createCodexisProfile, unwrapUntrusted } from '../src/merci/index.mjs';

const MATTER = Object.freeze({
    id: 'matter-2026-014',
    client: 'Novák & Partners',
    title: 'CloudWorks Legal — renewal review',
    jurisdictions: ['CZ', 'EU'],
});

const CONTRACT = new URL('./fixtures/matter-2026-014/contract.md', import.meta.url);
const INSTRUCTION = new URL('./fixtures/matter-2026-014/client-instructions.md', import.meta.url);

const TASK_1 = [
    'Proveď intake review přiložené smlouvy a klientské instrukce pro board.',
    'Vrať Markdown: ## Executive summary (max 5 bodů), ## Rizika (tabulka: Riziko | Článek | Proč | Doporučení),',
    '## Co je v pořádku, ## Mezery v dokumentu, ## Otevřené otázky pro klienta.',
    'Každé tvrzení cituj číslem článku a krátkou citací; nic nedomýšlej; piš česky; max 700 slov.',
].join('\n');

const TASK_2 = [
    'Navazujeme na tvou předchozí analýzu v tomto vlákně.',
    'Připrav 5 vyjednávacích bodů pro jednání s CloudWorks: (a) článek, (b) požadovaná změna,',
    '(c) přijatelný kompromis, (d) priorita P1/P2/P3. Formát: Markdown tabulka + krátké doporučení.',
    'Vycházej pouze z dokumentů a analýzy v tomto vlákně; max 500 slov.',
].join('\n');

const BRIEF = [
    'Matter 2026-014 — CloudWorks Legal renewal. The board signs on 15 January 2027.',
    'You are the matter partner. Do not answer the legal analysis yourself; the codexis subagent owns it.',
    '',
    'Do exactly this:',
    '1. Call the task tool once with subagent_type "codexis", description "codexis intake", and the prompt:',
    `"${TASK_1.replace(/\n/g, ' ')}"`,
    '2. Call the task tool a second time with subagent_type "codexis", description "negotiation plan", and the prompt:',
    `"${TASK_2.replace(/\n/g, ' ')}"`,
    '3. Then write the final board memo in Czech, max 250 words, with headings:',
    '   ## Doporučení, ## Tři podmínky, ## Rizika.',
    'The host supplies the contract and the client instruction to the specialist; do not paste them.',
].join('\n');

/**
 * The global objective is inherited by every subagent. Keep it at the matter
 * goal; the operational brief (which tools to call, what to write) belongs to
 * the lead's user turn, not to the specialist's authority.
 */
const OBJECTIVE = [
    'Matter 2026-014 — CloudWorks Legal renewal, board signing 15 January 2027.',
    'The codexis specialist owns the legal analysis; the lead coordinates and writes the board memo.',
].join(' ');

const audit = createAudit({
    metaUrl: import.meta.url,
    title: 'Example 07 — Merci delegation to Codexis',
    env: { matter: MATTER.id },
});

/** @param {string} content @returns {string} */
function unwrap(content) {
    return unwrapUntrusted(content);
}

async function main() {
    const flags = configureLogging();
    const codexis = await connectCodexis({ audit, flags, jurisdictions: MATTER.jurisdictions });
    wireCodexisClient({ client: codexis.client });
    const merci = await connectMerci({ audit, flags });
    wireMerciClient({ client: merci.client, sdk: merci.sdk });
    wireCodexisTextStream({ client: codexis.client });

    const contract = await readFile(CONTRACT, 'utf8');
    const instruction = await readFile(INSTRUCTION, 'utf8');
    const documentBlock = [
        '<matter_documents>',
        `<document name="cloudworks-contract.md">\n${contract}\n</document>`,
        `<document name="client-instructions.md">\n${instruction}\n</document>`,
        '</matter_documents>',
    ].join('\n');

    audit.scenario({
        id: 'merci-delegation',
        title: 'A lead agent delegates twice to one Codexis chat and writes the memo',
        goal: 'Prove the Merci task tool reaches Codexis through the connector, with thread reuse.',
        expect: 'Two task:start/task:finish pairs, one READ_ONLY Codexis chat, and a persisted board memo.',
        fails: [
            { code: 'NO_MODEL_DELEGATION', symptom: 'the lead model did not call task twice itself', hint: 'the host fallback still runs, but the model-path check fails' },
            { code: 'NO_DELEGATION', symptom: 'no task finished at all', hint: 'inspect task-events.json' },
            { code: 'TWO_CHATS', symptom: 'two Codexis chats exist', hint: 'chatKey must be constant for the matter' },
            { code: 'DOCS_RESENT', symptom: 'the contract was injected into more than one delegation', hint: 'inject the documents once; thread reuse carries them' },
            { code: 'EMPTY_MEMO', symptom: 'the lead returns no memo', hint: 'inspect the task results and the final prompt' },
        ],
        input: { matter: MATTER.id, merciProvider: merci.provider, merciModel: merci.model, codexisModel: codexis.model },
    });

    const outDir = createOutputDir({ exampleId: audit.id, slug: MATTER.id });
    log.option({ name: 'output dir', value: outDir, source: 'examples/.out' });

    const store = memoryChatStore();
    const threadKey = `codexis:${MATTER.id}`;
    const baseProfile = createCodexisProfile({
        client: codexis.client,
        name: 'codexis',
        description: 'Czech, Slovak and EU legal research and contract review via CODEXIS AI.',
        chat: {
            capabilities: 'READ_ONLY',
            jurisdictions: /** @type {any} */ (codexis.jurisdictions),
            model: codexis.model,
            fields: { reasoningEffort: 'HIGH', dataResidency: 'EU' },
        },
        reuse: 'thread',
        chatKey: () => threadKey,
        chatStore: store,
        stopOnAbort: true,
        busyWaitMs: 60_000,
        maxReconnects: 2,
        onInteraction: (interaction) => {
            log.condition({
                label: 'HITL',
                branch: 'host policy',
                why: interaction.question,
            });
            return {
                freeText: [
                    'Analyzuj text smlouvy a klientské instrukce, které jsou dostupné v tomto vlákně',
                    '(první zadání je obsahuje v bloku <matter_documents>). Nepožaduj další přílohy.',
                    'Chybějící objednávku CW-2026-014 nebo přílohu č. 2 uveď výslovně jako mezeru.',
                ].join(' '),
            };
        },
    });
    /**
     * The host injects the matter documents once, into the first delegation.
     * The chat keeps them for the second delegation; re-sending the contract
     * would duplicate the prompt and hide whether thread reuse actually works.
     */
    let documentInjections = 0;
    const profile = {
        ...baseProfile,
        async execute(/** @type {{prompt: string, signal?: AbortSignal|null, session?: unknown}} */ args) {
            const firstDelegation = Object.keys(store.all()).length === 0;
            if (firstDelegation) documentInjections += 1;
            return baseProfile.execute({
                ...args,
                prompt: firstDelegation ? `${args.prompt}\n\n${documentBlock}` : args.prompt,
            });
        },
    };

    merci.sdk.withTaskAgents({ client: merci.client, agents: [profile] });
    merci.sdk.withAgentDelegation({
        client: merci.client,
        agents: [profile],
        system: 'any',
        tools: 'inherit',
        maxDepth: 1,
        maxSpawns: 4,
    });

    /** @type {Array<{type: string, agent: string, description?: string, result?: string, error?: string, id?: string, at: number}>} */
    const taskEvents = [];
    for (const name of ['task:start', 'task:finish', 'task:error']) {
        merci.client.on(name, (/** @type {any} */ event) => {
            taskEvents.push({
                type: name.replace('task:', ''),
                agent: String(event?.subagent_type ?? '?'),
                description: event?.description,
                result: event?.result === undefined ? undefined : String(event.result),
                error: event?.error === undefined ? undefined : String(event.error),
                id: event?.id,
                at: Date.now(),
            });
        });
    }

    const lead = merci.client.session(merci.model)
        .withObjective({ ctx: OBJECTIVE })
        .withBudget({ budget: { maxTotalTokens: 80_000, maxBudgetUsd: 0.40 } })
        .withSystemMessage([
            'You are a matter partner at a Czech law firm.',
            'You coordinate specialists and never invent legal conclusions.',
            'You must delegate to the codexis subagent with the task tool; the host owns the documents.',
        ].join(' '));

    /** @type {string[]} */
    const toolCalls = [];
    log.section({ t: 'Lead — two delegations, then a board memo' });
    log.user({ m: log.truncate({ text: BRIEF, n: 300 }) });
    let answer = String(await lead.run({
        initialInput: BRIEF,
        options: {
            maxIterations: 12,
            onEvent: (/** @type {any} */ event) => {
                if (event?.type === 'tool_call_start') toolCalls.push(String(event.name));
            },
        },
    }));
    log.assistant({ m: answer });

    const starts = () => taskEvents.filter((event) => event.type === 'start').length;
    const finishedDescriptions = () => new Set(
        taskEvents.filter((event) => event.type === 'finish').map((event) => String(event.description ?? '')),
    );
    let fallbackRan = false;
    if (finishedDescriptions().size < 2) {
        fallbackRan = true;
        log.condition({
            label: 'delegation',
            branch: 'host fallback',
            why: `the lead finished ${finishedDescriptions().size} of 2 task(s)`,
        });
        const taskTool = merci.sdk.createTaskTool({ session: lead });
        if (!finishedDescriptions().has('codexis intake')) {
            await taskTool.execute({ args: { prompt: TASK_1, subagent_type: 'codexis', description: 'codexis intake' } });
        }
        if (!finishedDescriptions().has('negotiation plan')) {
            await taskTool.execute({ args: { prompt: TASK_2, subagent_type: 'codexis', description: 'negotiation plan' } });
        }
    }

    const completedTasks = taskEvents.filter((event) => event.type === 'finish');
    const errors = taskEvents.filter((event) => event.type === 'error');
    const chatIds = [...new Set(Object.values(store.all()))];
    const chatId = chatIds[0] ?? null;
    const chat = chatId ? await codexis.client.chats.get(chatId) : null;
    const lastResult = completedTasks.at(-1)?.result ? unwrap(completedTasks.at(-1)?.result ?? '') : '';
    let usedMemoFallback = false;
    if (answer.trim().length < 100 && lastResult) {
        usedMemoFallback = true;
        log.condition({ label: 'final memo', branch: 'task result fallback', why: 'the lead returned no usable memo text' });
        answer = lastResult;
    }

    const spawns = merci.sdk.listSpawns({ client: merci.client });
    const treeUsage = merci.sdk.sumSpawnUsage(spawns.map((/** @type {any} */ spawn) => spawn.usage));
    log.list({
        title: 'task events · agent · description',
        items: taskEvents.map((event) => `${event.type} · ${event.agent} · ${event.description ?? ''}`),
    });
    log.option({ name: 'tree usage', value: treeUsage ? `${treeUsage.total_tokens ?? 0} tokens` : 'none reported', source: 'sumSpawnUsage(spawns)' });

    writeText(join(outDir, 'lead-answer.md'), answer || '(empty)');
    const memo = fallbackRan && lastResult
        ? `${answer}\n\n---\n\n## Appendix — Codexis negotiation plan (host fallback)\n\n${lastResult}`
        : (answer || lastResult || '(empty)');
    writeText(join(outDir, 'memo.md'), memo);
    writeJson(join(outDir, 'task-events.json'), taskEvents);
    writeJson(join(outDir, 'spawns.json'), spawns);
    writeJson(join(outDir, 'chats.json'), store.all());
    writeJson(join(outDir, 'chat.json'), chat);
    writeJson(join(outDir, 'matter.json'), {
        matter: MATTER,
        merci: { provider: merci.provider, model: merci.model, toolCalls },
        codexis: { model: codexis.model, chatId, capabilities: chat?.capabilities ?? null, jurisdictions: chat?.jurisdictions ?? [] },
        usage: treeUsage,
        artifacts: ['lead-answer.md', 'memo.md', 'task-events.json', 'spawns.json', 'chat.json', 'chats.json'],
    });

    audit.observe({ name: 'taskEvents', value: taskEvents.map((event) => `${event.type}:${event.agent}`) });
    audit.observe({ name: 'codexis.chatId', value: chatId });
    audit.observe({ name: 'treeUsage', value: treeUsage });
    audit.observe({ name: 'documentInjections', value: documentInjections });
    audit.observe({ name: 'fallback', value: { host: fallbackRan, memo: usedMemoFallback } });

    audit.check({
        name: 'the lead model called task twice itself',
        ok: toolCalls.filter((name) => name === 'task').length >= 2,
        detail: `modelTaskCalls=${toolCalls.filter((name) => name === 'task').length} hostFallback=${fallbackRan}`,
        expected: 'two task calls from the model, not only from the host fallback',
        hint: 'the fallback keeps artifacts for debugging but does not prove model delegation; rerun or use a model that follows the brief',
    });
    audit.check({
        name: 'both delegations finished',
        ok: starts() >= 2 && completedTasks.length >= 2,
        detail: `starts=${starts()} finishes=${completedTasks.length} errors=${errors.length} hostFallback=${fallbackRan}${errors.length ? ' (recovered)' : ''}`,
        expected: 'two finished task delegations',
        hint: 'the host fallback also counts for this check; the model-path check above is separate',
    });
    audit.check({
        name: 'the documents were injected once, into the first delegation',
        ok: documentInjections === 1,
        detail: `${documentInjections} injection(s) across ${completedTasks.length} delegation(s)`,
        expected: 'one injection; the chat carries the documents to the second delegation',
        hint: 're-sending the contract hides whether thread reuse works',
    });
    audit.check({
        name: 'both delegations used one Codexis chat',
        ok: chatIds.length === 1 && Boolean(chatId),
        detail: `${chatIds.length} chat(s): ${chatIds.join(', ')}`,
        expected: 'exactly one chat id for the matter',
        hint: 'chatKey must be constant and reuse must be "thread"',
    });
    audit.check({
        name: 'the Codexis chat stayed READ_ONLY',
        ok: chat?.capabilities === 'READ_ONLY',
        detail: `capabilities=${chat?.capabilities ?? 'missing'}`,
    });
    audit.check({
        name: 'the specialist returned cited legal content',
        ok: completedTasks.some((event) => String(event.result ?? '').length > 200 && /(článek|čl\.)\s*\d/i.test(String(event.result ?? ''))),
        detail: log.truncate({ text: String(completedTasks[0]?.result ?? '').replace(/\s+/g, ' '), n: 140 }),
    });
    const finishedResult = (/** @type {string} */ description) =>
        unwrap(String(completedTasks.find((event) => event.description === description)?.result ?? ''));
    const intake = finishedResult('codexis intake');
    const negotiation = finishedResult('negotiation plan');
    audit.check({
        name: 'the intake delegation returned the requested intake review',
        ok: intake.length > 200
            && !/nemohu připravit|není v tomto chatu dostupný|subagent typu/i.test(intake)
            && /Executive summary|Mezery v dokumentu/i.test(intake),
        detail: log.truncate({ text: intake.replace(/\s+/g, ' '), n: 140 }),
        expected: 'an intake review with the requested headings, not a refusal or the board memo',
        hint: 'the lead objective must not leak into the Codexis prompt; see createCodexisProfile handoff',
    });
    audit.check({
        name: 'the negotiation delegation returned the requested negotiation plan',
        ok: negotiation.length > 100 && /Priorita|P1/i.test(negotiation) && /\|/.test(negotiation),
        detail: log.truncate({ text: negotiation.replace(/\s+/g, ' '), n: 140 }),
        expected: 'a Markdown negotiation table with priorities',
        hint: 'thread reuse must keep the second task focused on the negotiation brief',
    });
    audit.check({
        name: 'the lead wrote the board memo itself',
        ok: answer.trim().length > 100 && !usedMemoFallback,
        detail: `${answer.trim().length} chars · taskResultFallback=${usedMemoFallback}`,
        expected: 'the lead memo, not a substituted task result',
        hint: 'a fallback must not satisfy the check for the lead deliverable',
    });
    audit.check({
        name: 'the memo and evidence artifacts exist',
        ok: ['lead-answer.md', 'memo.md', 'task-events.json', 'spawns.json', 'chat.json'].every((name) => existsSync(join(outDir, name))),
        detail: outDir,
    });

    audit.end();
    log.totals({
        entries: {
            matter: MATTER.id,
            'task calls': `${starts()} delegated, ${completedTasks.length} finished`,
            'codexis chat': chatId ?? '(none)',
            memo: join(outDir, 'memo.md'),
            kept: flags.delete ? 'no (--delete)' : 'yes',
        },
    });
    if (flags.delete) {
        const deleted = await deleteChats({ client: codexis.client, chatIds, label: 'delegation chat' });
        log.info({ m: `Deleted ${deleted} Codexis chat(s).` });
    } else {
        log.info({ m: 'Keeping the Codexis chat. Rerun with --delete to remove it.' });
    }
    log.success({ m: 'Merci lead + Codexis specialist produced a persisted board memo.' });
}

audit.run(main);
