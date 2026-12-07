#!/usr/bin/env node
// @ts-check
/**
 * Example 04 — Standalone matter review: one contract, two turns, real files.
 *
 * A realistic single-matter session for the standalone `@merci-kit/codexis-ai-connector-js` client:
 *
 *   1. upload the contract and the client's instruction once (v2 attachments);
 *   2. create a READ_ONLY chat with CZ/EU jurisdictions and the account's
 *      default model (never hardcoded);
 *   3. stream an intake review with the default event wiring;
 *   4. ask a second question in the SAME chat (thread reuse, no re-upload);
 *   5. persist the cited Markdown, citations, per-turn result metadata and a
 *      matter manifest under `examples/.out/`;
 *   6. answer a Codexis clarifying question from a host policy, if one arrives.
 *
 * The durable chat id is written to the stable matter dir
 * (`examples/.out/04_standalone_matter_review/matter-2026-014/chats.json`), so a
 * rerun resumes the same Codexis chat instead of creating a new one. Use
 * `--reset` to start over and `--delete` to clean the Codexis chat up at the end.
 *
 * Run: node examples/04_standalone_matter_review.mjs
 *      node examples/04_standalone_matter_review.mjs --delete
 *      node examples/04_standalone_matter_review.mjs -v
 * Spends Codexis credits (two turns on the first run, two on a resume).
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
    createAudit,
    configureLogging,
    connectCodexis,
    wireCodexisClient,
    wireTurnDisplay,
    createFileChatStore,
    createStableOutputDir,
    createOutputDir,
    writeJson,
    writeText,
    deleteChat,
    citationLabel,
    turnStats,
    log,
} from './_shared/example-utils.mjs';

const MATTER = Object.freeze({
    id: 'matter-2026-014',
    client: 'Novák & Partners',
    title: 'CloudWorks Legal — renewal review',
    jurisdictions: ['CZ', 'EU'],
});

const FIXTURES = new URL('./fixtures/matter-2026-014/', import.meta.url);

const INTAKE_PROMPT = [
    'Jsi český právník specializovaný na IT smlouvy a ochranu osobních údajů.',
    'V přiložené smlouvě a klientské instrukci proveď intake review pro board.',
    '',
    'Vrať pouze Markdown s těmito sekcemi:',
    '## Executive summary (max 5 bodů)',
    '## Rizika (tabulka: Riziko | Článek | Proč | Doporučení)',
    '## Co je v pořádku',
    '## Mezery v dokumentu',
    '## Otevřené otázky pro klienta',
    '',
    'Pravidla: každé tvrzení cituj číslem článku a krátkou citací z dokumentu;',
    'nic nedomýšlej; chybějící úpravu výslovně označ jako mezeru; piš česky; max 700 slov.',
].join('\n');

const NEGOTIATION_PROMPT = [
    'Navazujeme na stejnou smlouvu v tomto vlákně. Připrav 5 vyjednávacích bodů',
    'pro jednání s CloudWorks. U každého uveď:',
    '(a) článek, (b) požadovanou změnu, (c) kompromis, který je ještě přijatelný,',
    '(d) prioritu P1/P2/P3.',
    '',
    'Formát: Markdown tabulka + krátké doporučení pro klienta, max 500 slov.',
    'Vycházej pouze z dokumentu v tomto vlákně; nové skutečnosti si nevymýšlej.',
].join('\n');

const audit = createAudit({
    metaUrl: import.meta.url,
    title: 'Example 04 — Standalone matter review',
    env: { matter: MATTER.id, client: MATTER.client },
});

async function main() {
    const flags = configureLogging();
    const setup = await connectCodexis({ audit, flags, jurisdictions: MATTER.jurisdictions });
    const { client } = setup;
    wireCodexisClient({ client });

    audit.scenario({
        id: 'matter-review',
        title: 'Upload a contract, run an intake review, then negotiate in the same chat',
        goal: 'Produce a cited intake review and a negotiation plan, with artifacts on disk.',
        expect: 'Both turns complete, the second reuses the first chat, and the cited Markdown lands in examples/.out/.',
        fails: [
            { code: 'NO_UPLOAD', symptom: 'the attachment upload fails', hint: 'check the account attachment endpoint and the file size' },
            { code: 'EMPTY_ANSWER', symptom: 'the turn completes without text', hint: 'inspect the prompt and the model selection' },
            { code: 'NEW_CHAT', symptom: 'turn 2 creates a second chat', hint: 'the thread key or the chat store did not persist' },
        ],
        input: { matter: MATTER.id, model: setup.model, jurisdictions: setup.jurisdictions },
    });

    const matterDir = createStableOutputDir({ exampleId: audit.id, slug: MATTER.id });
    const outDir = createOutputDir({ exampleId: audit.id, slug: MATTER.id });
    log.option({ name: 'output dir', value: outDir, source: 'examples/.out' });
    log.option({ name: 'chat store', value: join(matterDir, 'chats.json'), source: 'durable matter state' });
    const store = createFileChatStore({ file: join(matterDir, 'chats.json') });
    const threadKey = `codexis:${MATTER.id}`;

    /** @type {string|null} */
    let chatId = store.get(threadKey);
    if (chatId) {
        try {
            await client.chats.get(chatId);
            log.condition({ label: 'matter', branch: 'resume', why: `stored chat ${chatId}` });
        } catch {
            log.warn({ m: `Stored chat ${chatId} is gone; starting a new one.` });
            store.delete(threadKey);
            chatId = null;
        }
    }
    if (flags.reset && chatId) {
        await deleteChat({ client, chatId, label: 'reset chat' });
        store.delete(threadKey);
        chatId = null;
    }
    if (!chatId) log.condition({ label: 'matter', branch: 'new', why: 'no usable stored chat id' });

    /** @type {string[]} */
    let attachmentIds = [];
    /** @type {Array<{name: string, size: number, id: string}>} */
    const uploaded = [];
    if (!chatId) {
        for (const name of ['contract.md', 'client-instructions.md']) {
            const bytes = await readFile(new URL(name, FIXTURES));
            const attachment = await client.attachments.upload({ file: bytes, fileName: name });
            attachmentIds.push(attachment.id);
            uploaded.push({ name: attachment.name, size: attachment.size, id: attachment.id });
        }
        log.list({ title: 'uploaded attachments', items: uploaded.map((a) => `${a.name} · ${a.size}b · ${a.id}`) });
        audit.observe({ name: 'attachments', value: uploaded.map((a) => `${a.name}:${a.id}`) });
    }

    const timeoutMs = flags.timeoutMs ?? 240_000;
    const session = client.session()
        .withThreadId(threadKey)
        .withChatStore(store)
        .withTitle(`Matter ${MATTER.id} — ${MATTER.title}`)
        .withCapabilities('READ_ONLY')
        .withJurisdictions(/** @type {any} */ (setup.jurisdictions))
        .withModel(setup.model)
        .withAttachmentIds(attachmentIds)
        .withTimeout(timeoutMs)
        .withMaxReconnects(2)
        .withOnInteraction((interaction) => {
            const recommended = interaction.options?.find((option) => option.recommended) ?? interaction.options?.[0];
            log.condition({
                label: 'HITL',
                branch: recommended ? `option ${recommended.position}: ${recommended.label ?? '(no label)'}` : 'free text',
                why: interaction.question,
            });
            audit.observe({ name: 'interaction.question', value: interaction.question });
            if (recommended) return { selectedPositions: [recommended.position] };
            return {
                freeText: 'Použij české právo a právo EU. Dokumenty jsou v příloze; chybějící informaci uveď jako mezeru.',
            };
        });

    const display = wireTurnDisplay({ session, audit });

    /** @type {import('../src/types.mjs').CodexisTurnResult|null} */
    let first = null;
    /** @type {import('../src/types.mjs').CodexisTurnResult|null} */
    let second = null;
    try {
        log.section({ t: 'Turn 1 — intake review' });
        log.user({ m: log.truncate({ text: INTAKE_PROMPT, n: 240 }) });
        first = await session.runDetailed({ initialInput: INTAKE_PROMPT });
        display.close();
        const firstStats = turnStats(first);
        log.option({ name: 'turn 1', value: `${firstStats.status} · ${firstStats.chars} chars · ${firstStats.citations} citation(s) · ${firstStats.elapsedMs}ms`, source: 'runDetailed()' });

        writeText(join(outDir, 'answer-01-intake.md'), first.citedMarkdown || first.text);
        writeJson(join(outDir, 'result-01-intake.json'), {
            chatId: first.chatId,
            messageId: first.messageId,
            status: first.status,
            elapsedMs: first.elapsedMs,
            stats: firstStats,
            citations: first.citations,
            parts: first.parts.map((part) => ({ type: part.type, partId: part.partId, toolName: part.toolName ?? null, state: part.state ?? null })),
        });
        chatId = first.chatId;
        audit.observe({ name: 'turn1.chatId', value: first.chatId });
        audit.observe({ name: 'turn1.stats', value: firstStats });

        // v2 attachments are consumed by a send: the chat history keeps the
        // document, but the builder must not send the same ids again.
        session.withAttachmentIds([]);

        log.section({ t: 'Turn 2 — negotiation plan in the same chat' });
        log.user({ m: log.truncate({ text: NEGOTIATION_PROMPT, n: 240 }) });
        second = await session.runDetailed({ initialInput: NEGOTIATION_PROMPT });
        display.close();
        const secondStats = turnStats(second);
        log.option({ name: 'turn 2', value: `${secondStats.status} · ${secondStats.chars} chars · ${secondStats.citations} citation(s) · ${secondStats.elapsedMs}ms`, source: 'runDetailed()' });

        writeText(join(outDir, 'answer-02-negotiation.md'), second.citedMarkdown || second.text);
        writeJson(join(outDir, 'result-02-negotiation.json'), {
            chatId: second.chatId,
            messageId: second.messageId,
            status: second.status,
            elapsedMs: second.elapsedMs,
            stats: secondStats,
            citations: second.citations,
            parts: second.parts.map((part) => ({ type: part.type, partId: part.partId, toolName: part.toolName ?? null, state: part.state ?? null })),
        });
        audit.observe({ name: 'turn2.stats', value: secondStats });

        const chat = await client.chats.get(second.chatId);
        writeJson(join(outDir, 'citations.json'), {
            matter: MATTER,
            chatId: second.chatId,
            citations: second.citations.map((citation) => ({ label: citationLabel(citation), raw: citation })),
        });
        writeJson(join(outDir, 'matter.json'), {
            matter: MATTER,
            chatId: second.chatId,
            model: setup.model,
            capabilities: chat.capabilities,
            jurisdictions: chat.jurisdictions,
            createdAt: chat.createdAt,
            turns: [
                { step: 1, messageId: first.messageId, status: first.status, chars: firstStats.chars, citations: firstStats.citations, elapsedMs: firstStats.elapsedMs },
                { step: 2, messageId: second.messageId, status: second.status, chars: secondStats.chars, citations: secondStats.citations, elapsedMs: secondStats.elapsedMs },
            ],
            chatStore: join(matterDir, 'chats.json'),
            artifacts: ['answer-01-intake.md', 'answer-02-negotiation.md', 'citations.json', 'result-01-intake.json', 'result-02-negotiation.json'],
        });

        audit.check({
            name: 'turn 1 completed with cited Markdown',
            ok: first.status === 'completed' && String(first.citedMarkdown || first.text).trim().length > 200,
            detail: `${first.status} · ${firstStats.chars} chars · ${firstStats.citations} citation(s)`,
        });
        const intakeText = String(first.citedMarkdown || first.text);
        audit.check({
            name: 'the intake review has the requested sections and cites articles',
            ok: /Executive summary/i.test(intakeText)
                && /Rizika/i.test(intakeText)
                && /Mezery v dokumentu/i.test(intakeText)
                && /(čl\.|článek)\s*\d/i.test(intakeText),
            detail: log.truncate({ text: intakeText.replace(/\s+/g, ' '), n: 140 }),
            expected: 'Executive summary, Rizika, Mezery v dokumentu, and at least one article citation',
            hint: 'the prompt asks for those headings; a generic answer is not an intake review',
        });
        audit.check({
            name: 'turn 2 reused the same Codexis chat',
            ok: second.chatId === first.chatId,
            detail: `${first.chatId} -> ${second.chatId}`,
            expected: 'one chat id across both turns',
            hint: 'check withThreadId / withChatStore and the stored chats.json',
        });
        audit.check({
            name: 'turn 2 produced a negotiation plan',
            ok: second.status === 'completed' && String(second.citedMarkdown || second.text).trim().length > 150,
            detail: `${second.status} · ${secondStats.chars} chars`,
        });
        const negotiationText = String(second.citedMarkdown || second.text);
        audit.check({
            name: 'the negotiation plan is a prioritized table',
            ok: /\|/.test(negotiationText)
                && /Priorita|P1|P2|P3/i.test(negotiationText)
                && /(čl\.|článek)\s*\d/i.test(negotiationText),
            detail: log.truncate({ text: negotiationText.replace(/\s+/g, ' '), n: 140 }),
            expected: 'a Markdown table with article references and P1/P2/P3 priorities',
            hint: 'the prompt asks for a table; a prose memo is not a negotiation plan',
        });
        audit.check({
            name: 'the chat stayed READ_ONLY',
            ok: chat.capabilities === 'READ_ONLY',
            detail: `capabilities=${chat.capabilities}`,
        });
        audit.check({
            name: 'the artifacts exist on disk',
            ok: ['answer-01-intake.md', 'answer-02-negotiation.md', 'citations.json', 'matter.json'].every((name) => existsSync(join(outDir, name))),
            detail: outDir,
        });
        audit.check({
            name: 'the durable store holds the chat id',
            ok: store.get(threadKey) === second.chatId,
            detail: `${threadKey} -> ${store.get(threadKey)}`,
        });
        if (secondStats.citations === 0) {
            log.warn({ m: 'The turn returned no structured citations; the cited Markdown may still contain inline references.' });
        }
    } finally {
        if (flags.delete) {
            const deleted = await deleteChat({ client, chatId, label: 'matter chat' });
            if (deleted) store.delete(threadKey);
        } else {
            log.info({ m: `Keeping Codexis chat ${chatId ?? '(none)'}. Rerun with --delete to remove it.` });
        }
    }

    audit.end();
    log.totals({
        entries: {
            matter: MATTER.id,
            model: setup.model,
            artifacts: outDir,
            kept: flags.delete ? 'no (--delete)' : 'yes',
        },
    });
    log.success({ m: 'Matter review complete; cited answers and a negotiation plan are on disk.' });
}

audit.run(main);
