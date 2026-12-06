#!/usr/bin/env node
// @ts-check
/**
 * Example 06 — Standalone durable matter: resume across process restarts.
 *
 * A real matter does not finish in one process. This example is a two-step CLI
 * that keeps its state in `examples/.out/06_standalone_durable_matter/`:
 *
 *   step 1  compare Amendment No. 2 with the original contract and save the chat
 *   step 2  after the process exits, reopen the SAME Codexis chat and write the
 *           board memo — no re-upload, no new chat
 *
 * The chat id lives in `state.json`, so `node examples/06_standalone_durable_matter.mjs`
 * run twice advances the matter. Run it a third time and it reports "complete".
 * `--reset` starts over; `--delete` cleans the Codexis chat and the state.
 *
 * This is the operational shape a host needs: a durable `CodexisChatStore`, an
 * explicit resume path, and artifacts that survive the process.
 *
 * Run: node examples/06_standalone_durable_matter.mjs
 *      node examples/06_standalone_durable_matter.mjs
 *      node examples/06_standalone_durable_matter.mjs --reset
 *      node examples/06_standalone_durable_matter.mjs --delete
 * Spends one Codexis credit per unfinished step (two for a full matter).
 */

import { existsSync, rmSync } from 'node:fs';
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
    writeJson,
    writeText,
    readJson,
    deleteChat,
    turnStats,
    log,
} from './_shared/example-utils.mjs';

const MATTER = Object.freeze({
    id: 'matter-2026-021',
    client: 'Novák & Partners',
    title: 'CloudWorks — Amendment No. 2',
    jurisdictions: ['CZ', 'EU'],
    steps: 2,
});

const CONTRACT = new URL('./fixtures/matter-2026-014/contract.md', import.meta.url);
const AMENDMENT = new URL('./fixtures/matter-2026-021/amendment-2.md', import.meta.url);

const STEP_PROMPTS = Object.freeze({
    1: [
        'Jsi český právník specializovaný na IT smlouvy.',
        'V příloze jsou (1) původní smlouva a (2) dodatek č. 2.',
        'Porovnej dodatek s původní smlouvou a vrať Markdown:',
        '## Změny (tabulka: Článek | Původní úprava | Nová úprava | Dopad)',
        '## Nová rizika',
        '## Doporučení pro klienta',
        '',
        'Cituj články; piš česky; max 500 slov; nic nedomýšlej.',
    ].join('\n'),
    2: [
        'Navazujeme na analýzu dodatku v tomto vlákně.',
        'Napiš interní board memo (max 400 slov):',
        '- doporučení podepsat / nepodepsat / podepsat s výhradami;',
        '- 3 podmínky, bez kterých nedoporučujeme podepsat;',
        '- kdo musí rozhodnout a do kdy (board 15. ledna 2027).',
        '',
        'Vycházej pouze z dokumentů a analýzy v tomto vlákně.',
    ].join('\n'),
});

const audit = createAudit({
    metaUrl: import.meta.url,
    title: 'Example 06 — Standalone durable matter',
    env: { matter: MATTER.id, steps: MATTER.steps },
});

/**
 * @typedef {Object} MatterState
 * @property {string} matter
 * @property {number} step
 * @property {string|null} chatId
 * @property {string|null} model
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {Array<{step: number, messageId: string, status: string, chars: number, citations: number, elapsedMs: number, at: string}>} turns
 */

async function main() {
    const flags = configureLogging();
    const setup = await connectCodexis({ audit, flags, jurisdictions: MATTER.jurisdictions });
    const { client } = setup;
    wireCodexisClient({ client });

    const matterDir = createStableOutputDir({ exampleId: audit.id, slug: MATTER.id });
    const stateFile = join(matterDir, 'state.json');
    const threadKey = `codexis:${MATTER.id}`;
    const store = createFileChatStore({ file: join(matterDir, 'chats.json') });

    /** @type {MatterState} */
    let state = /** @type {any} */ (readJson(stateFile)) ?? {
        matter: MATTER.id,
        step: 0,
        chatId: null,
        model: setup.model,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        turns: [],
    };
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
        state = { matter: MATTER.id, step: 0, chatId: null, model: setup.model, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), turns: [] };
    }
    state.turns = Array.isArray(state.turns) ? state.turns : [];
    state.step = Number(state.step) || 0;
    state.chatId = state.chatId ? String(state.chatId) : null;
    log.option({ name: 'state', value: stateFile, source: 'durable matter state' });
    log.option({ name: 'output dir', value: matterDir, source: 'examples/.out' });

    if (flags.reset) {
        log.condition({ label: 'reset', branch: 'yes', why: '--reset was passed' });
        if (state.chatId) await deleteChat({ client, chatId: state.chatId, label: 'reset chat' });
        state = {
            matter: MATTER.id,
            step: 0,
            chatId: null,
            model: setup.model,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            turns: [],
        };
        writeJson(stateFile, state);
    }

    if (state.chatId) {
        try {
            await client.chats.get(state.chatId);
        } catch {
            log.warn({ m: `Stored chat ${state.chatId} no longer exists; restarting the matter at step 0.` });
            state = { ...state, step: 0, chatId: null, turns: [] };
            writeJson(stateFile, state);
        }
    }

    if (state.step >= MATTER.steps) {
        audit.scenario({
            id: 'complete',
            title: `Matter ${MATTER.id} is already complete`,
            goal: 'Prove the durable state survived and the artifacts are present.',
            expect: 'state.step >= 2 and both step artifacts exist.',
            input: { stateFile },
        });
        audit.observe({ name: 'state.step', value: state.step });
        audit.observe({ name: 'state.chatId', value: state.chatId });
        audit.check({
            name: 'the matter is complete and both step artifacts exist',
            ok: state.step >= MATTER.steps
                && existsSync(join(matterDir, 'step-1-amendment-review.md'))
                && existsSync(join(matterDir, 'step-2-board-memo.md')),
            detail: `step=${state.step} · ${matterDir}`,
        });
        audit.end();
        log.success({ m: 'Nothing to do: the durable matter is complete. Use --reset to start over.' });
        if (flags.delete) {
            await deleteChat({ client, chatId: state.chatId, label: 'matter chat' });
            rmSync(stateFile, { force: true });
            rmSync(join(matterDir, 'chats.json'), { force: true });
            log.info({ m: 'Removed the chat id and the durable state (--delete).' });
        }
        return;
    }

    const step = state.step + 1;
    log.condition({ label: 'durable matter', branch: `step ${state.step} → ${step}`, why: `state=${stateFile}` });

    audit.scenario({
        id: `step-${step}`,
        title: step === 1 ? 'Step 1 — compare Amendment No. 2 with the original' : 'Step 2 — resume the chat and write the board memo',
        goal: step === 1
            ? 'Create the chat once, upload both documents, and save the cited comparison.'
            : 'Reopen the same Codexis chat and produce the board memo without re-uploading.',
        expect: step === 1
            ? 'A READ_ONLY chat is created and step-1 artifacts are written.'
            : 'The chat id equals the stored id, the turn completes, and step-2 artifacts are written.',
        fails: [
            { code: 'STATE_LOST', symptom: 'step 2 creates a new chat', hint: 'state.json must carry the chat id' },
            { code: 'ORPHAN_CHAT', symptom: 'the stored chat no longer exists', hint: 'the example resets to step 0 and logs why' },
            { code: 'EMPTY_ANSWER', symptom: 'a step completes without text', hint: 'inspect the prompt and the model' },
        ],
        input: { step, chatId: state.chatId, model: setup.model },
    });

    /** @type {import('../src/types.mjs').CodexisTurnResult} */
    let result;
    if (step === 1) {
        log.section({ t: 'Step 1 — upload once, create the chat' });
        const contract = await readFile(CONTRACT);
        const amendment = await readFile(AMENDMENT);
        const uploaded = [];
        for (const [fileName, bytes] of [['contract.md', contract], ['amendment-2.md', amendment]]) {
            const attachment = await client.attachments.upload({ file: bytes, fileName });
            uploaded.push({ fileName, id: attachment.id, size: attachment.size });
        }
        log.list({ title: 'uploaded once', items: uploaded.map((a) => `${a.fileName} · ${a.size}b · ${a.id}`) });

        const session = client.session()
            .withThreadId(threadKey)
            .withChatStore(store)
            .withTitle(`Matter ${MATTER.id} — ${MATTER.title}`)
            .withCapabilities('READ_ONLY')
            .withJurisdictions(/** @type {any} */ (setup.jurisdictions))
            .withModel(setup.model)
            .withAttachmentIds(uploaded.map((a) => a.id))
            .withTimeout(flags.timeoutMs ?? 240_000)
            .withMaxReconnects(2);
        const display = wireTurnDisplay({ session, audit });
        log.user({ m: log.truncate({ text: STEP_PROMPTS[1], n: 240 }) });
        result = await session.runDetailed({ initialInput: STEP_PROMPTS[1] });
        display.close();
        state.chatId = result.chatId;
        audit.observe({ name: 'step1.attachments', value: uploaded.map((a) => a.id) });
    } else {
        log.section({ t: 'Step 2 — reopen the stored chat, no re-upload' });
        if (!state.chatId) throw new Error('Step 2 needs a stored chatId; the durable state is inconsistent.');
        const session = client.session()
            .withChatId(state.chatId)
            .withTitle(`Matter ${MATTER.id} — ${MATTER.title}`)
            .withCapabilities('READ_ONLY')
            .withJurisdictions(/** @type {any} */ (setup.jurisdictions))
            .withModel(setup.model)
            .withTimeout(flags.timeoutMs ?? 240_000)
            .withMaxReconnects(2);
        const display = wireTurnDisplay({ session, audit });
        log.user({ m: log.truncate({ text: STEP_PROMPTS[2], n: 240 }) });
        result = await session.runDetailed({ initialInput: STEP_PROMPTS[2] });
        display.close();
    }

    const stats = turnStats(result);
    const answerFile = step === 1 ? 'step-1-amendment-review.md' : 'step-2-board-memo.md';
    writeText(join(matterDir, answerFile), result.citedMarkdown || result.text);
    writeJson(join(matterDir, `step-${step}.json`), {
        matter: MATTER,
        step,
        chatId: result.chatId,
        messageId: result.messageId,
        status: result.status,
        elapsedMs: result.elapsedMs,
        stats,
        citations: result.citations,
        parts: result.parts.map((part) => ({ type: part.type, partId: part.partId, toolName: part.toolName ?? null, state: part.state ?? null })),
    });

    state.step = step;
    state.chatId = result.chatId;
    state.model = setup.model;
    state.updatedAt = new Date().toISOString();
    state.turns.push({
        step,
        messageId: result.messageId,
        status: result.status,
        chars: stats.chars,
        citations: stats.citations,
        elapsedMs: stats.elapsedMs,
        at: new Date().toISOString(),
    });
    writeJson(stateFile, state);

    log.option({ name: `step ${step}`, value: `${result.status} · ${stats.chars} chars · ${stats.citations} citation(s) · ${stats.elapsedMs}ms`, source: 'runDetailed()' });
    log.list({ title: 'durable state', items: [`chatId=${state.chatId}`, `step=${state.step}/${MATTER.steps}`, `turns=${state.turns.length}`, `state=${stateFile}`] });

    const chat = await client.chats.get(result.chatId);
    audit.observe({ name: 'state.step', value: state.step });
    audit.observe({ name: 'state.chatId', value: state.chatId });
    audit.check({
        name: `step ${step} completed with text`,
        ok: result.status === 'completed' && String(result.citedMarkdown || result.text).trim().length > 200,
        detail: `${result.status} · ${stats.chars} chars`,
    });
    const stepText = String(result.citedMarkdown || result.text);
    const stepSemantics = step === 1
        ? /Změny/i.test(stepText) && /Nová rizika/i.test(stepText) && /(čl\.|článek)\s*\d/i.test(stepText)
        : /podepsat|nepodepsat/i.test(stepText) && /podmínk/i.test(stepText) && /15\.\s*ledna\s*2027/i.test(stepText);
    audit.check({
        name: step === 1 ? 'the amendment review has the requested sections' : 'the board memo has a recommendation, conditions and a deadline',
        ok: stepSemantics,
        detail: log.truncate({ text: stepText.replace(/\s+/g, ' '), n: 140 }),
        expected: step === 1
            ? 'Změny, Nová rizika, and article citations'
            : 'a sign/not-sign recommendation, conditions, and the 15 January 2027 board date',
        hint: 'a generic answer is not the deliverable the step prompt asked for',
    });
    audit.check({
        name: 'the durable state advanced',
        ok: state.step === step && state.chatId === result.chatId && existsSync(stateFile),
        detail: `step=${state.step} chat=${state.chatId}`,
    });
    audit.check({
        name: 'the chat stayed READ_ONLY',
        ok: chat.capabilities === 'READ_ONLY',
        detail: `capabilities=${chat.capabilities}`,
    });
    audit.check({
        name: `the step-${step} artifact exists`,
        ok: existsSync(join(matterDir, answerFile)),
        detail: join(matterDir, answerFile),
    });
    if (step === 2) {
        const first = /** @type {any} */ (readJson(join(matterDir, 'step-1.json')));
        audit.check({
            name: 'step 2 reused the chat created in step 1',
            ok: String(first?.chatId) === String(result.chatId),
            detail: `${first?.chatId} -> ${result.chatId}`,
            expected: 'the same chat id across the two process runs',
            hint: 'state.json carries the chat id; withChatId() reopens it',
        });
        audit.check({
            name: 'both durable artifacts exist',
            ok: existsSync(join(matterDir, 'step-1-amendment-review.md')) && existsSync(join(matterDir, 'step-2-board-memo.md')),
            detail: matterDir,
        });
    }

    audit.end();
    log.totals({
        entries: {
            matter: MATTER.id,
            step: `${state.step}/${MATTER.steps}`,
            chat: state.chatId ?? '(none)',
            artifacts: matterDir,
            remaining: Math.max(0, MATTER.steps - state.step),
        },
    });
    if (state.step < MATTER.steps) {
        log.info({ m: 'Run the same command again to advance the durable matter.' });
    } else {
        log.success({ m: 'Matter complete; the two process runs shared one Codexis chat.' });
    }

    if (flags.delete) {
        await deleteChat({ client, chatId: state.chatId, label: 'matter chat' });
        rmSync(stateFile, { force: true });
        rmSync(join(matterDir, 'chats.json'), { force: true });
        log.info({ m: 'Removed the chat id and the durable state (--delete).' });
    }
}

audit.run(main);
