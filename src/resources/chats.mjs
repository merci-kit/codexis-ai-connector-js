// @ts-check
/**
 * @file Chat, message and interaction resources.
 * @version 0.1.0
 */

import { request } from '../transport/request.mjs';
import { iterateSnapshots } from '../watch.mjs';

/** @typedef {import('../types.mjs').CodexisChat} CodexisChat */
/** @typedef {import('../types.mjs').CodexisMessage} CodexisMessage */
/** @typedef {import('../types.mjs').CodexisMessageSnapshot} CodexisMessageSnapshot */
/** @typedef {import('../types.mjs').CodexisReceipt} CodexisReceipt */
/** @typedef {import('../types.mjs').CodexisInteraction} CodexisInteraction */
/** @typedef {import('../types.mjs').CodexisAnswer} CodexisAnswer */

/**
 * @param {import('../client.mjs').CodexisClient} client
 */
export function createChatResources(client) {
    return {
        chats: {
            /**
             * @param {{title?: string|null, model?: string|null, fields?: Record<string, string>|null, agentId?: string|null, capabilities?: import('../types.mjs').CodexisCapability|null, jurisdictions?: import('../types.mjs').CodexisJurisdiction[]|null, webSearchEnabled?: boolean|null, projectId?: string|null, projectFilesAccess?: string|null}} [input]
             * @param {{signal?: AbortSignal|null}} [options]
             * @returns {Promise<CodexisChat>}
             */
            create: (input = {}, options = {}) => request({
                client,
                method: 'POST',
                path: '/api/v2/chats',
                body: stripUndefined(input),
                signal: options.signal ?? null,
            }),
            /** @param {string} chatId @param {{signal?: AbortSignal|null}} [options] @returns {Promise<CodexisChat>} */
            get: (chatId, options = {}) => request({ client, method: 'GET', path: `/api/v2/chats/${encodeURIComponent(chatId)}`, signal: options.signal ?? null }),
            /**
             * @param {string} chatId
             * @param {{title?: string|null, pinned?: boolean|null, capabilities?: import('../types.mjs').CodexisCapability|null}} input
             * @param {{signal?: AbortSignal|null}} [options]
             * @returns {Promise<CodexisChat>}
             */
            update: (chatId, input, options = {}) => request({
                client,
                method: 'PATCH',
                path: `/api/v2/chats/${encodeURIComponent(chatId)}`,
                body: stripUndefined(input),
                signal: options.signal ?? null,
            }),
            /** @param {string} chatId @param {{signal?: AbortSignal|null}} [options] @returns {Promise<null>} */
            delete: (chatId, options = {}) => request({ client, method: 'DELETE', path: `/api/v2/chats/${encodeURIComponent(chatId)}`, signal: options.signal ?? null }),
            /**
             * @param {{limit?: number, cursor?: string|null, search?: string|null, projectId?: string|null, agentId?: string|null, pinned?: boolean|null, signal?: AbortSignal|null}} [options]
             * @returns {Promise<{items: CodexisChat[], nextCursor: string|null}>}
             */
            list: (options = {}) => request({
                client,
                method: 'GET',
                path: '/api/v2/chats',
                query: {
                    limit: options.limit,
                    cursor: options.cursor,
                    search: options.search,
                    projectId: options.projectId,
                    agentId: options.agentId,
                    pinned: options.pinned,
                },
                signal: options.signal ?? null,
            }),
            /**
             * @param {string} chatId
             * @param {{message?: string, attachmentIds?: string[], skillIds?: string[], agentIds?: string[], maxTurns?: number, compactionThresholdPercent?: number, intent?: 'CHAT'|'CREATE_AGENT'|'CREATE_AUTOMATION'}} input
             * @param {{signal?: AbortSignal|null}} [options]
             * @returns {Promise<CodexisReceipt>}
             */
            send: (chatId, input, options = {}) => request({
                client,
                method: 'POST',
                path: `/api/v2/chats/${encodeURIComponent(chatId)}/messages`,
                body: stripUndefined(input),
                signal: options.signal ?? null,
            }),
            /** @param {string} chatId @param {string} messageId @param {{signal?: AbortSignal|null}} [options] @returns {Promise<unknown>} */
            stop: (chatId, messageId, options = {}) => request({
                client,
                method: 'POST',
                path: `/api/v2/chats/${encodeURIComponent(chatId)}/stop`,
                body: { messageId },
                signal: options.signal ?? null,
            }),
        },

        messages: {
            /** @param {string} chatId @param {string} messageId @param {{signal?: AbortSignal|null}} [options] @returns {Promise<CodexisMessage>} */
            get: (chatId, messageId, options = {}) => request({
                client,
                method: 'GET',
                path: `/api/v2/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`,
                signal: options.signal ?? null,
            }),
            /**
             * @param {string} chatId
             * @param {{limit?: number, cursor?: string|null, signal?: AbortSignal|null}} [options]
             * @returns {Promise<{items: CodexisMessage[], nextCursor: string|null}>}
             */
            list: (chatId, options = {}) => request({
                client,
                method: 'GET',
                path: `/api/v2/chats/${encodeURIComponent(chatId)}/messages`,
                query: { limit: options.limit, cursor: options.cursor },
                signal: options.signal ?? null,
            }),
            /** @param {string} chatId @param {string} messageId @param {{signal?: AbortSignal|null}} [options] @returns {Promise<CodexisMessageSnapshot>} */
            status: (chatId, messageId, options = {}) => request({
                client,
                method: 'GET',
                path: `/api/v2/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/status`,
                signal: options.signal ?? null,
            }),
            /**
             * @param {string} chatId
             * @param {string} messageId
             * @param {{signal?: AbortSignal|null, idleTimeoutMs?: number}} [options]
             * @returns {AsyncGenerator<CodexisMessageSnapshot, void, unknown>}
             */
            watch: (chatId, messageId, options = {}) => iterateSnapshots({
                client,
                chatId,
                messageId,
                signal: options.signal ?? null,
                idleTimeoutMs: options.idleTimeoutMs ?? client.streamIdleTimeoutMs,
            }),
        },

        interactions: {
            /**
             * @param {string} chatId
             * @param {string} messageId
             * @param {{limit?: number, cursor?: string|null, kind?: 'question', signal?: AbortSignal|null}} [options]
             * @returns {Promise<{items: CodexisInteraction[], nextCursor: string|null}>}
             */
            list: (chatId, messageId, options = {}) => request({
                client,
                method: 'GET',
                path: `/api/v2/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/interactions`,
                query: { limit: options.limit, cursor: options.cursor, kind: options.kind },
                signal: options.signal ?? null,
            }),
            /** @param {string} chatId @param {string} messageId @param {string} toolCallId @param {{signal?: AbortSignal|null}} [options] @returns {Promise<CodexisInteraction>} */
            get: (chatId, messageId, toolCallId, options = {}) => request({
                client,
                method: 'GET',
                path: `/api/v2/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/interactions/${encodeURIComponent(toolCallId)}`,
                signal: options.signal ?? null,
            }),
            /**
             * @param {string} chatId
             * @param {string} messageId
             * @param {string} toolCallId
             * @param {CodexisAnswer} answer
             * @param {{signal?: AbortSignal|null}} [options]
             * @returns {Promise<{chatId: string, messageId: string, toolCallId: string}>}
             */
            answer: (chatId, messageId, toolCallId, answer, options = {}) => request({
                client,
                method: 'POST',
                path: `/api/v2/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/interactions/${encodeURIComponent(toolCallId)}/answer`,
                body: answer,
                signal: options.signal ?? null,
            }),
        },
    };
}

/**
 * Removes keys whose value is `undefined`; `null` is meaningful in PATCH bodies.
 * @param {Record<string, unknown>} value
 * @returns {Record<string, unknown>}
 */
function stripUndefined(value) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [key, item] of Object.entries(value)) {
        if (item !== undefined) out[key] = item;
    }
    return out;
}
