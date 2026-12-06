// @ts-check
/**
 * @file The Codexis client.
 * @version 0.1.0
 *
 * Standalone, zero-runtime-dependency client for the CODEXIS AI Agent API.
 * It is deliberately not a Merci provider: Codexis is a peer agent, not an LLM.
 * The client exposes resources plus a Merci-shaped fluent session builder.
 */

import { CodexisConfigurationError } from './errors.mjs';
import { CODEXIS_EVENTS, CodexisEmitter, stampCodexisEvent } from './events.mjs';
import { normalizeBaseUrl } from './transport/url.mjs';
import { createCatalogResources } from './resources/catalog.mjs';
import { createChatResources } from './resources/chats.mjs';
import { createAttachmentResources } from './resources/attachments.mjs';
import { createAdminResources } from './resources/admin.mjs';
import { createVmResources } from './resources/vm.mjs';
import { createV1Resources } from './resources/v1.mjs';
import { CodexisSession } from './session.mjs';

export const VERSION = '0.1.0';

/**
 * @typedef {Object} CodexisClientOptions
 * @property {string} [apiKey] - Defaults to `CODEXISAI_API_KEY`, then `CODEXIS_API_KEY`.
 * @property {string} [baseUrl] - Origin only; default `https://vm.codexis.ai`.
 * @property {typeof fetch} [fetch] - Injectable fetch for tests.
 * @property {number} [timeoutMs] - Per-request deadline; default 60 s.
 * @property {string} [userAgent]
 * @property {number} [maxAttempts] - GET retry attempts; default 3.
 * @property {number} [streamIdleTimeoutMs] - SSE inactivity timeout; default 120 s.
 * @property {{wrapStream?: Function}|null} [streamTimeout] - Optional Merci `InactivityTimeoutPolicy`.
 * @property {CodexisEmitter|import('node:events').EventEmitter|null} [emitter] - Optional emitter with `on`/`emit`.
 * @property {((event: import('./events.mjs').CodexisEvent) => void)|null} [onEvent] - In-process event hook; stream events can carry answer text. Do not log raw.
 * @property {Record<string, string|undefined|null>|null} [headers] - Extra request headers.
 */

/**
 * The Codexis client.
 */
export class CodexisClient {
    /** @type {string} */
    apiKey;
    /** @type {string} */
    baseUrl;
    /** @type {typeof fetch} */
    fetchImpl;
    /** @type {number} */
    timeoutMs;
    /** @type {string} */
    userAgent;
    /** @type {number} */
    maxAttempts;
    /** @type {number} */
    streamIdleTimeoutMs;
    /** @type {{wrapStream?: Function}|null} */
    streamTimeout;
    /** @type {Record<string, string|undefined|null>|null} */
    headers;

    /** @type {import('./events.mjs').CodexisEvent[]} */
    _eventRing = [];
    /** @type {Map<string, Promise<unknown>>} */
    _locks = new Map();
    /** @type {CodexisEmitter|import('node:events').EventEmitter} */
    _emitter;
    /** @type {((event: import('./events.mjs').CodexisEvent) => void)|null} */
    _onEvent;

    /** @type {ReturnType<typeof createCatalogResources>['me']} */
    me = /** @type {any} */ (null);
    /** @type {ReturnType<typeof createCatalogResources>['models']} */
    models = /** @type {any} */ (null);
    /** @type {ReturnType<typeof createCatalogResources>['jurisdictions']} */
    jurisdictions = /** @type {any} */ (null);
    /** @type {ReturnType<typeof createCatalogResources>['tools']} */
    tools = /** @type {any} */ (null);
    /** @type {ReturnType<typeof createCatalogResources>['features']} */
    features = /** @type {any} */ (null);
    /** @type {ReturnType<typeof createChatResources>['chats']} */
    chats = /** @type {any} */ (null);
    /** @type {ReturnType<typeof createChatResources>['messages']} */
    messages = /** @type {any} */ (null);
    /** @type {ReturnType<typeof createChatResources>['interactions']} */
    interactions = /** @type {any} */ (null);
    /** @type {ReturnType<typeof createAttachmentResources>['attachments']} */
    attachments = /** @type {any} */ (null);
    /** @type {ReturnType<typeof createAdminResources>['projects']} */
    projects = /** @type {any} */ (null);
    /** @type {ReturnType<typeof createAdminResources>['agents']} */
    agents = /** @type {any} */ (null);
    /** @type {ReturnType<typeof createVmResources>['vm']} */
    vm = /** @type {any} */ (null);
    /** @type {ReturnType<typeof createV1Resources>['v1']} */
    v1 = /** @type {any} */ (null);

    /** @param {CodexisClientOptions} [options] */
    constructor(options = {}) {
        const apiKey = String(options.apiKey ?? process.env.CODEXISAI_API_KEY ?? process.env.CODEXIS_API_KEY ?? '').trim();
        if (!apiKey) {
            throw new CodexisConfigurationError({
                message: 'CODEXIS AI API key is required. Pass options.apiKey or set CODEXISAI_API_KEY / CODEXIS_API_KEY.',
                option: 'apiKey',
            });
        }
        this.apiKey = apiKey;
        this.baseUrl = normalizeBaseUrl({ baseUrl: options.baseUrl ?? process.env.CODEXIS_BASE_URL ?? null });
        this.fetchImpl = options.fetch ?? globalThis.fetch;
        if (typeof this.fetchImpl !== 'function') {
            throw new CodexisConfigurationError({ message: 'A fetch implementation is required (Node 22+ has a global fetch).', option: 'fetch' });
        }
        this.timeoutMs = Number(options.timeoutMs ?? 60_000);
        this.userAgent = options.userAgent ?? `merci-codexis/${VERSION}`;
        this.maxAttempts = Math.max(1, Math.floor(Number(options.maxAttempts ?? 3)));
        this.streamIdleTimeoutMs = Number(options.streamIdleTimeoutMs ?? 120_000);
        this.streamTimeout = options.streamTimeout ?? null;
        this.headers = options.headers ?? null;
        this._emitter = options.emitter ?? new CodexisEmitter();
        this._onEvent = options.onEvent ?? null;

        const catalog = createCatalogResources(this);
        Object.assign(this, catalog);
        Object.assign(this, createChatResources(this));
        Object.assign(this, createAttachmentResources(this));
        Object.assign(this, createAdminResources(this));
        Object.assign(this, createVmResources(this));
        Object.assign(this, createV1Resources(this));
    }

    /**
     * Creates a fluent session builder.
     * @returns {CodexisSession}
     */
    session() {
        return new CodexisSession({ client: this });
    }

    /**
     * Subscribes to an event. Returns `this` for chaining.
     * @param {string} event
     * @param {(event: import('./events.mjs').CodexisEvent) => void} listener
     * @returns {this}
     */
    on(event, listener) {
        this._emitter.on(event, listener);
        return this;
    }

    /**
     * @param {string} event
     * @param {(event: import('./events.mjs').CodexisEvent) => void} listener
     * @returns {this}
     */
    once(event, listener) {
        this._emitter.once(event, listener);
        return this;
    }

    /**
     * @param {string} event
     * @param {(event: import('./events.mjs').CodexisEvent) => void} listener
     * @returns {this}
     */
    off(event, listener) {
        this._emitter.off(event, listener);
        return this;
    }

    /**
     * Subscribes to every event. Returns an unsubscribe function.
     * @param {(event: import('./events.mjs').CodexisEvent) => void} listener
     * @returns {() => void}
     */
    onAny(listener) {
        const emitter = /** @type {{onAny?: Function, on?: Function}} */ (this._emitter);
        if (typeof emitter.onAny === 'function') return /** @type {() => void} */ (emitter.onAny(listener));
        // Plain EventEmitter fallback: every canonical name.
        const names = Object.values(CODEXIS_EVENTS).flatMap((group) => Object.values(group));
        for (const name of names) this._emitter.on(name, listener);
        return () => {
            for (const name of names) this._emitter.off(name, listener);
        };
    }

    /**
     * Stamps and emits one event. Listener throws are isolated when the emitter
     * supports `emitSafe` (the default does).
     * @param {string} name
     * @param {Record<string, unknown>} [payload]
     * @param {{runId?: string|null, sessionId?: string|null, chatId?: string|null, messageId?: string|null}} [meta]
     * @returns {import('./events.mjs').CodexisEvent}
     */
    emitEvent(name, payload = {}, meta = {}) {
        const event = stampCodexisEvent({ name, payload, ...meta });
        const emitter = /** @type {{emitSafe?: Function, emit?: Function}} */ (this._emitter);
        try {
            if (typeof emitter.emitSafe === 'function') emitter.emitSafe(name, event);
            else if (typeof emitter.emit === 'function') emitter.emit(name, event);
        } catch { /* observation must not break the run */ }
        this._onEvent?.(event);
        this._eventRing.push(event);
        if (this._eventRing.length > 200) this._eventRing.shift();
        return event;
    }

    /**
     * The recent event ring. Stream events can contain prompt/answer text; it is not a log stream.
     * @returns {import('./events.mjs').CodexisEvent[]}
     */
    events() {
        return [...this._eventRing];
    }

    /**
     * Serializes work on one Codexis chat. A rejected task does not poison the
     * queue for the next caller.
     * @template T
     * @param {string} chatId
     * @param {() => Promise<T>} task
     * @returns {Promise<T>}
     */
    withChatLock(chatId, task) {
        const previous = this._locks.get(chatId) ?? Promise.resolve();
        const run = previous.then(task, task);
        const tail = run.catch(() => undefined);
        this._locks.set(chatId, tail);
        return run.finally(() => {
            if (this._locks.get(chatId) === tail) this._locks.delete(chatId);
        });
    }
}

/**
 * Resolves credentials, constructs the client and verifies the account.
 * @param {CodexisClientOptions} [options]
 * @returns {Promise<{client: CodexisClient, account: import('./types.mjs').CodexisAccount}>}
 */
export async function initializeCodexisClient(options = {}) {
    const client = new CodexisClient(options);
    const account = await client.me();
    return { client, account };
}
