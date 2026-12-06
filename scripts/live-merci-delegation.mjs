#!/usr/bin/env node
// @ts-check
/**
 * Live Merci delegation check.
 *
 * A real Merci lead model is asked to call the real `task` tool, whose roster
 * contains `createCodexisProfile`. The child turn is a real READ_ONLY Codexis
 * chat. The chat is deleted afterwards.
 *
 * This spends both Merci provider credits and Codexis credits.
 * Run: node scripts/live-merci-delegation.mjs
 */

import { EVENTS, getDefaultModel, initializeClient, loadCredentials, resolveProvider, withTaskAgents } from '../../merci-sdk 7.0.0/lib/index.mjs';
import { initializeCodexisClient } from '../src/index.mjs';
import { createCodexisProfile } from '../src/merci/index.mjs';
import { loadCodexisEnv, loadMerciEnv } from './load-env.mjs';

loadCodexisEnv();
loadMerciEnv();

const provider = resolveProvider();
const { client: merci } = await initializeClient({ provider, options: loadCredentials({ provider }) });
const { client: codexis } = await initializeCodexisClient({ apiKey: process.env.CODEXISAI_API_KEY });

/** @type {Map<string, string>} */
const chats = new Map();
const threadKey = 'live-merci-delegation';
const profile = createCodexisProfile({
    client: codexis,
    reuse: 'thread',
    chatKey: () => threadKey,
    chatStore: {
        get: (key) => chats.get(key),
        set: (key, chatId) => { chats.set(key, chatId); },
        delete: (key) => { chats.delete(key); },
    },
});

withTaskAgents({ client: merci, agents: [profile] });

/** @type {string[]} */
const taskEvents = [];
/** @type {string[]} */
const toolCalls = [];
for (const name of [EVENTS.TASK.START, EVENTS.TASK.FINISH, EVENTS.TASK.ERROR]) {
    merci.on(name, (/** @type {any} */ event) => taskEvents.push(`${name}:${event?.subagent_type ?? '?'}`));
}

const model = getDefaultModel({ provider });
const lead = merci.session(model)
    .withSystemMessage('You coordinate specialists. You must delegate to the codexis subagent with the task tool; do not answer the legal question yourself.');

let answer = '';
let failure = null;
try {
    answer = String(await lead.run({
        initialInput: [
            'Call the task tool exactly once with subagent_type "codexis" and this prompt:',
            '"Vysvětli jednou větou, co je výpovědní doba podle českého zákoníku práce. Uveď jeden zdroj."',
            'Then reply with only the subagent answer.',
        ].join(' '),
        options: {
            maxIterations: 8,
            onEvent: (/** @type {any} */ event) => {
                if (event?.type === 'tool_call_start') toolCalls.push(String(event.name));
            },
        },
    }));

    const started = taskEvents.some((name) => name.startsWith(`${EVENTS.TASK.START}:`));
    const finished = taskEvents.some((name) => name.startsWith(`${EVENTS.TASK.FINISH}:`));
    const taskCalled = toolCalls.includes('task');
    const chatId = chats.get(threadKey);
    const chat = chatId ? await codexis.chats.get(chatId) : null;

    console.log(`merci: provider=${provider} model=${model}`);
    console.log(`merci: task tool calls=${taskCalled} (${toolCalls.join(', ') || 'none'})`);
    console.log(`merci: task events=${taskEvents.join(' | ') || 'none'}`);
    console.log(`codexis: chat=${chatId ?? 'not created'} capabilities=${chat?.capabilities ?? 'unknown'}`);
    console.log(`answer: ${answer.slice(0, 500)}`);

    if (!taskCalled || !started || !finished) {
        failure = 'the live lead model did not complete one task delegation';
    } else if (chat?.capabilities !== 'READ_ONLY') {
        failure = `the Codexis child was not READ_ONLY (${chat?.capabilities ?? 'missing'})`;
    } else if (!answer.includes('§') && !answer.includes('paragraf')) {
        failure = 'the lead answer did not contain the expected cited legal reference';
    } else if (!answer.trim()) {
        failure = 'the lead returned an empty answer';
    } else {
        console.log('merci: live delegation through the task tool OK');
    }
} catch (error) {
    failure = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    console.error(`merci: live delegation failed: ${failure}`);
} finally {
    const chatId = chats.get(threadKey);
    if (chatId) {
        try {
            await codexis.chats.delete(chatId);
            console.log(`cleanup: deleted Codexis chat ${chatId}`);
        } catch (error) {
            console.error(`cleanup: could not delete Codexis chat ${chatId}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}

if (failure) process.exitCode = 1;
