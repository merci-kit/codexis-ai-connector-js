// @ts-check
/**
 * @file Codexis event registry and emitter.
 * @version 0.1.0
 *
 * The connector mirrors Merci's event conventions: a frozen registry of names,
 * a stamped envelope, `on()` chaining and an `onAny()` subscription. The
 * emitter is injectable, so a host can pass Merci's `MerciEventEmitter` for glob
 * patterns and priority ordering without making the core depend on `merci-sdk`.
 */

import { EventEmitter } from 'node:events';

/**
 * A stamped Codexis event. `event` is the canonical name, `ts` is epoch ms.
 * @typedef {Object} CodexisEvent
 * @property {string} event
 * @property {number} ts
 * @property {string} [runId]
 * @property {string} [sessionId]
 * @property {string} [chatId]
 * @property {string} [messageId]
 * @property {Record<string, unknown>} [payload]
 */

/**
 * The canonical event names. `api_*` deliberately matches Merci's
 * `EVENTS.CLIENT.*` strings; domain events use a `codexis:` prefix.
 */
export const CODEXIS_EVENTS = Object.freeze({
    CLIENT: Object.freeze({
        API_REQUEST: 'api_request',
        API_RESPONSE: 'api_response',
        API_RETRY: 'api_retry',
        API_ERROR: 'api_error',
        ERROR: 'error',
        WARNING: 'warning',
    }),
    CHAT: Object.freeze({
        CREATED: 'codexis:chat:created',
        REUSED: 'codexis:chat:reused',
        UPDATED: 'codexis:chat:updated',
        DELETED: 'codexis:chat:deleted',
    }),
    MESSAGE: Object.freeze({
        SENT: 'codexis:message:sent',
        SNAPSHOT: 'codexis:message:snapshot',
        TEXT: 'codexis:message:text',
        TEXT_REPLACE: 'codexis:message:text_replace',
        REASONING: 'codexis:message:reasoning',
        TOOL: 'codexis:message:tool',
        CITATION: 'codexis:message:citation',
        FILE: 'codexis:message:file',
        SKILL: 'codexis:message:skill',
        AGENT: 'codexis:message:agent',
        PART: 'codexis:message:part',
        INTERACTION: 'codexis:message:interaction',
        WAIT_TIMEOUT: 'codexis:message:wait_timeout',
        RECONNECTED: 'codexis:message:reconnected',
        COMPLETED: 'codexis:message:completed',
        STOPPED: 'codexis:message:stopped',
        FAILED: 'codexis:message:failed',
    }),
    ATTACHMENT: Object.freeze({
        UPLOADED: 'codexis:attachment:uploaded',
    }),
    SESSION: Object.freeze({
        START: 'codexis:session:start',
        END: 'codexis:session:end',
    }),
});

/**
 * Stamps an event envelope.
 * @param {{name: string, payload?: Record<string, unknown>, runId?: string|null, sessionId?: string|null, chatId?: string|null, messageId?: string|null}} arg0
 * @returns {CodexisEvent}
 */
export function stampCodexisEvent({ name, payload = {}, runId = null, sessionId = null, chatId = null, messageId = null }) {
    /** @type {CodexisEvent} */
    const event = { event: name, ts: Date.now(), payload };
    if (runId) event.runId = runId;
    if (sessionId) event.sessionId = sessionId;
    if (chatId) event.chatId = chatId;
    if (messageId) event.messageId = messageId;
    return { ...payload, ...event };
}

/**
 * A small EventEmitter with `onAny` and listener isolation. It is the default
 * emitter; a host may inject `MerciEventEmitter` instead.
 */
export class CodexisEmitter extends EventEmitter {
    /** @type {Array<(event: CodexisEvent) => void>} */
    #any = [];

    constructor() {
        super();
    }

    /**
     * Subscribes to every event. Returns an unsubscribe function.
     * @param {(event: CodexisEvent) => void} listener
     * @returns {() => void}
     */
    onAny(listener) {
        if (typeof listener !== 'function') throw new TypeError('CodexisEmitter.onAny: listener must be a function');
        this.#any.push(listener);
        return () => {
            const index = this.#any.indexOf(listener);
            if (index >= 0) this.#any.splice(index, 1);
        };
    }

    /**
     * Emits one event to every matching listener and every `onAny` listener,
     * isolating throws. A throwing listener is reported as
     * `event:listener_error` and never breaks the run.
     * @param {string} name
     * @param {CodexisEvent} event
     * @returns {number} listeners invoked
     */
    emitSafe(name, event) {
        let invoked = 0;
        for (const listener of this.rawListeners(name)) {
            invoked += 1;
            try {
                // `rawListeners` preserves once() wrappers.
                listener.call(this, event);
            } catch (error) {
                this.#reportListenerError({ sourceEvent: name, error });
            }
        }
        for (const listener of [...this.#any]) {
            invoked += 1;
            try {
                listener(event);
            } catch (error) {
                this.#reportListenerError({ sourceEvent: name, error });
            }
        }
        return invoked;
    }

    /**
     * @param {{sourceEvent: string, error: unknown}} arg0
     */
    #reportListenerError({ sourceEvent, error }) {
        if (sourceEvent === 'event:listener_error') return;
        /** @type {CodexisEvent} */
        const event = {
            event: 'event:listener_error',
            ts: Date.now(),
            payload: { sourceEvent, error: error instanceof Error ? error.message : String(error) },
        };
        for (const listener of [...this.rawListeners('event:listener_error')]) {
            try { listener.call(this, event); } catch { /* isolation */ }
        }
    }
}
