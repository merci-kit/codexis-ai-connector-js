#!/usr/bin/env node
// @ts-check
/**
 * Example 03 — Merci subagent: one task delegation to Codexis.
 *
 * The smallest real integration: a Merci lead gets one job and hands it to a
 * Codexis specialist through the SDK's `task` tool. The connector supplies the
 * profile; the host supplies the roster, the budget and the persistence.
 *
 *   1. register `createCodexisProfile` with `withTaskAgents` and grant the
 *      delegation envelope (`withAgentDelegation`);
 *   2. run a Merci lead with a budget and a system message;
 *   3. observe `task:start` / `task:finish`, the Codexis text stream and the
 *      resulting chat;
 *   4. persist the lead answer, the specialist answer and the chat record;
 *   5. delete the Codexis chat with `--delete`.
 *
 * Example 07 is the fuller matter: two delegations on one thread, a host
 * fallback and a board memo. This is the example to copy when one hand-off is
 * enough.
 *
 * Run: node examples/03_merci_subagent.mjs
 *      node examples/03_merci_subagent.mjs --delete
 *      node examples/03_merci_subagent.mjs -v
 * Spends Merci provider tokens and Codexis credits (one Codexis turn).
 */

import { existsSync } from 'node:fs';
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

const THREAD_KEY = 'codexis:example-03';
const SPECIALIST_PROMPT = [
    'Vysvětli jednou větou, co je výpovědní doba podle českého zákoníku práce.',
    'Uveď jeden zdroj. Odpověz česky.',
].join(' ');

const BRIEF = [
    'You are a Czech legal editor.',
    'Call the task tool exactly once with subagent_type "codexis", description "codexis notice period",',
    `and this prompt: "${SPECIALIST_PROMPT}"`,
    'Then reply with only the specialist answer. Do not add your own legal conclusion.',
].join(' ');

const audit = createAudit({
    metaUrl: import.meta.url,
    title: 'Example 03 — Merci subagent delegation',
    env: { thread: THREAD_KEY },
});

/** @param {string} content @returns {string} */
function unwrap(content) {
    return unwrapUntrusted(content);
}

async function main() {
    const flags = configureLogging();
    const codexis = await connectCodexis({ audit, flags, jurisdictions: ['CZ'] });
    wireCodexisClient({ client: codexis.client });
    const merci = await connectMerci({ audit, flags });
    wireMerciClient({ client: merci.client, sdk: merci.sdk });
    wireCodexisTextStream({ client: codexis.client });

    audit.scenario({
        id: 'one-delegation',
        title: 'A Merci lead delegates one question to a Codexis subagent',
        goal: 'Prove the profile, the task hand-off and the READ_ONLY boundary in one turn.',
        expect: 'One task:start/task:finish pair, one READ_ONLY chat, and persisted answers.',
        fails: [
            { code: 'NO_MODEL_DELEGATION', symptom: 'the lead model did not call task itself', hint: 'the host fallback still runs, but the model-path check fails' },
            { code: 'NO_DELEGATION', symptom: 'no task finished at all', hint: 'inspect task-events.json and the Codexis chat' },
            { code: 'NO_CHAT', symptom: 'no Codexis chat was created', hint: 'inspect the task result and the profile client' },
            { code: 'EMPTY_ANSWER', symptom: 'the lead returns no answer', hint: 'inspect the task result and lead-answer.md' },
        ],
        input: { merciProvider: merci.provider, merciModel: merci.model, codexisModel: codexis.model },
    });

    const outDir = createOutputDir({ exampleId: audit.id, slug: 'delegation' });
    log.option({ name: 'output dir', value: outDir, source: 'examples/.out' });

    const store = memoryChatStore();
    const profile = createCodexisProfile({
        client: codexis.client,
        name: 'codexis',
        description: 'Czech, Slovak and EU legal research via CODEXIS AI.',
        chat: {
            capabilities: 'READ_ONLY',
            jurisdictions: /** @type {any} */ (codexis.jurisdictions),
            model: codexis.model,
            fields: { reasoningEffort: 'HIGH', dataResidency: 'EU' },
        },
        reuse: 'thread',
        chatKey: () => THREAD_KEY,
        chatStore: store,
        onInteraction: (interaction) => {
            log.condition({ label: 'HITL', branch: 'host policy', why: interaction.question });
            return { freeText: 'Použij české právo; chybějící skutečnost uveď jako předpoklad.' };
        },
    });

    merci.sdk.withTaskAgents({ client: merci.client, agents: [profile] });
    merci.sdk.withAgentDelegation({
        client: merci.client,
        agents: [profile],
        system: 'any',
        tools: 'inherit',
        maxDepth: 1,
        maxSpawns: 2,
    });

    /** @type {Array<{type: string, agent: string, description?: string, result?: string, error?: string, at: number}>} */
    const taskEvents = [];
    for (const name of ['task:start', 'task:finish', 'task:error']) {
        merci.client.on(name, (/** @type {any} */ event) => {
            taskEvents.push({
                type: name.replace('task:', ''),
                agent: String(event?.subagent_type ?? '?'),
                description: event?.description,
                result: event?.result === undefined ? undefined : String(event.result),
                error: event?.error === undefined ? undefined : String(event.error),
                at: Date.now(),
            });
        });
    }

    const lead = merci.client.session(merci.model)
        .withBudget({ budget: { maxTotalTokens: 40_000, maxBudgetUsd: 0.15 } })
        .withSystemMessage('You are a Czech legal editor. Delegate with the task tool and relay the specialist answer.');

    log.section({ t: 'Lead — one delegation' });
    log.user({ m: log.truncate({ text: BRIEF, n: 240 }) });
    /** @type {string[]} */
    const leadToolCalls = [];
    let answer = String(await lead.run({
        initialInput: BRIEF,
        options: {
            maxIterations: 8,
            onEvent: (/** @type {any} */ event) => {
                if (event?.type === 'tool_call_start') {
                    leadToolCalls.push(String(event.name));
                    log.debug({ m: `lead tool: ${event.name}` });
                }
            },
        },
    }));
    log.assistant({ m: answer });

    let hostFallbackRan = false;
    if (!taskEvents.some((event) => event.type === 'finish')) {
        hostFallbackRan = true;
        log.condition({ label: 'delegation', branch: 'host fallback', why: 'the lead did not finish a task call' });
        const taskTool = merci.sdk.createTaskTool({ session: lead });
        await taskTool.execute({
            args: { prompt: SPECIALIST_PROMPT, subagent_type: 'codexis', description: 'codexis notice period' },
        });
    }

    const completed = taskEvents.filter((event) => event.type === 'finish');
    const errors = taskEvents.filter((event) => event.type === 'error');
    const chatIds = [...new Set(Object.values(store.all()))];
    const chatId = chatIds[0] ?? null;
    const chat = chatId ? await codexis.client.chats.get(chatId) : null;
    const specialist = completed.at(-1)?.result ? unwrap(completed.at(-1)?.result ?? '') : '';
    let usedSpecialistFallback = false;
    if (answer.trim().length < 80 && specialist) {
        usedSpecialistFallback = true;
        log.condition({ label: 'final answer', branch: 'specialist fallback', why: 'the lead returned no usable text' });
        answer = specialist;
    }

    writeText(join(outDir, 'lead-answer.md'), answer || '(empty)');
    writeText(join(outDir, 'specialist.md'), specialist || '(empty)');
    writeJson(join(outDir, 'task-events.json'), taskEvents);
    writeJson(join(outDir, 'chats.json'), store.all());
    writeJson(join(outDir, 'chat.json'), chat);
    writeJson(join(outDir, 'matter.json'), {
        threadKey: THREAD_KEY,
        merci: { provider: merci.provider, model: merci.model },
        codexis: { model: codexis.model, chatId, capabilities: chat?.capabilities ?? null },
        taskEvents: taskEvents.map((event) => `${event.type}:${event.agent}:${event.description ?? ''}`),
        artifacts: ['lead-answer.md', 'specialist.md', 'task-events.json', 'chat.json', 'chats.json'],
    });

    audit.observe({ name: 'taskEvents', value: taskEvents.map((event) => `${event.type}:${event.agent}`) });
    audit.observe({ name: 'chatId', value: chatId });
    audit.observe({ name: 'lead.toolCalls', value: leadToolCalls });
    audit.observe({ name: 'fallback', value: { host: hostFallbackRan, specialistAnswer: usedSpecialistFallback } });

    audit.check({
        name: 'the lead model called the task tool itself',
        ok: leadToolCalls.includes('task'),
        detail: `modelCalls=[${leadToolCalls.join(', ')}] hostFallback=${hostFallbackRan}`,
        expected: 'the model, not the host fallback, invoked task',
        hint: 'the fallback keeps artifacts for debugging but does not prove model delegation; rerun or use a model that follows the brief',
    });
    audit.check({
        name: 'one delegation finished',
        ok: completed.length >= 1 && errors.length === 0,
        detail: `finishes=${completed.length} errors=${errors.length} hostFallback=${hostFallbackRan}`,
        expected: 'one task:finish event',
        hint: 'the host fallback also counts for this check; the model-path check above is separate',
    });
    audit.check({
        name: 'one Codexis chat was created',
        ok: chatIds.length === 1 && Boolean(chatId),
        detail: chatIds.join(', ') || 'none',
    });
    audit.check({
        name: 'the Codexis chat stayed READ_ONLY',
        ok: chat?.capabilities === 'READ_ONLY',
        detail: `capabilities=${chat?.capabilities ?? 'missing'}`,
    });
    audit.check({
        name: 'the specialist returned a cited answer',
        ok: specialist.length > 40
            && /výpověd|zákoník|§|čl\./i.test(specialist)
            && !/nemohu|není (v tomto chatu )?dostupn|nejsem schopen/i.test(specialist),
        detail: log.truncate({ text: specialist.replace(/\s+/g, ' '), n: 120 }),
        expected: 'a cited notice-period answer, not a refusal',
    });
    audit.check({
        name: 'the lead produced its own answer',
        ok: answer.trim().length > 40 && !usedSpecialistFallback,
        detail: `${answer.trim().length} chars · specialistFallback=${usedSpecialistFallback}`,
        expected: 'the lead answer, not a substituted specialist result',
        hint: 'a fallback must not satisfy the check for the lead path',
    });
    audit.check({
        name: 'the lead answer and evidence are persisted',
        ok: ['lead-answer.md', 'specialist.md', 'task-events.json', 'chat.json'].every((name) => existsSync(join(outDir, name))),
        detail: outDir,
    });

    audit.end();
    log.totals({
        entries: {
            thread: THREAD_KEY,
            task: `${completed.length} finished, ${errors.length} error(s)`,
            chat: chatId ?? '(none)',
            answer: join(outDir, 'lead-answer.md'),
            kept: flags.delete ? 'no (--delete)' : 'yes',
        },
    });
    if (flags.delete) {
        const deleted = await deleteChats({ client: codexis.client, chatIds, label: 'subagent chat' });
        log.info({ m: `Deleted ${deleted} Codexis chat(s).` });
    } else {
        log.info({ m: 'Keeping the Codexis chat. Rerun with --delete to remove it.' });
    }
    log.success({ m: 'One Merci-to-Codexis delegation complete; answers and evidence are on disk.' });
}

audit.run(main);
