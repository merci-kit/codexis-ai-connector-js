#!/usr/bin/env node
// @ts-check
/**
 * Example 02 — One Codexis turn: ask a legal question, stream the cited answer.
 *
 * The smallest real turn, in the same shape as the rest of the series:
 *
 *   1. resolve the account's model and the requested jurisdiction;
 *   2. build a READ_ONLY session with a title, a timeout and an interaction
 *      policy the host controls;
 *   3. stream text, tool calls, reconnects and citations through the shared
 *      display, then read the final cited Markdown;
 *   4. persist the answer, the citations and the turn metadata;
 *   5. delete the chat with `--delete`, or keep it and print its id.
 *
 * This is the example to copy when a host needs one bounded legal question and
 * a cited answer, without a matter or a Merci lead.
 *
 * Run: node examples/02_session.mjs
 *      node examples/02_session.mjs --delete
 *      node examples/02_session.mjs -v
 * Spends Codexis credits (one turn).
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
    createAudit,
    configureLogging,
    connectCodexis,
    wireCodexisClient,
    wireTurnDisplay,
    createOutputDir,
    writeJson,
    writeText,
    deleteChat,
    citationLabel,
    turnStats,
    log,
} from './_shared/example-utils.mjs';

const QUESTION = [
    'Vysvětli stručně, co je výpovědní lhůta podle českého zákoníku práce',
    'a kdy začíná běžet. Uveď jeden zdroj. Odpověz česky, max 150 slov.',
].join(' ');

const audit = createAudit({
    metaUrl: import.meta.url,
    title: 'Example 02 — One cited Codexis turn',
    env: { turn: 'one READ_ONLY question' },
});

async function main() {
    const flags = configureLogging();
    const setup = await connectCodexis({ audit, flags, jurisdictions: ['CZ'] });
    const { client } = setup;
    wireCodexisClient({ client });

    audit.scenario({
        id: 'one-turn',
        title: 'Ask one legal question and persist the cited answer',
        goal: 'Prove the fluent session, the streamed event display and the READ_ONLY boundary.',
        expect: 'A completed turn with text, a READ_ONLY chat, and answer/citations/result artifacts.',
        fails: [
            { code: 'EMPTY_ANSWER', symptom: 'the turn completes without text', hint: 'inspect the question and the model' },
            { code: 'NOT_READ_ONLY', symptom: 'the chat is not READ_ONLY', hint: 'check withCapabilities()' },
            { code: 'NO_ARTIFACT', symptom: 'the answer files are missing', hint: 'check examples/.out permissions' },
        ],
        input: { question: QUESTION, model: setup.model, jurisdictions: setup.jurisdictions },
    });

    const outDir = createOutputDir({ exampleId: audit.id, slug: 'question' });
    log.option({ name: 'output dir', value: outDir, source: 'examples/.out' });

    const session = client.session()
        .withTitle('Example 02 — Czech notice period')
        .withCapabilities('READ_ONLY')
        .withJurisdictions(/** @type {any} */ (setup.jurisdictions))
        .withModel(setup.model)
        .withMaxReconnects(2)
        .withTimeout(flags.timeoutMs ?? 240_000)
        .withOnInteraction((interaction) => {
            log.condition({ label: 'HITL', branch: 'host policy', why: interaction.question });
            return {
                freeText: 'Použij české pracovní právo. Pokud otázka směřuje k jinému právu, uveď to jako předpoklad; zdroj neuvedený v podkladech nevymýšlej.',
            };
        });

    const display = wireTurnDisplay({ session, audit });
    log.user({ m: QUESTION });
    /** @type {import('../src/types.mjs').CodexisTurnResult} */
    let result;
    try {
        result = await session.runDetailed({ initialInput: QUESTION });
    } finally {
        display.close();
    }

    const stats = turnStats(result);
    const citationLabels = result.citations.map((citation) => citationLabel(citation));
    log.option({ name: 'turn', value: `${stats.status} · ${stats.chars} chars · ${stats.citations} citation(s) · ${stats.elapsedMs}ms`, source: 'runDetailed()' });
    if (citationLabels.length) log.list({ title: 'citations', items: citationLabels });

    writeText(join(outDir, 'answer.md'), result.citedMarkdown || result.text);
    writeJson(join(outDir, 'citations.json'), {
        question: QUESTION,
        chatId: result.chatId,
        citations: result.citations.map((citation) => ({ label: citationLabel(citation), raw: citation })),
    });
    writeJson(join(outDir, 'result.json'), {
        question: QUESTION,
        chatId: result.chatId,
        messageId: result.messageId,
        status: result.status,
        elapsedMs: result.elapsedMs,
        stats,
        parts: result.parts.map((part) => ({ type: part.type, partId: part.partId, toolName: part.toolName ?? null, state: part.state ?? null })),
        citations: result.citations,
        rawText: result.citedMarkdown || result.text,
    });

    const chat = await client.chats.get(result.chatId);
    audit.observe({ name: 'turn.stats', value: stats });
    audit.observe({ name: 'chatId', value: result.chatId });
    audit.observe({ name: 'capabilities', value: chat.capabilities });

    audit.check({
        name: 'the turn completed with text',
        ok: result.status === 'completed' && String(result.citedMarkdown || result.text).trim().length > 80,
        detail: `${result.status} · ${stats.chars} chars`,
    });
    audit.check({
        name: 'the answer mentions the notice period',
        ok: /výpověd|notice/i.test(result.citedMarkdown || result.text),
        detail: log.truncate({ text: result.citedMarkdown || result.text, n: 120 }),
    });
    audit.check({
        name: 'the answer carries a source',
        ok: citationLabels.length > 0
            || /https?:\/\/|§\s*\d|zákoník|čl\.\s*\d/i.test(String(result.citedMarkdown || result.text)),
        detail: `${citationLabels.length} structured citation(s)`,
        expected: 'a structured citation or an inline source reference',
        hint: 'the question asks for a source; an uncited answer is not the deliverable',
    });
    audit.check({
        name: 'the chat stayed READ_ONLY',
        ok: chat.capabilities === 'READ_ONLY',
        detail: `capabilities=${chat.capabilities}`,
    });
    audit.check({
        name: 'the answer and citations are persisted',
        ok: ['answer.md', 'citations.json', 'result.json'].every((name) => existsSync(join(outDir, name))),
        detail: outDir,
    });

    audit.end();
    log.totals({
        entries: {
            question: QUESTION,
            chat: result.chatId,
            citations: stats.citations,
            artifacts: outDir,
            kept: flags.delete ? 'no (--delete)' : 'yes',
        },
    });
    if (flags.delete) {
        const deleted = await deleteChat({ client, chatId: result.chatId, label: 'session chat' });
        if (deleted) log.info({ m: `Deleted Codexis chat ${result.chatId}.` });
    } else {
        log.info({ m: `Keeping Codexis chat ${result.chatId}. Rerun with --delete to remove it.` });
    }
    log.success({ m: 'One cited Codexis turn complete; answer, citations and result are on disk.' });
}

audit.run(main);
