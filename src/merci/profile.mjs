// @ts-check
/**
 * @file Merci code-agent subagent profile.
 * @version 0.1.0
 *
 * `createCodexisProfile` returns the plain object `withTaskAgents` accepts. It
 * has no Merci import: the host registers it, and the profile drives one
 * Codexis turn with the standalone client.
 */

import { CodexisConfigurationError, CodexisInteractionRequired } from '../errors.mjs';
import { formatResult, needsInputPayload, wrapUntrusted } from './format.mjs';

/** @typedef {import('../client.mjs').CodexisClient} CodexisClient */
/** @typedef {import('../types.mjs').CodexisChatStore} CodexisChatStore */
/** @typedef {import('../types.mjs').CodexisInteraction} CodexisInteraction */

const MERCI_OBJECTIVE_TAG = '[Global Objective]';
const MERCI_OBJECTIVE_AUTHORITY = 'Authoritative: deliver what this objective asks; do not substitute a different deliverable.';
const MERCI_PARENT_HISTORY_TAG = '[Parent conversation';

/**
 * Merci's `task` tool can prepend the lead's objective and parent conversation
 * to a code-agent brief. Codexis is a peer legal agent, so that framing is the
 * orchestrator's authority, not the specialist's. `handoff` prevents it by
 * default; this is the hard backstop when a lead overrides the handoff.
 * Fail-open on unknown framing: the handoff remains the primary boundary.
 * @param {string} prompt
 * @returns {string}
 */
function stripMerciFraming(prompt) {
    let text = String(prompt ?? '');
    const leading = text.trimStart();
    if (leading.startsWith(`${MERCI_OBJECTIVE_TAG}\n`)) {
        const noteAt = leading.indexOf(`\n${MERCI_OBJECTIVE_AUTHORITY}`);
        if (noteAt >= 0) text = leading.slice(noteAt + 1 + MERCI_OBJECTIVE_AUTHORITY.length);
    }
    const historyAt = text.indexOf(`\n\n${MERCI_PARENT_HISTORY_TAG}`);
    if (historyAt >= 0) text = text.slice(0, historyAt);
    return text.replace(/^\s*\n/, '').trimStart();
}

/**
 * @typedef {Object} CodexisProfileOptions
 * @property {CodexisClient} client
 * @property {string} [name]
 * @property {string} [description]
 * @property {import('../types.mjs').CodexisChatOptions} [chat]
 * @property {string|null} [chatId]
 * @property {'spawn'|'thread'|'none'} [reuse]
 * @property {((arg0: {session: unknown}) => string|null|undefined)|null} [chatKey]
 * @property {import('../types.mjs').CodexisChatStore|null} [chatStore]
 * @property {boolean} [stopOnAbort]
 * @property {'return'|'throw'|((interaction: CodexisInteraction) => Promise<Partial<import('../types.mjs').CodexisAnswer>|false|void>|Partial<import('../types.mjs').CodexisAnswer>|false|void)} [onInteraction]
 * @property {number} [busyWaitMs]
 * @property {number} [maxReconnects]
 * @property {((prompt: string) => string)|null} [transformPrompt]
 * @property {{goal?: 'clean'|'full'|'moderated', context?: 'clean'|'full'|'moderated'|'fork', tools?: 'inherit'|'none'}} [handoff]
 */

/**
 * @typedef {Object} CodexisTaskProfile
 * @property {string} name
 * @property {string} description
 * @property {(arg0: {prompt: string, signal?: AbortSignal|null, session?: unknown}) => Promise<{content: string}>} execute
 * @property {boolean} requiresAnswerTool
 * @property {{goal: 'clean'|'full'|'moderated', context: 'clean'|'full'|'moderated'|'fork', tools: 'inherit'|'none'}} handoff
 */

/**
 * Creates a Merci code-agent profile. Register it with
 * `withTaskAgents({ client, agents: [profile] })`.
 * @param {CodexisProfileOptions} options
 * @returns {CodexisTaskProfile}
 */
export function createCodexisProfile(options) {
    const {
        client,
        name = 'codexis',
        description = 'Czech, Slovak and EU legal research and document review via CODEXIS AI.',
        chat = {},
        chatId = null,
        reuse = 'spawn',
        chatKey = null,
        chatStore = null,
        stopOnAbort = true,
        onInteraction = 'return',
        busyWaitMs = 30_000,
        maxReconnects = 3,
        transformPrompt = null,
        handoff = null,
    } = options;
    if (!client) throw new CodexisConfigurationError({ message: 'createCodexisProfile requires a Codexis client.', option: 'client' });
    if (!['spawn', 'thread', 'none'].includes(reuse)) {
        throw new CodexisConfigurationError({ message: `Unknown reuse mode '${reuse}'.`, option: 'reuse' });
    }
    if (reuse === 'thread' && typeof chatKey !== 'function') {
        throw new CodexisConfigurationError({ message: "reuse: 'thread' requires chatKey({ session }).", option: 'chatKey' });
    }
    if (reuse === 'none' && !chatId) {
        throw new CodexisConfigurationError({ message: "reuse: 'none' requires chatId.", option: 'chatId' });
    }

    /** A profile-level fallback so `reuse: 'thread'` actually reuses within this profile. */
    const memory = new Map();
    const store = chatStore ?? {
        /** @param {string} key */
        get: (key) => memory.get(key),
        /** @param {string} key @param {string} value */
        set: (key, value) => { memory.set(key, value); },
    };

    return {
        name,
        description,
        requiresAnswerTool: onInteraction === 'return',
        /**
         * Codexis is a legal peer agent, not a Merci LLM subagent. The Merci
         * `task` tool otherwise prepends the lead's `[Global Objective]` (and
         * parent conversation) to the prompt. That objective contains the
         * lead's own instructions ("call task twice", "write the memo"), which
         * the specialist then follows as its authoritative goal. A clean
         * handoff keeps the lead's framing out; the explicit delegation fields
         * (subtask objective, context, format, constraints) still arrive. See
         * docs/ARCHITECTURE.md §6.2 and docs/INTEROP-HARDENING.md.
         */
        handoff: {
            goal: handoff?.goal ?? 'clean',
            context: handoff?.context ?? 'clean',
            tools: handoff?.tools ?? 'inherit',
        },
        /**
         * @param {{prompt: string, signal?: AbortSignal|null, session?: unknown}} arg0
         * @returns {Promise<{content: string}>}
         */
        async execute({ prompt, signal = null, session = undefined }) {
            const codexisSession = client.session()
                .withChat(chat)
                .withSignal(signal)
                .withStopOnAbort(stopOnAbort)
                .withBusyWait(busyWaitMs)
                .withMaxReconnects(maxReconnects);
            if (transformPrompt) codexisSession.withPromptTransform(transformPrompt);
            if (typeof onInteraction === 'function') codexisSession.withOnInteraction(onInteraction);

            if (chatId) {
                codexisSession.withChatId(chatId);
            } else if (reuse === 'thread') {
                const key = chatKey?.({ session });
                if (!key) throw new CodexisConfigurationError({ message: 'chatKey returned no key for this session.', option: 'chatKey' });
                codexisSession.withThreadId(String(key));
                codexisSession.withChatStore(store);
            }

            try {
                const result = await codexisSession.runDetailed({ initialInput: stripMerciFraming(prompt) });
                return { content: wrapUntrusted(formatResult(result)) };
            } catch (error) {
                if (error instanceof CodexisInteractionRequired) {
                    if (onInteraction === 'throw') throw error;
                    return { content: needsInputPayload(error) };
                }
                throw error;
            }
        },
    };
}
