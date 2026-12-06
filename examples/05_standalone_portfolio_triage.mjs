#!/usr/bin/env node
// @ts-check
/**
 * Example 05 — Standalone portfolio triage: a small batch with bounded fan-out.
 *
 * A realistic intake queue instead of one question: three synthetic contracts,
 * one READ_ONLY Codexis turn per item, at most two turns in flight. Each item is
 * independent, so one failure must not sink the batch.
 *
 * What it demonstrates:
 *   - `mapLimit` as host-side fan-out (the client has no retry on a send);
 *   - one attachment upload per item, then one `runDetailed()` per item;
 *   - tolerant JSON extraction from a model answer (fenced or bare);
 *   - per-item artifacts + a portfolio CSV + a summary manifest;
 *   - `--delete` cleanup of every chat created by the batch.
 *
 * Run: node examples/05_standalone_portfolio_triage.mjs
 *      node examples/05_standalone_portfolio_triage.mjs --items=2 --concurrency=2
 *      node examples/05_standalone_portfolio_triage.mjs --delete
 * Spends Codexis credits: one turn per item (three by default).
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
    createAudit,
    configureLogging,
    connectCodexis,
    wireCodexisClient,
    createFileChatStore,
    createOutputDir,
    writeJson,
    writeText,
    deleteChat,
    turnStats,
    extractJson,
    toCsv,
    mapLimit,
    oneLine,
    log,
} from './_shared/example-utils.mjs';

const PORTFOLIO = Object.freeze([
    { id: '01-saas-cz', label: 'SaaS — jednostranná indexace a 24měsíční auto-renew' },
    { id: '02-nda-eu', label: 'NDA — desetiletá mlčenlivost a pokuta 1 mil. EUR' },
    { id: '03-dpa-cz', label: 'DPA — subdodavatelé bez souhlasu a data mimo EHP' },
]);

const FIXTURES = new URL('./fixtures/portfolio/', import.meta.url);

const TRIAGE_PROMPT = [
    'Jsi český právník specializovaný na obchodní smlouvy a ochranu dat.',
    'Posuď PŘILOŽENÝ dokument pro portfolio triage.',
    '',
    'Vrať POUZE jeden JSON objekt, bez markdown fence a bez okolního textu:',
    '{"riskLevel":"LOW|MEDIUM|HIGH","issues":[{"clause":"...","issue":"...","severity":"LOW|MEDIUM|HIGH"}],',
    '"recommendedAction":"...","missingClauses":["..."]}',
    '',
    'Pravidla: piš česky; nejvýše 5 issues; každý issue odkaž na článek;',
    'chybějící ustanovení dej do missingClauses; nic nedomýšlej.',
].join('\n');

const audit = createAudit({
    metaUrl: import.meta.url,
    title: 'Example 05 — Standalone portfolio triage',
    env: { portfolio: PORTFOLIO.map((item) => item.id).join(',') },
});

async function main() {
    const flags = configureLogging();
    const setup = await connectCodexis({ audit, flags, jurisdictions: ['CZ', 'EU'] });
    const { client } = setup;
    wireCodexisClient({ client });

    const items = PORTFOLIO.slice(0, flags.items ?? PORTFOLIO.length);
    const concurrency = Math.max(1, flags.concurrency);

    audit.scenario({
        id: 'portfolio-triage',
        title: `Triage ${items.length} document(s) with at most ${concurrency} in flight`,
        goal: 'Classify every item, persist one answer per item, and emit a portfolio CSV.',
        expect: 'Every item settles; at least one answer parses as JSON; the CSV has one row per item.',
        fails: [
            { code: 'BATCH_ABORT', symptom: 'one rejected item stops the others', hint: 'mapLimit must settle each item independently' },
            { code: 'NO_JSON', symptom: 'no answer parses as JSON', hint: 'inspect answer.md; the prompt asks for a bare object' },
            { code: 'NO_ARTIFACT', symptom: 'a completed item has no files', hint: 'check the per-item writer and the output dir' },
        ],
        input: { items: items.map((item) => item.id), concurrency, model: setup.model },
    });

    const outDir = createOutputDir({ exampleId: audit.id, slug: 'portfolio' });
    log.option({ name: 'output dir', value: outDir, source: 'examples/.out' });
    log.option({ name: 'concurrency', value: `${concurrency} (items=${items.length})`, source: 'mapLimit' });

    const store = createFileChatStore({ file: join(outDir, 'chats.json') });
    const startedMs = Date.now();

    const settled = await mapLimit({
        items,
        limit: concurrency,
        fn: async (item, index) => {
            const tag = `[${index + 1}/${items.length}] ${item.id}`;
            log.section({ t: tag });
            const bytes = await readFile(new URL(`${item.id}.md`, FIXTURES));
            const attachment = await client.attachments.upload({ file: bytes, fileName: `${item.id}.md` });
            audit.observe({ name: `${item.id}.attachment`, value: `${attachment.id} (${attachment.size}b)` });

            const threadKey = `portfolio:${item.id}`;
            const session = client.session()
                .withThreadId(threadKey)
                .withChatStore(store)
                .withTitle(`Portfolio triage — ${item.id}`)
                .withCapabilities('READ_ONLY')
                .withJurisdictions(/** @type {any} */ (setup.jurisdictions))
                .withModel(setup.model)
                .withAttachmentIds([attachment.id])
                .withTimeout(flags.timeoutMs ?? 180_000)
                .withMaxReconnects(2);

            const result = await session.runDetailed({ initialInput: TRIAGE_PROMPT });
            const stats = turnStats(result);
            const parsed = extractJson(result.citedMarkdown || result.text);
            const riskLevel = typeof parsed?.riskLevel === 'string' ? parsed.riskLevel.toUpperCase() : null;
            const issues = Array.isArray(parsed?.issues) ? parsed.issues : [];
            const row = {
                id: item.id,
                label: item.label,
                status: result.status,
                riskLevel: riskLevel ?? 'UNPARSED',
                issues: issues.length,
                chars: stats.chars,
                citations: stats.citations,
                chatId: result.chatId,
                messageId: result.messageId,
                error: '',
            };
            log.info({ m: `${item.id}: ${row.status} · risk=${row.riskLevel} · issues=${row.issues} · ${stats.chars} chars · ${stats.elapsedMs}ms` });

            const itemDir = join(outDir, 'items', item.id);
            writeText(join(itemDir, 'answer.md'), result.citedMarkdown || result.text);
            writeJson(join(itemDir, 'result.json'), {
                item,
                chatId: result.chatId,
                messageId: result.messageId,
                status: result.status,
                elapsedMs: result.elapsedMs,
                stats,
                parsed,
                riskLevel,
                issues,
                citations: result.citations,
                rawText: result.citedMarkdown || result.text,
            });

            if (flags.delete) {
                const deleted = await deleteChat({ client, chatId: result.chatId, label: item.id });
                if (deleted) store.delete(threadKey);
            }
            return { ...row, itemDir };
        },
    });

    /** @type {Array<Record<string, unknown>>} */
    const rows = settled.map((entry, index) => {
        const item = items[index];
        if (entry.status === 'fulfilled') return entry.value;
        const message = oneLine(String(/** @type {any} */ (entry.reason)?.message ?? entry.reason));
        log.error({ m: `${item.id} failed`, d: message });
        return {
            id: item.id,
            label: item.label,
            status: 'error',
            riskLevel: 'ERROR',
            issues: 0,
            chars: 0,
            citations: 0,
            chatId: '',
            messageId: '',
            error: message,
        };
    });

    const completed = rows.filter((row) => row.status === 'completed');
    const parsedRows = rows.filter((row) => row.riskLevel !== 'UNPARSED' && row.riskLevel !== 'ERROR');
    const csv = toCsv({
        columns: ['id', 'label', 'status', 'riskLevel', 'issues', 'chars', 'citations', 'chatId', 'error'],
        rows,
    });
    writeText(join(outDir, 'portfolio.csv'), csv);
    writeJson(join(outDir, 'summary.json'), {
        portfolio: PORTFOLIO,
        items: items.map((item) => item.id),
        model: setup.model,
        concurrency,
        elapsedMs: Date.now() - startedMs,
        totals: {
            items: rows.length,
            completed: completed.length,
            failed: rows.length - completed.length,
            parsed: parsedRows.length,
            high: rows.filter((row) => row.riskLevel === 'HIGH').length,
            medium: rows.filter((row) => row.riskLevel === 'MEDIUM').length,
            low: rows.filter((row) => row.riskLevel === 'LOW').length,
        },
        rows,
        chats: store.all(),
    });

    log.list({
        title: 'portfolio results · risk · issues · chars · status',
        items: rows.map((row) => `${row.id} · ${row.riskLevel} · ${row.issues} issue(s) · ${row.chars} chars · ${row.status}`),
    });

    audit.check({
        name: 'every item settled independently',
        ok: settled.length === items.length,
        detail: `${settled.length}/${items.length} settled`,
    });
    audit.check({
        name: 'every item completed',
        ok: completed.length === items.length,
        detail: `${completed.length}/${items.length} completed`,
        expected: 'one completed turn per portfolio item',
        hint: 'a failed item is a failed batch, even when mapLimit settles the others',
    });
    audit.check({
        name: 'every completed answer parsed as JSON',
        ok: completed.length === items.length && parsedRows.length === completed.length,
        detail: `${parsedRows.length}/${completed.length} completed answer(s) parsed`,
        expected: 'every completed answer is a usable triage JSON object',
        hint: 'inspect the per-item answer.md; the prompt asks for a bare object',
    });
    audit.check({
        name: 'every parsed row has a valid risk level',
        ok: parsedRows.every((row) => ['LOW', 'MEDIUM', 'HIGH'].includes(String(row.riskLevel))),
        detail: parsedRows.map((row) => `${row.id}:${row.riskLevel}`).join(', ') || 'no parsed rows',
    });
    audit.check({
        name: 'the CSV has one row per item',
        ok: existsSync(join(outDir, 'portfolio.csv')) && csv.trim().split('\n').length === items.length + 1,
        detail: join(outDir, 'portfolio.csv'),
    });
    audit.check({
        name: 'every completed item has an artifact pair',
        ok: completed.every((row) => existsSync(join(outDir, 'items', String(row.id), 'answer.md')) && existsSync(join(outDir, 'items', String(row.id), 'result.json'))),
        detail: `${completed.length} item dir(s) under ${join(outDir, 'items')}`,
    });
    audit.check({
        name: 'no item leaked an unhandled batch error',
        ok: rows.every((row) => row.status === 'completed' || row.status === 'failed' || row.error.length > 0),
        detail: rows.filter((row) => row.status !== 'completed').map((row) => `${row.id}: ${row.error}`).join(' | ') || 'all completed',
    });

    audit.end();
    log.totals({
        entries: {
            portfolio: `${completed.length}/${items.length} completed`,
            parsed: `${parsedRows.length}/${items.length}`,
            csv: join(outDir, 'portfolio.csv'),
            chats: flags.delete ? 'deleted' : `${Object.keys(store.all()).length} kept`,
        },
    });
    if (!flags.delete) log.info({ m: 'Rerun with --delete to remove the Codexis chats created by this batch.' });
    log.success({ m: 'Portfolio triage complete; per-item answers and a CSV are on disk.' });
}

audit.run(main);
