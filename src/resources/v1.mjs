// @ts-check
/**
 * @file API v1 resources: chats, workspace files, attachments and catalogs.
 * @version 0.1.0
 *
 * API v2 is the canonical surface for new work. This module implements the v1
 * chat/file/attachment endpoints because some accounts and older integrations
 * still expose them, and because the v1 workspace is the only place a chat's
 * isolated files can be listed. Every method here maps to one v1 operationId;
 * `test/contract/spec.test.mjs` enforces that against the vendored spec.
 */

import { request, requestStream, toBlob, fileName } from '../transport/request.mjs';
import { parseSse, toTextIterable, withIdleTimeout } from '../transport/sse.mjs';
import { CodexisConfigurationError } from '../errors.mjs';

/** @typedef {import('../types.mjs').CodexisV1ChatRequest} CodexisV1ChatRequest */
/** @typedef {import('../types.mjs').CodexisV1ChatResponse} CodexisV1ChatResponse */
/** @typedef {import('../types.mjs').CodexisV1StreamEvent} CodexisV1StreamEvent */

/**
 * Encodes a workspace path for a v1 path parameter while keeping its slashes.
 * The spec expects the returned `path` value appended to the URL, including
 * its slash separators, so a leading slash is removed and each segment is
 * percent-encoded independently.
 * @param {string} path
 * @returns {string}
 */
export function encodeWorkspacePath(path) {
    const value = String(path ?? '').replace(/^\/+/, '');
    if (!value) throw new CodexisConfigurationError({ message: 'A workspace path is required.', option: 'path' });
    const segments = value.split('/');
    if (segments.some((segment) => segment === '.' || segment === '..')) {
        throw new CodexisConfigurationError({ message: 'A workspace path must not contain "." or ".." segments.', option: 'path' });
    }
    return segments.map((segment) => encodeURIComponent(segment)).join('/');
}

/**
 * Streams v1 chat events. The live server sends the named events `message`
 * and `completed`; the v1 spec only guarantees that the payload is the same
 * `ApiChatResponse` object the polling endpoint returns, so consumers must read
 * the JSON data and not depend on the event name.
 * @param {{client: import('../client.mjs').CodexisClient, path: string, query?: Record<string, string|number|boolean|undefined|null>|null, signal?: AbortSignal|null, idleTimeoutMs?: number}} arg0
 * @returns {AsyncGenerator<CodexisV1StreamEvent, void, unknown>}
 */
async function* iterateV1Events({ client, path, query = null, signal = null, idleTimeoutMs = client.streamIdleTimeoutMs }) {
    const { response, cleanup } = await requestStream({ client, method: 'GET', path, query, signal });
    try {
        const text = withIdleTimeout(toTextIterable(/** @type {ReadableStream<Uint8Array>} */ (response.body)), {
            timeoutMs: idleTimeoutMs,
            signal,
        });
        for await (const frame of parseSse(text)) {
            if (!frame.data || frame.data === '[DONE]') continue;
            let parsed;
            try {
                parsed = JSON.parse(frame.data);
            } catch {
                continue;
            }
            if (parsed && typeof parsed === 'object') {
                yield { event: frame.event ?? 'message', data: /** @type {CodexisV1ChatResponse} */ (parsed) };
            }
        }
    } finally {
        cleanup();
    }
}

/**
 * Removes keys whose value is `undefined`.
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

/**
 * @param {import('../client.mjs').CodexisClient} client
 */
export function createV1Resources(client) {
    return {
        v1: {
            models: {
                /** @param {{signal?: AbortSignal|null}} [options] @returns {Promise<import('../types.mjs').CodexisV1Model[]>} */
                list: (options = {}) => request({ client, method: 'GET', path: '/api/v1/models', signal: options.signal ?? null }),
            },
            jurisdictions: {
                /** @param {{signal?: AbortSignal|null}} [options] @returns {Promise<import('../types.mjs').CodexisV1JurisdictionOption[]>} */
                list: (options = {}) => request({ client, method: 'GET', path: '/api/v1/jurisdictions', signal: options.signal ?? null }),
            },
            skills: {
                /** @param {{signal?: AbortSignal|null}} [options] @returns {Promise<import('../types.mjs').CodexisV1Skill[]>} */
                list: (options = {}) => request({ client, method: 'GET', path: '/api/v1/skills', signal: options.signal ?? null }),
            },
            agents: {
                /** @param {{signal?: AbortSignal|null}} [options] @returns {Promise<import('../types.mjs').CodexisV1Agent[]>} */
                list: (options = {}) => request({ client, method: 'GET', path: '/api/v1/agents', signal: options.signal ?? null }),
            },

            chats: {
                /**
                 * @param {{offset?: number, limit?: number, signal?: AbortSignal|null}} [options]
                 * @returns {Promise<import('../types.mjs').CodexisV1ChatPage>}
                 */
                list: (options = {}) => request({
                    client,
                    method: 'GET',
                    path: '/api/v1/chats',
                    query: { offset: options.offset, limit: options.limit },
                    signal: options.signal ?? null,
                }),
                /**
                 * Creates a chat or continues one. v1 collapses both into
                 * `POST /chats` with an optional `chatId`.
                 * @param {CodexisV1ChatRequest} input
                 * @param {{signal?: AbortSignal|null}} [options]
                 * @returns {Promise<CodexisV1ChatResponse>}
                 */
                send: (input, options = {}) => request({
                    client,
                    method: 'POST',
                    path: '/api/v1/chats',
                    body: stripUndefined(input),
                    signal: options.signal ?? null,
                }),
                /** @param {string} chatId @param {{signal?: AbortSignal|null}} [options] @returns {Promise<import('../types.mjs').CodexisV1ChatDetail>} */
                get: (chatId, options = {}) => request({
                    client,
                    method: 'GET',
                    path: `/api/v1/chats/${encodeURIComponent(chatId)}`,
                    signal: options.signal ?? null,
                }),
                /** @param {string} chatId @param {{signal?: AbortSignal|null}} [options] @returns {Promise<null>} */
                delete: (chatId, options = {}) => request({
                    client,
                    method: 'DELETE',
                    path: `/api/v1/chats/${encodeURIComponent(chatId)}`,
                    signal: options.signal ?? null,
                }),
                /** @param {string} chatId @param {{signal?: AbortSignal|null}} [options] @returns {Promise<import('../types.mjs').CodexisV1ChatSummary>} */
                stop: (chatId, options = {}) => request({
                    client,
                    method: 'POST',
                    path: `/api/v1/chats/${encodeURIComponent(chatId)}/stop`,
                    signal: options.signal ?? null,
                }),
                /**
                 * @param {string} chatId
                 * @param {string} messageId
                 * @param {{signal?: AbortSignal|null}} [options]
                 * @returns {Promise<CodexisV1ChatResponse>}
                 */
                getMessage: (chatId, messageId, options = {}) => request({
                    client,
                    method: 'GET',
                    path: `/api/v1/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`,
                    signal: options.signal ?? null,
                }),
                /**
                 * Watches whatever the chat is answering. The stream stays open
                 * across turns, so a consumer must stop after the first
                 * `completed` event.
                 * @param {string} chatId
                 * @param {{signal?: AbortSignal|null, idleTimeoutMs?: number}} [options]
                 * @returns {AsyncGenerator<CodexisV1StreamEvent, void, unknown>}
                 */
                streamChat: (chatId, options = {}) => iterateV1Events({
                    client,
                    path: `/api/v1/chats/${encodeURIComponent(chatId)}/events`,
                    signal: options.signal ?? null,
                    idleTimeoutMs: options.idleTimeoutMs ?? client.streamIdleTimeoutMs,
                }),
                /**
                 * Watches one answer; the stream ends with the completed answer.
                 * @param {string} chatId
                 * @param {string} messageId
                 * @param {{signal?: AbortSignal|null, idleTimeoutMs?: number}} [options]
                 * @returns {AsyncGenerator<CodexisV1StreamEvent, void, unknown>}
                 */
                streamMessage: (chatId, messageId, options = {}) => iterateV1Events({
                    client,
                    path: `/api/v1/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/events`,
                    signal: options.signal ?? null,
                    idleTimeoutMs: options.idleTimeoutMs ?? client.streamIdleTimeoutMs,
                }),
            },

            files: {
                /**
                 * Lists the root of a chat's isolated workspace.
                 * @param {{chatId: string, signal?: AbortSignal|null}} input
                 * @returns {Promise<import('../types.mjs').CodexisV1DirectoryListing>}
                 */
                listHome: ({ chatId, signal = null }) => request({
                    client,
                    method: 'GET',
                    path: '/api/v1/directories',
                    query: { chatId },
                    signal,
                }),
                /**
                 * Lists one directory.
                 * @param {{chatId: string, path: string, signal?: AbortSignal|null}} input
                 * @returns {Promise<import('../types.mjs').CodexisV1DirectoryListing>}
                 */
                list: ({ chatId, path, signal = null }) => request({
                    client,
                    method: 'GET',
                    path: `/api/v1/directories/${encodeWorkspacePath(path)}`,
                    query: { chatId },
                    signal,
                }),
                /**
                 * Creates one directory; its parent must already exist.
                 * @param {{chatId: string, path: string, signal?: AbortSignal|null}} input
                 * @returns {Promise<{path: string}>}
                 */
                createDirectory: ({ chatId, path, signal = null }) => request({
                    client,
                    method: 'POST',
                    path: `/api/v1/directories/${encodeWorkspacePath(path)}`,
                    query: { chatId },
                    signal,
                }),
                /**
                 * Uploads one file into a chat's workspace.
                 * @param {{chatId: string, file: string|Buffer|Uint8Array|Blob, fileName?: string, destination?: string, signal?: AbortSignal|null}} input
                 * @returns {Promise<import('../types.mjs').CodexisV1File>}
                 */
                upload: async ({ chatId, file, fileName: explicitName, destination, signal = null }) => {
                    if (file === undefined || file === null) {
                        throw new CodexisConfigurationError({ message: 'v1.files.upload requires a file.', option: 'file' });
                    }
                    const blob = await toBlob({ value: file });
                    const name = explicitName ?? await fileName({ value: file });
                    const form = new FormData();
                    form.append('file', blob, name);
                    if (destination !== undefined) form.append('destination', destination);
                    return request({
                        client,
                        method: 'POST',
                        path: '/api/v1/files',
                        query: { chatId },
                        body: form,
                        signal,
                    });
                },
                /**
                 * Downloads one file. Returns a Buffer with a 50 MiB cap.
                 * @param {{chatId: string, path: string, signal?: AbortSignal|null}} input
                 * @returns {Promise<Buffer>}
                 */
                download: ({ chatId, path, signal = null }) => request({
                    client,
                    method: 'GET',
                    path: `/api/v1/files/${encodeWorkspacePath(path)}`,
                    query: { chatId },
                    responseType: 'buffer',
                    timeoutMs: 120_000,
                    maxBodyBytes: 50 * 1024 * 1024,
                    signal,
                }),
                /**
                 * Deletes one file or directory.
                 * @param {{chatId: string, path: string, recursive?: boolean, signal?: AbortSignal|null}} input
                 * @returns {Promise<null>}
                 */
                delete: ({ chatId, path, recursive = undefined, signal = null }) => request({
                    client,
                    method: 'DELETE',
                    path: `/api/v1/files/${encodeWorkspacePath(path)}`,
                    query: { chatId, recursive },
                    signal,
                }),
            },

            attachments: {
                /**
                 * Uploads one or more attachments to use in a later message.
                 * v1 accepts several files in one multipart request under the
                 * repeated field name `files`.
                 * @param {{files: Array<string|Buffer|Uint8Array|Blob>, fileNames?: string[], signal?: AbortSignal|null}} input
                 * @returns {Promise<import('../types.mjs').CodexisV1Attachment[]>}
                 */
                upload: async ({ files, fileNames = [], signal = null }) => {
                    if (!Array.isArray(files) || files.length === 0) {
                        throw new CodexisConfigurationError({ message: 'v1.attachments.upload requires at least one file.', option: 'files' });
                    }
                    const form = new FormData();
                    for (const [index, file] of files.entries()) {
                        const blob = await toBlob({ value: file });
                        const name = fileNames[index] ?? await fileName({ value: file });
                        form.append('files', blob, name);
                    }
                    return request({
                        client,
                        method: 'POST',
                        path: '/api/v1/attachments',
                        body: form,
                        signal,
                    });
                },
            },
        },
    };
}
