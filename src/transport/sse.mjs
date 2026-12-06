// @ts-check
/**
 * @file Server-sent-event reader.
 * @version 0.1.0
 *
 * Adapted from Merci SDK `lib/backends/transport/sse.mjs` (Apache-2.0), reduced
 * to the one wire the Codexis API uses: `data:` frames separated by a blank
 * line, with comments, CRLF and split UTF-8 tolerated. Every read is bounded by
 * `maxLineBytes`.
 */

import { CodexisTimeoutError } from '../errors.mjs';

/**
 * @typedef {Object} SseEvent
 * @property {string|null} event
 * @property {string} data
 */

/**
 * Turns a byte stream or async iterable into decoded text chunks.
 * @param {ReadableStream<Uint8Array|string>|AsyncIterable<Uint8Array|string>} stream
 * @returns {AsyncGenerator<string, void, unknown>}
 */
export async function* toTextIterable(stream) {
    const reader = /** @type {ReadableStream<Uint8Array|string>} */ (stream).getReader
        ? /** @type {ReadableStream<Uint8Array|string>} */ (stream).getReader()
        : null;
    const iterator = reader ? null : /** @type {AsyncIterable<Uint8Array|string>} */ (stream)[Symbol.asyncIterator]();
    const decoder = new TextDecoder();
    let usedDecoder = false;
    try {
        for (;;) {
            const { value, done } = reader ? await reader.read() : await /** @type {AsyncIterator<Uint8Array|string>} */ (iterator).next();
            if (done) {
                if (usedDecoder) {
                    const tail = decoder.decode();
                    if (tail) yield tail;
                }
                break;
            }
            if (typeof value === 'string') {
                yield value;
            } else if (value) {
                usedDecoder = true;
                const text = decoder.decode(value, { stream: true });
                if (text) yield text;
            }
        }
    } finally {
        if (reader) {
            try { await reader.cancel(); } catch { /* already gone */ }
            try { reader.releaseLock(); } catch { /* pending read */ }
        }
    }
}

/**
 * Splits text chunks into lines, handling `\n`, `\r\n` and bare `\r`.
 * @param {AsyncIterable<string>} text
 * @param {{maxLineBytes: number}} arg0
 * @returns {AsyncGenerator<string, void, unknown>}
 */
async function* iterateLines(text, { maxLineBytes }) {
    let buffer = '';
    let scanned = 0;
    for await (const chunk of text) {
        buffer += chunk;
        let start = 0;
        let i = scanned;
        for (; i < buffer.length; i += 1) {
            const ch = buffer[i];
            if (ch === '\n') {
                yield buffer.slice(start, i);
                start = i + 1;
                continue;
            }
            if (ch === '\r') {
                if (i + 1 >= buffer.length) break;
                yield buffer.slice(start, i);
                start = buffer[i + 1] === '\n' ? i + 2 : i + 1;
                i = start - 1;
            }
        }
        buffer = buffer.slice(start);
        scanned = Math.max(0, i - start);
        if (Buffer.byteLength(buffer, 'utf8') > maxLineBytes) {
            throw new Error(`SSE line exceeds the ${maxLineBytes}-byte limit.`);
        }
    }
    if (buffer.endsWith('\r')) buffer = buffer.slice(0, -1);
    if (buffer.length > 0) yield buffer;
}

/**
 * Parses SSE frames. `data:` lines in one frame are joined with `\n`.
 * @param {AsyncIterable<string>} text
 * @param {{maxLineBytes?: number}} [arg0]
 * @returns {AsyncGenerator<SseEvent, void, unknown>}
 */
export async function* parseSse(text, { maxLineBytes = 1024 * 1024 } = {}) {
    /** @type {string|null} */
    let event = null;
    /** @type {string[]} */
    let data = [];
    let hasData = false;
    for await (const line of iterateLines(text, { maxLineBytes })) {
        if (line === '') {
            if (hasData) {
                yield { event, data: data.join('\n') };
                event = null;
                data = [];
                hasData = false;
            }
            continue;
        }
        if (line.startsWith(':')) continue;
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') event = value;
        else if (field === 'data') {
            data.push(value);
            hasData = true;
        }
    }
    if (hasData) yield { event, data: data.join('\n') };
}

/**
 * Wraps an async iterable with an inactivity timer. Every chunk resets it.
 * @template T
 * @param {AsyncIterable<T>} iterable
 * @param {{timeoutMs: number, signal?: AbortSignal|null}} arg0
 * @returns {AsyncGenerator<T, void, unknown>}
 */
export async function* withIdleTimeout(iterable, { timeoutMs, signal = null }) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        yield* iterable;
        return;
    }
    const iterator = iterable[Symbol.asyncIterator]();
    for (;;) {
        if (signal?.aborted) throw signal.reason ?? new Error('Aborted');
        /** @type {NodeJS.Timeout|undefined} */
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => {
                reject(new CodexisTimeoutError({
                    message: `No SSE data for ${timeoutMs} ms.`,
                    timeoutMs,
                }));
            }, timeoutMs);
        });
        try {
            const next = await Promise.race([iterator.next(), timeout]);
            if (next.done) return;
            yield next.value;
        } catch (error) {
            await iterator.return?.();
            throw error;
        } finally {
            if (timer) clearTimeout(timer);
        }
    }
}
