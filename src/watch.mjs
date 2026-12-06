// @ts-check
/**
 * @file Message snapshot stream and result helpers.
 * @version 0.1.0
 */

import { request, requestStream } from './transport/request.mjs';
import { parseSse, toTextIterable, withIdleTimeout } from './transport/sse.mjs';

/** @typedef {import('./types.mjs').CodexisMessageSnapshot} CodexisMessageSnapshot */
/** @typedef {import('./types.mjs').CodexisPart} CodexisPart */
/** @typedef {import('./types.mjs').CodexisToolPart} CodexisToolPart */
/** @typedef {import('./types.mjs').CodexisTurnResult} CodexisTurnResult */
/** @typedef {import('./types.mjs').CodexisCitation} CodexisCitation */

/**
 * Streams parsed snapshots for one assistant message until the consumer stops.
 * The caller decides when `execution.state === 'idle'` is final.
 * @param {{client: import('./client.mjs').CodexisClient, chatId: string, messageId: string, signal?: AbortSignal|null, idleTimeoutMs?: number, streamTimeout?: {wrapStream?: Function}|null}} arg0
 * @returns {AsyncGenerator<CodexisMessageSnapshot, void, unknown>}
 */
export async function* iterateSnapshots({ client, chatId, messageId, signal = null, idleTimeoutMs = client.streamIdleTimeoutMs, streamTimeout = client.streamTimeout }) {
    const { response, cleanup } = await requestStream({
        client,
        method: 'GET',
        path: `/api/v2/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/events`,
        signal,
    });
    try {
        const text = toTextIterable(/** @type {ReadableStream<Uint8Array>} */ (response.body));
        const timed = streamTimeout && typeof streamTimeout.wrapStream === 'function'
            ? streamTimeout.wrapStream({ stream: text, signal })
            : withIdleTimeout(text, { timeoutMs: idleTimeoutMs, signal });
        for await (const frame of parseSse(timed)) {
            if (!frame.data || frame.data === '[DONE]') continue;
            let parsed;
            try {
                parsed = JSON.parse(frame.data);
            } catch {
                continue;
            }
            if (parsed && typeof parsed === 'object') yield /** @type {CodexisMessageSnapshot} */ (parsed);
        }
    } finally {
        cleanup();
    }
}

/**
 * Finds a pending `ask_question` part in a snapshot.
 * @param {CodexisMessageSnapshot|null|undefined} snapshot
 * @returns {CodexisToolPart|null}
 */
export function findPendingQuestion(snapshot) {
    const parts = snapshot?.message?.parts ?? [];
    for (const part of parts) {
        if (part.type !== 'tool') continue;
        const tool = /** @type {CodexisToolPart} */ (part);
        if (tool.state === 'PENDING' && tool.input && tool.input.type === 'ask_question') return tool;
    }
    return null;
}

/**
 * @param {CodexisPart[]} parts
 * @returns {CodexisCitation[]}
 */
export function flattenCitations(parts) {
    const seen = new Set();
    /** @type {CodexisCitation[]} */
    const out = [];
    for (const part of parts) {
        for (const citation of part.citations ?? []) {
            if (!citation || seen.has(citation.citationId)) continue;
            seen.add(citation.citationId);
            out.push(citation);
        }
    }
    return out;
}

/**
 * @param {CodexisPart[]} parts
 * @returns {{text: string, citedMarkdown: string}}
 */
export function textFromParts(parts) {
    const textParts = parts.filter((part) => part.type === 'text');
    return {
        text: textParts.map((part) => part.text ?? '').filter(Boolean).join('\n\n'),
        citedMarkdown: textParts.map((part) => part.citedMarkdown || part.text || '').filter(Boolean).join('\n\n'),
    };
}

/**
 * Fetches the final message; falls back to the last snapshot when the GET 404s.
 * @param {{client: import('./client.mjs').CodexisClient, chatId: string, messageId: string, fallback?: import('./types.mjs').CodexisMessage|null}} arg0
 * @returns {Promise<import('./types.mjs').CodexisMessage|null>}
 */
export async function fetchFinalMessage({ client, chatId, messageId, fallback = null }) {
    try {
        return await request({
            client,
            method: 'GET',
            path: `/api/v2/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`,
        });
    } catch (error) {
        if (/** @type {{status?: number}} */ (error).status === 404 && fallback) return fallback;
        throw error;
    }
}

/**
 * @param {{chatId: string, messageId: string, message: import('./types.mjs').CodexisMessage|null, startedAt: number}} arg0
 * @returns {CodexisTurnResult}
 */
export function buildTurnResult({ chatId, messageId, message, startedAt }) {
    const parts = message?.parts ?? [];
    const text = textFromParts(parts);
    return {
        chatId,
        messageId,
        status: /** @type {'completed'|'stopped'|'failed'} */ (message?.status === 'stopped' ? 'stopped' : (message?.status === 'completed' ? 'completed' : 'failed')),
        text: text.text,
        citedMarkdown: text.citedMarkdown,
        parts,
        citations: flattenCitations(parts),
        message,
        elapsedMs: Date.now() - startedAt,
    };
}
