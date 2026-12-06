// @ts-check
/**
 * @file HTTP request pipeline for the Codexis client.
 * @version 0.1.0
 *
 * One place knows `X-Api-Key`, JSON/multipart/binary, `application/problem+json`,
 * timeouts and the GET-only retry policy. Sends are deliberately not retried.
 */

import { CodexisAbortError, CodexisApiError, CodexisConfigurationError, CodexisTimeoutError, CodexisTransportError } from '../errors.mjs';
import { CODEXIS_EVENTS } from '../events.mjs';
import { buildHeaders } from './headers.mjs';
import { buildUrl } from './url.mjs';
import { readBodyBufferCappedResult, readBodyTextCappedResult } from './body.mjs';
import { redactUrl, scrubSecrets } from './redact.mjs';

const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const DEFAULT_MAX_BODY_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_ERROR_BODY_BYTES = 64 * 1024;

/**
 * @param {{ms: number, signal?: AbortSignal|null}} arg0
 * @returns {Promise<void>}
 */
export async function sleep({ ms, signal = null }) {
    if (ms <= 0) return;
    /** @type {Promise<void>} */
    const wait = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            cleanup();
            resolve();
        }, ms);
        const onAbort = () => {
            cleanup();
            reject(signal?.reason ?? new CodexisAbortError());
        };
        const cleanup = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
    await wait;
}

/**
 * @param {{response: Response}} arg0
 * @returns {number}
 */
function retryAfterMs({ response }) {
    const header = response.headers.get('retry-after');
    if (!header) return 0;
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, Math.min(date - Date.now(), 30_000));
    return 0;
}

/**
 * @param {{attempt: number}} arg0
 * @returns {number}
 */
function backoffMs({ attempt }) {
    const base = Math.min(250 * 2 ** (attempt - 1), 8_000);
    return base + Math.floor(Math.random() * 100);
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Builds a typed API error from a non-2xx response.
 * @param {{response: Response, text: string, method: string, url: string}} arg0
 * @returns {CodexisApiError}
 */
function apiError({ response, text, method, url }) {
    /** @type {Record<string, unknown>} */
    let problem = {};
    if (text) {
        try {
            const parsed = JSON.parse(text);
            if (isRecord(parsed)) problem = parsed;
        } catch {
            problem = { message: text };
        }
    }
    const code = typeof problem.code === 'string'
        ? problem.code
        : (typeof problem.type === 'string' ? problem.type : `HTTP_${response.status}`);
    const detail = typeof problem.detail === 'string'
        ? problem.detail
        : (typeof problem.message === 'string' ? problem.message : null);
    const requestId = typeof problem.requestId === 'string' ? problem.requestId : null;
    const retryable = RETRYABLE_STATUSES.has(response.status);
    return new CodexisApiError({
        message: scrubSecrets(`${method} ${redactUrl(url)} -> ${response.status}${code ? ` ${code}` : ''}${detail ? `: ${detail}` : ''}`),
        status: response.status,
        code,
        requestId,
        detail: detail ? scrubSecrets(detail) : null,
        problem,
        method,
        url: redactUrl(url),
        retryable,
    });
}

/**
 * @param {{response: Response, maxBytes?: number}} arg0
 * @returns {Promise<string>}
 */
async function readText({ response, maxBytes = DEFAULT_MAX_ERROR_BODY_BYTES }) {
    return (await readBodyTextCappedResult({ response, maxBytes })).text;
}

/**
 * @param {unknown} error
 * @param {AbortSignal} signal
 * @returns {boolean}
 */
function isAbort(error, signal) {
    if (signal.aborted) return true;
    return typeof error === 'object' && error !== null && /** @type {{name?: unknown}} */ (error).name === 'AbortError';
}

/**
 * Combines the caller signal with a per-request deadline.
 * @param {{signal?: AbortSignal|null, timeoutMs: number}} arg0
 * @returns {{signal: AbortSignal, cleanup: () => void}}
 */
function deadlineSignal({ signal = null, timeoutMs }) {
    const controller = new AbortController();
    /** @type {NodeJS.Timeout|undefined} */
    let timer;
    const onAbort = () => controller.abort(signal?.reason ?? new CodexisAbortError());
    if (signal) {
        if (signal.aborted) controller.abort(signal.reason ?? new CodexisAbortError());
        else signal.addEventListener('abort', onAbort, { once: true });
    }
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => controller.abort(new CodexisTimeoutError({ message: `Request timed out after ${timeoutMs} ms.`, timeoutMs })), timeoutMs);
    }
    return {
        signal: controller.signal,
        cleanup: () => {
            if (timer) clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
        },
    };
}

/**
 * @typedef {Object} RequestOptions
 * @property {import('../client.mjs').CodexisClient} client
 * @property {string} method
 * @property {string} path
 * @property {Record<string, string|number|boolean|undefined|null>|null} [query]
 * @property {unknown} [body]
 * @property {Record<string, string|undefined|null>|null} [headers]
 * @property {AbortSignal|null} [signal]
 * @property {number} [timeoutMs]
 * @property {number} [maxAttempts]
 * @property {boolean} [idempotent]
 * @property {'json'|'text'|'buffer'} [responseType]
 * @property {number} [maxBodyBytes]
 */

/**
 * Executes a JSON/text/buffer request with GET-only retry.
 * @param {RequestOptions} options
 * @returns {Promise<any>}
 */
export async function request(options) {
    const {
        client,
        method,
        path,
        query = null,
        body = undefined,
        headers = null,
        signal = null,
        timeoutMs = client.timeoutMs,
        maxAttempts = client.maxAttempts,
        idempotent = method === 'GET' || method === 'HEAD',
        responseType = 'json',
        maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
    } = options;

    const url = buildUrl({ baseUrl: client.baseUrl, path, query });
    const isMultipart = typeof FormData !== 'undefined' && body instanceof FormData;
    const isRaw = typeof body === 'string' || body instanceof Uint8Array || body instanceof ArrayBuffer || isMultipart;
    const payload = body === undefined || body === null
        ? undefined
        : (isRaw ? body : JSON.stringify(body));

    for (let attempt = 1; attempt <= Math.max(1, maxAttempts); attempt += 1) {
        const deadline = deadlineSignal({ signal, timeoutMs });
        const startedAt = Date.now();
        client.emitEvent(CODEXIS_EVENTS.CLIENT.API_REQUEST, {
            method,
            url: redactUrl(url),
            attempt,
        });
        try {
            const response = await client.fetchImpl(url, {
                method,
                headers: buildHeaders({
                    apiKey: client.apiKey,
                    json: !isMultipart && payload !== undefined,
                    accept: responseType === 'json' ? 'application/json' : '*/*',
                    userAgent: client.userAgent,
                    headers,
                }),
                body: payload,
                signal: deadline.signal,
            });
            const durationMs = Date.now() - startedAt;
            client.emitEvent(CODEXIS_EVENTS.CLIENT.API_RESPONSE, {
                method,
                url: redactUrl(url),
                status: response.status,
                ok: response.ok,
                durationMs,
                attempt,
            });
            if (!response.ok) {
                const text = await readText({ response });
                const error = apiError({ response, text, method, url });
                if (idempotent && error.retryable && attempt < maxAttempts) {
                    const delay = retryAfterMs({ response }) || backoffMs({ attempt });
                    client.emitEvent(CODEXIS_EVENTS.CLIENT.API_RETRY, {
                        method,
                        url: redactUrl(url),
                        status: response.status,
                        attempt,
                        nextDelayMs: delay,
                    });
                    await sleep({ ms: delay, signal });
                    continue;
                }
                throw error;
            }
            if (response.status === 204) return null;
            if (responseType === 'buffer') {
                const result = await readBodyBufferCappedResult({ response, maxBytes: maxBodyBytes });
                if (result.truncated) {
                    throw new CodexisTransportError({ message: `Binary response exceeds ${maxBodyBytes} bytes.` });
                }
                return result.buffer;
            }
            if (responseType === 'text') return await response.text();
            const text = await readText({ response, maxBytes: maxBodyBytes });
            if (!text) return null;
            const mediaType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
            if (mediaType.includes('json') || mediaType.endsWith('+json')) {
                try {
                    return JSON.parse(text);
                } catch (error) {
                    throw new CodexisTransportError({ message: `Malformed JSON from ${method} ${redactUrl(url)}.`, cause: error });
                }
            }
            return text;
        } catch (error) {
            if (error instanceof CodexisApiError) throw error;
            if (isAbort(error, deadline.signal)) {
                const reason = deadline.signal.reason;
                if (reason instanceof CodexisTimeoutError) throw reason;
                throw new CodexisAbortError({ reason });
            }
            if (idempotent && attempt < maxAttempts) {
                const delay = backoffMs({ attempt });
                client.emitEvent(CODEXIS_EVENTS.CLIENT.API_RETRY, {
                    method,
                    url: redactUrl(url),
                    attempt,
                    nextDelayMs: delay,
                    error: error instanceof Error ? error.message : String(error),
                });
                await sleep({ ms: delay, signal });
                continue;
            }
            throw new CodexisTransportError({
                message: `${method} ${redactUrl(url)} failed: ${error instanceof Error ? error.message : String(error)}`,
                cause: error,
            });
        } finally {
            deadline.cleanup();
        }
    }
    throw new CodexisTransportError({ message: `${method} ${redactUrl(url)} exhausted retries.` });
}

/**
 * Opens a streaming response. The deadline covers only the wait for headers;
 * the caller owns the body and must call `cleanup` when done.
 * @param {{client: import('../client.mjs').CodexisClient, method: string, path: string, query?: Record<string, string|number|boolean|undefined|null>|null, body?: unknown, headers?: Record<string, string|undefined|null>|null, signal?: AbortSignal|null, timeoutMs?: number}} options
 * @returns {Promise<{response: Response, cleanup: () => void}>}
 */
export async function requestStream(options) {
    const { client, method, path, query = null, body = undefined, headers = null, signal = null, timeoutMs = client.timeoutMs } = options;
    const url = buildUrl({ baseUrl: client.baseUrl, path, query });
    const controller = new AbortController();
    /** @type {NodeJS.Timeout|undefined} */
    let timer;
    const onAbort = () => controller.abort(signal?.reason ?? new CodexisAbortError());
    if (signal) {
        if (signal.aborted) controller.abort(signal.reason ?? new CodexisAbortError());
        else signal.addEventListener('abort', onAbort, { once: true });
    }
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => controller.abort(new CodexisTimeoutError({ message: `Stream headers timed out after ${timeoutMs} ms.`, timeoutMs })), timeoutMs);
    }
    try {
        client.emitEvent(CODEXIS_EVENTS.CLIENT.API_REQUEST, { method, url: redactUrl(url), stream: true });
        const response = await client.fetchImpl(url, {
            method,
            headers: buildHeaders({
                apiKey: client.apiKey,
                json: false,
                accept: 'text/event-stream',
                userAgent: client.userAgent,
                headers,
            }),
            body: body === undefined || body === null ? undefined : JSON.stringify(body),
            signal: controller.signal,
        });
        if (timer) {
            clearTimeout(timer);
            timer = undefined;
        }
        client.emitEvent(CODEXIS_EVENTS.CLIENT.API_RESPONSE, {
            method,
            url: redactUrl(url),
            status: response.status,
            ok: response.ok,
            stream: true,
        });
        if (!response.ok) {
            const text = await readText({ response });
            throw apiError({ response, text, method, url });
        }
        return {
            response,
            cleanup: () => {
                if (timer) clearTimeout(timer);
                signal?.removeEventListener('abort', onAbort);
                controller.abort();
            },
        };
    } catch (error) {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (error instanceof CodexisApiError) throw error;
        if (isAbort(error, controller.signal)) {
            const reason = controller.signal.reason;
            if (reason instanceof CodexisTimeoutError) throw reason;
            throw new CodexisAbortError({ reason });
        }
        throw new CodexisTransportError({
            message: `${method} ${redactUrl(url)} failed: ${error instanceof Error ? error.message : String(error)}`,
            cause: error,
        });
    }
}

/**
 * @param {{value: unknown}} arg0
 * @returns {Promise<Blob>}
 */
export async function toBlob({ value }) {
    if (typeof Blob !== 'undefined' && value instanceof Blob) return value;
    if (Buffer.isBuffer(value)) return new Blob([value]);
    if (value instanceof Uint8Array) return new Blob([value]);
    if (typeof value === 'string') {
        const fs = await import('node:fs/promises');
        const data = await fs.readFile(value);
        return new Blob([data], { type: 'application/octet-stream' });
    }
    throw new CodexisConfigurationError({ message: 'Attachment must be a path, Buffer, Uint8Array or Blob.' });
}

/**
 * @param {{value: unknown}} arg0
 * @returns {Promise<string>}
 */
export async function fileName({ value }) {
    if (typeof value === 'string') {
        const { basename } = await import('node:path');
        return basename(value);
    }
    if (typeof File !== 'undefined' && value instanceof File) return value.name;
    return 'attachment.bin';
}
