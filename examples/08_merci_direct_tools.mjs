#!/usr/bin/env node
// @ts-check
/**
 * Example 08 — Merci integration: the model calls Codexis as a tool.
 *
 * The subagent profile (example 07) hides the turn inside the `task` tool. This
 * example is the other integration shape: the Merci model keeps control and
 * calls the connector's direct tools itself.
 *
 * What it demonstrates:
 *   - `createCodexisTools` registered with `withAdditionalTools`;
 *   - the model invoking `codexis_ask`, then `codexis_status` with the ids from
 *     the tool footer;
 *   - a host approval policy for the gated tools (`codexis_answer`,
 *     `codexis_upload`) and an explicit tool inventory;
 *   - a host fallback when the model does not call the tool, so the example is
 *     still a reliable live check;
 *   - persisted answer, tool transcript, status and cleanup.
 *
 * Run: node examples/08_merci_direct_tools.mjs
 *      node examples/08_merci_direct_tools.mjs --delete
 *      node examples/08_merci_direct_tools.mjs -v
 * Spends Merci provider tokens and Codexis credits (one Codexis turn).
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
    createOutputDir,
    writeJson,
    writeText,
    deleteChats,
    log,
} from './_shared/example-utils.mjs';
import { createCodexisTools, parseCodexisFooter, unwrapUntrusted } from '../src/merci/index.mjs';

const MATTER = Object.freeze({
    id: 'matter-2026-014',
    client: 'Novák & Partners',
    title: 'CloudWorks Legal — direct tool call',
    jurisdictions: ['CZ', 'EU'],
});

const CONTRACT = new URL('./fixtures/matter-2026-014/contract.md', import.meta.url);

const QUESTION = [
    'Jaké jsou výpovědní lhůty, limit odpovědnosti a rozhodné právo?',
    'U každého uveď článek a krátkou citaci. Odpověz česky, max 200 slov.',
].join(' ');

const audit = createAudit({
    metaUrl: import.meta.url,
    title: 'Example 08 — Merci direct Codexis tools',
    env: { matter: MATTER.id },
});

/**
 * Finds the genuine `chatId=` / `messageId=` footer. The parser is the shared
 * one: it anchors at the end, so a forged footer inside the untrusted answer
 * is never used as a chat id.
 * @param {string} text
 * @returns {{chatId: string, messageId: string}|null}
 */
function parseFooter(text) {
    return parseCodexisFooter(text);
}

async function main() {
    const flags = configureLogging();
    const codexis = await connectCodexis({ audit, flags, jurisdictions: MATTER.jurisdictions });
    wireCodexisClient({ client: codexis.client });
    const merci = await connectMerci({ audit, flags });
    wireMerciClient({ client: merci.client, sdk: merci.sdk });
    wireCodexisTextStream({ client: codexis.client });

    const contract = await readFile(CONTRACT, 'utf8');
    const tools = createCodexisTools({
        client: codexis.client,
        defaultChat: {
            capabilities: 'READ_ONLY',
            jurisdictions: /** @type {any} */ (codexis.jurisdictions),
            model: codexis.model,
            fields: { reasoningEffort: 'HIGH', dataResidency: 'EU' },
        },
    });
    log.list({
        title: 'codexis tools · approval gate',
        items: tools.map((tool) => `${String(tool.name)}${tool.requiresApproval ? ' [approval]' : ''}`),
    });

    audit.scenario({
        id: 'direct-tools',
        title: 'The Merci model calls codexis_ask, then reads the status',
        goal: 'Prove the direct tools work under a real Merci tool loop, with ids the host can clean up.',
        expect: 'A codexis_ask call (model or host fallback), a completed status, and persisted artifacts.',
        fails: [
            { code: 'NO_MODEL_TOOL', symptom: 'the model did not call codexis_ask or codexis_status itself', hint: 'the host fallback still runs, but the model-path checks fail' },
            { code: 'TOOL_NOT_CALLED', symptom: 'the tool was not executed at all', hint: 'inspect tool-calls.json' },
            { code: 'NO_IDS', symptom: 'the footer has no chatId/messageId', hint: 'inspect the tool result shape' },
            { code: 'STATUS_FAILED', symptom: 'the message is not completed', hint: 'inspect status.json and the Codexis log' },
        ],
        input: { matter: MATTER.id, merciProvider: merci.provider, merciModel: merci.model, codexisModel: codexis.model },
    });

    const outDir = createOutputDir({ exampleId: audit.id, slug: MATTER.id });
    log.option({ name: 'output dir', value: outDir, source: 'examples/.out' });

    const askMessage = [
        QUESTION,
        '',
        'Smlouva:',
        contract,
    ].join('\n');

    const lead = merci.client.session(merci.model)
        .withBudget({ budget: { maxTotalTokens: 60_000, maxBudgetUsd: 0.30 } })
        .withAdditionalTools({ tools })
        .withApproval({
            fn: async (/** @type {string} */ name) => {
                log.option({ name: 'approval', value: `${name} → approved`, source: 'withApproval({ fn })' });
                return true;
            },
        })
        .withSystemMessage([
            'You are a Czech legal analyst.',
            'For every legal question you must call codexis_ask with the full contract text in the message argument.',
            'Then call codexis_status with the chatId and messageId from the codexis_ask footer.',
            'Return the Codexis answer without adding your own legal conclusion.',
        ].join(' '));

    const brief = [
        `Otázka: ${QUESTION}`,
        'Postup: nejprve zavolej codexis_ask s argumentem message, který obsahuje otázku i celý text smlouvy níže.',
        'Poté zavolej codexis_status s chatId a messageId z footeru výsledku codexis_ask.',
        'Nakonec vrať odpověď Codexisu beze změny.',
        '',
        '<contract>',
        contract,
        '</contract>',
    ].join('\n');

    /** @type {Array<{name: string, args?: unknown}>} */
    const toolCalls = [];
    /** @type {Array<{name: string, result: string}>} */
    const toolResults = [];
    log.section({ t: 'Lead — call the Codexis tools' });
    log.user({ m: log.truncate({ text: brief, n: 300 }) });
    let answer = String(await lead.run({
        initialInput: brief,
        options: {
            maxIterations: 10,
            onEvent: (/** @type {any} */ event) => {
                if (event?.type === 'tool_call_start') toolCalls.push({ name: String(event.name), args: event.args });
                else if (event?.type === 'tool_call_end') toolResults.push({ name: String(event.name), result: String(event.result ?? '') });
            },
        },
    }));
    log.assistant({ m: answer });

    const askedByModel = toolCalls.some((call) => call.name === 'codexis_ask');
    const statusByModel = toolCalls.some((call) => call.name === 'codexis_status');
    const askResults = toolResults.filter((entry) => entry.name === 'codexis_ask');
    if (askResults.length === 0) {
        log.condition({ label: 'codexis_ask', branch: 'host fallback', why: 'the model did not return a codexis_ask result' });
        const ask = /** @type {any} */ (tools.find((tool) => tool.name === 'codexis_ask'));
        const result = String(await ask.execute({ args: { message: askMessage }, signal: null }));
        toolCalls.push({ name: 'codexis_ask', args: { message: '[host fallback] full contract + question' } });
        toolResults.push({ name: 'codexis_ask', result });
        askResults.push({ name: 'codexis_ask', result });
        answer = unwrapUntrusted(String(result).replace(/\n\n\[codexis [^\]]+\]\s*$/, ''));
    }
    /** @type {Array<{chatId: string, messageId: string}>} */
    const pairs = askResults.map((entry) => parseFooter(entry.result)).filter(/** @returns {entry is {chatId: string, messageId: string}} */ (entry) => Boolean(entry));
    const uniqueChatIds = [...new Set(pairs.map((pair) => pair.chatId))];
    const lastPair = pairs.at(-1) ?? null;

    /** @type {unknown} */
    let status = null;
    if (lastPair) {
        const statusTool = /** @type {any} */ (tools.find((tool) => tool.name === 'codexis_status'));
        const raw = String(await statusTool.execute({ args: { chatId: lastPair.chatId, messageId: lastPair.messageId }, signal: null }));
        const statusText = unwrapUntrusted(raw);
        try { status = JSON.parse(statusText); } catch { status = statusText; }
        const state = /** @type {any} */ (status)?.execution?.state ?? 'unknown';
        log.option({ name: 'status', value: `${lastPair.chatId} · ${state}`, source: 'codexis_status' });
        audit.observe({ name: 'status.execution.state', value: state });
    } else {
        log.warn({ m: 'No codexis_ask result carried a chatId/messageId footer; status cannot be read.' });
    }

    const chat = lastPair ? await codexis.client.chats.get(lastPair.chatId) : null;
    const answerStatus = /** @type {any} */ (status)?.message?.status ?? /** @type {any} */ (status)?.status ?? 'unknown';

    writeText(join(outDir, 'answer.md'), answer || '(empty)');
    writeJson(join(outDir, 'tool-calls.json'), { toolCalls, toolResults });
    writeJson(join(outDir, 'status.json'), status);
    writeJson(join(outDir, 'matter.json'), {
        matter: MATTER,
        merci: { provider: merci.provider, model: merci.model },
        codexis: { model: codexis.model, chatId: lastPair?.chatId ?? null, messageId: lastPair?.messageId ?? null, capabilities: chat?.capabilities ?? null },
        ask: { byModel: askedByModel, hostFallback: !askedByModel, calls: askResults.length },
        answerStatus,
        artifacts: ['answer.md', 'tool-calls.json', 'status.json'],
    });

    audit.observe({ name: 'toolCalls', value: toolCalls.map((call) => call.name) });
    audit.observe({ name: 'chatId', value: lastPair?.chatId ?? null });

    audit.check({
        name: 'the model called codexis_ask itself',
        ok: askedByModel,
        detail: `model=${askedByModel} hostFallback=${!askedByModel} calls=${askResults.length}`,
        expected: 'the Merci model invoked codexis_ask, not only the host fallback',
        hint: 'the fallback keeps artifacts for debugging but does not prove the model tool path',
    });
    audit.check({
        name: 'codexis_ask was executed',
        ok: askResults.length >= 1,
        detail: `${askResults.length} call(s) · model=${askedByModel} · fallback=${!askedByModel}`,
    });
    audit.check({
        name: 'the tool result carried chatId and messageId',
        ok: Boolean(lastPair),
        detail: lastPair ? `${lastPair.chatId} / ${lastPair.messageId}` : 'no footer parsed',
        expected: '[codexis chatId=… messageId=…] at the end of the tool result',
    });
    audit.check({
        name: 'the Codexis message completed',
        ok: answerStatus === 'completed' || /** @type {any} */ (status)?.execution?.state === 'idle',
        detail: `message.status=${answerStatus} execution.state=${/** @type {any} */ (status)?.execution?.state ?? '?'}`,
    });
    audit.check({
        name: 'the Codexis chat stayed READ_ONLY',
        ok: chat?.capabilities === 'READ_ONLY',
        detail: `capabilities=${chat?.capabilities ?? 'missing'}`,
    });
    audit.check({
        name: 'the answer contains cited legal content',
        ok: answer.trim().length > 100
            && /článek|čl\.|smlouv|odpovědnost|výpověď/i.test(answer)
            && !/nemohu|není (v tomto chatu )?dostupn|nejsem schopen/i.test(answer),
        detail: `${answer.trim().length} chars`,
        expected: 'a cited answer, not a refusal',
        hint: 'inspect answer.md',
    });
    audit.check({
        name: 'the transcript and status artifacts exist',
        ok: ['answer.md', 'tool-calls.json', 'status.json'].every((name) => existsSync(join(outDir, name))),
        detail: outDir,
    });
    audit.check({
        name: 'the model called codexis_status itself',
        ok: statusByModel,
        detail: `modelCalls=[${toolCalls.map((call) => call.name).join(', ')}]`,
        expected: 'the Merci model invoked codexis_status',
        hint: 'the host verification below is separate and does not prove the model tool path',
    });
    audit.check({
        name: 'the host read the status',
        ok: Boolean(status),
        detail: `hostStatus=${Boolean(status)}`,
    });

    audit.end();
    log.totals({
        entries: {
            matter: MATTER.id,
            ask: askedByModel ? 'model' : 'host fallback',
            chat: lastPair?.chatId ?? '(none)',
            artifacts: outDir,
            kept: flags.delete ? 'no (--delete)' : 'yes',
        },
    });
    if (flags.delete) {
        const deleted = await deleteChats({ client: codexis.client, chatIds: uniqueChatIds, label: 'tool chat' });
        log.info({ m: `Deleted ${deleted} Codexis chat(s).` });
    } else {
        log.info({ m: 'Keeping the Codexis chat. Rerun with --delete to remove it.' });
    }
    log.success({ m: 'Direct Codexis tools answered the question and the host verified the message status.' });
}

audit.run(main);
