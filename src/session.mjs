// @ts-check
/**
 * @file Fluent Codexis session.
 * @version 0.1.0
 *
 * `client.session().withX(...).run({ initialInput })` mirrors the Merci SDK's
 * chat-session feel, while the underlying model is one Codexis agent turn:
 * create/reuse a chat, upload attachments, send one message, watch SSE, return
 * the cited Markdown.
 */

import { randomUUID, createHash } from 'node:crypto';
import { CodexisAbortError, CodexisApiError, CodexisConfigurationError, CodexisInteractionRequired, CodexisSendUnconfirmedError, CodexisSessionBusyError, CodexisTimeoutError, CodexisTransportError, CodexisTurnFailedError } from './errors.mjs';
import { CODEXIS_EVENTS, CodexisEmitter } from './events.mjs';
import { PartTracker } from './stream.mjs';
import { buildTurnResult, fetchFinalMessage, findPendingQuestion, iterateSnapshots, textFromParts } from './watch.mjs';

/** @typedef {import('./client.mjs').CodexisClient} CodexisClient */
/** @typedef {import('./types.mjs').CodexisCapability} CodexisCapability */
/** @typedef {import('./types.mjs').CodexisJurisdiction} CodexisJurisdiction */
/** @typedef {import('./types.mjs').CodexisAttachment} CodexisAttachment */
/** @typedef {import('./types.mjs').CodexisChat} CodexisChat */
/** @typedef {import('./types.mjs').CodexisInteraction} CodexisInteraction */
/** @typedef {import('./types.mjs').CodexisMessage} CodexisMessage */
/** @typedef {import('./types.mjs').CodexisMessageSnapshot} CodexisMessageSnapshot */
/** @typedef {import('./types.mjs').CodexisReceipt} CodexisReceipt */
/** @typedef {import('./types.mjs').CodexisStreamEvent} CodexisStreamEvent */
/** @typedef {import('./types.mjs').CodexisTurnResult} CodexisTurnResult */

/**
 * @typedef {Object} CodexisChatOptions
 * @property {string|null} [title]
 * @property {CodexisCapability|null} [capabilities]
 * @property {CodexisJurisdiction[]|null} [jurisdictions]
 * @property {string|null} [model]
 * @property {Record<string, string>|null} [fields]
 * @property {boolean|null} [webSearchEnabled]
 * @property {string|null} [agentId]
 * @property {string|null} [projectId]
 */

/**
 * @typedef {Object} CodexisChatStore
 * @property {(key: string) => Promise<string|null|undefined>|string|null|undefined} get
 * @property {(key: string, chatId: string) => Promise<void>|void} set
 * @property {(key: string) => Promise<void>|void} [delete]
 */

/**
 * @typedef {Object} CodexisSessionOptions
 * @property {CodexisChatOptions} chat
 * @property {string|null} chatId
 * @property {string|null} threadId
 * @property {CodexisChatStore} chatStore
 * @property {Array<string|Buffer|Uint8Array|Blob|{id: string}>} attachments
 * @property {string[]} attachmentIds
 * @property {string[]} agentIds
 * @property {string[]} skillIds
 * @property {number|null} maxTurns
 * @property {number|null} compactionThresholdPercent
 * @property {'CHAT'|'CREATE_AGENT'|'CREATE_AUTOMATION'|null} intent
 * @property {number|null} timeoutMs
 * @property {AbortSignal|null} signal
 * @property {number} maxReconnects
 * @property {boolean} stopOnAbort
 * @property {{wrapStream?: Function}|null} streamTimeout
 * @property {number|null} streamIdleTimeoutMs
 * @property {number} busyWaitMs
 * @property {((interaction: CodexisInteraction) => Promise<Partial<import('./types.mjs').CodexisAnswer>|false|void>|Partial<import('./types.mjs').CodexisAnswer>|false|void)|null} onInteraction
 * @property {((prompt: string) => string)|null} transformPrompt
 */

/**
 * @param {CodexisClient} client
 * @returns {CodexisSessionOptions}
 */
function defaultOptions(client) {
    return {
        chat: {
            title: null,
            capabilities: 'READ_ONLY',
            jurisdictions: null,
            model: null,
            fields: null,
            webSearchEnabled: null,
            agentId: null,
            projectId: null,
        },
        chatId: null,
        threadId: null,
        chatStore: new MapChatStore(),
        attachments: [],
        attachmentIds: [],
        agentIds: [],
        skillIds: [],
        maxTurns: null,
        compactionThresholdPercent: null,
        intent: null,
        timeoutMs: null,
        signal: null,
        maxReconnects: 3,
        stopOnAbort: true,
        streamTimeout: client.streamTimeout,
        streamIdleTimeoutMs: client.streamIdleTimeoutMs,
        busyWaitMs: 30_000,
        onInteraction: null,
        transformPrompt: null,
    };
}

/** An in-memory chat store; the durable store is the host's. */
class MapChatStore {
    /** @type {Map<string, string>} */
    #map = new Map();
    /** @param {string} key @returns {string|undefined} */
    get(key) { return this.#map.get(key); }
    /** @param {string} key @param {string} chatId */
    set(key, chatId) { this.#map.set(key, chatId); }
    /** @param {string} key */
    delete(key) { this.#map.delete(key); }
}

export class CodexisSession {
    /** @type {CodexisClient} */
    client;
    /** @type {CodexisSessionOptions} */
    _options;
    /** @type {CodexisEmitter} */
    _emitter = new CodexisEmitter();
    /** @type {string} */
    _sessionId = `cxs_${randomUUID()}`;
    /** @type {string|null} */
    _runId = null;
    /** @type {string|null} */
    _chatId = null;
    /** @type {string|null} */
    _messageId = null;
    /** @type {CodexisTurnResult|null} */
    _lastResult = null;
    /** @type {boolean} */
    _running = false;
    /** @type {PartTracker} */
    _tracker = new PartTracker();

    /** @param {{client: CodexisClient}} arg0 */
    constructor({ client }) {
        this.client = client;
        this._options = defaultOptions(client);
    }

    /** The current Codexis chat id, when resolved. @returns {string|null} */
    get chatId() { return this._chatId; }

    /** The current assistant message id, when sent. @returns {string|null} */
    get messageId() { return this._messageId; }

    /** The connector session id (not the Codexis chat id). @returns {string} */
    get sessionId() { return this._sessionId; }

    /** The last completed result, if any. @returns {CodexisTurnResult|null} */
    get result() { return this._lastResult; }

    // ── fluent configuration ───────────────────────────────────────────────

    /**
     * @param {CodexisChatOptions} input
     * @returns {this}
     */
    withChat(input) {
        this._options.chat = { ...this._options.chat, ...input };
        return this;
    }

    /** @param {string} chatId @returns {this} */
    withChatId(chatId) {
        this._options.chatId = String(chatId);
        return this;
    }

    /** @param {string|null} title @returns {this} */
    withTitle(title) {
        this._options.chat.title = title;
        return this;
    }

    /** @param {CodexisCapability} capability @returns {this} */
    withCapabilities(capability) {
        if (!['READ_ONLY', 'ISOLATED_WRITE', 'FULL_ACCESS'].includes(capability)) {
            throw new CodexisConfigurationError({ message: `Unknown capability '${capability}'.`, option: 'capabilities' });
        }
        this._options.chat.capabilities = capability;
        return this;
    }

    /** @param {CodexisJurisdiction[]} jurisdictions @returns {this} */
    withJurisdictions(jurisdictions) {
        this._options.chat.jurisdictions = [...jurisdictions];
        return this;
    }

    /** @param {string|null} model @returns {this} */
    withModel(model) {
        this._options.chat.model = model;
        return this;
    }

    /** @param {Record<string, string>} fields @returns {this} */
    withFields(fields) {
        this._options.chat.fields = { ...fields };
        return this;
    }

    /** @param {boolean} enabled @returns {this} */
    withWebSearch(enabled) {
        this._options.chat.webSearchEnabled = Boolean(enabled);
        return this;
    }

    /** @param {string[]} agentIds @returns {this} */
    withAgentIds(agentIds) {
        this._options.agentIds = [...agentIds];
        return this;
    }

    /** @param {string[]} skillIds @returns {this} */
    withSkillIds(skillIds) {
        this._options.skillIds = [...skillIds];
        return this;
    }

    /** @param {Array<string|Buffer|Uint8Array|Blob|{id: string}>} files @returns {this} */
    withAttachments(files) {
        this._options.attachments = [...files];
        return this;
    }

    /** @param {string[]} attachmentIds @returns {this} */
    withAttachmentIds(attachmentIds) {
        this._options.attachmentIds = [...attachmentIds];
        return this;
    }

    /** @param {string} projectId @returns {this} */
    withProject(projectId) {
        this._options.chat.projectId = projectId;
        return this;
    }

    /** @param {string} threadId @returns {this} */
    withThreadId(threadId) {
        this._options.threadId = String(threadId);
        return this;
    }

    /** @param {CodexisChatStore} store @returns {this} */
    withChatStore(store) {
        this._options.chatStore = store;
        return this;
    }

    /** @param {{wrapStream?: Function}|{timeoutMs?: number}} policy @returns {this} */
    withStreamTimeout(policy) {
        if (policy && typeof policy === 'object' && 'wrapStream' in policy) {
            this._options.streamTimeout = /** @type {{wrapStream?: Function}} */ (policy);
        } else {
            const timeoutMs = /** @type {{timeoutMs?: number}} */ (policy ?? {}).timeoutMs;
            if (Number.isFinite(timeoutMs)) this._options.streamIdleTimeoutMs = Number(timeoutMs);
        }
        return this;
    }

    /** @param {number} ms @returns {this} */
    withTimeout(ms) {
        if (!Number.isFinite(ms) || ms <= 0) throw new CodexisConfigurationError({ message: 'withTimeout requires a positive number.', option: 'timeoutMs' });
        this._options.timeoutMs = Number(ms);
        return this;
    }

    /** @param {AbortSignal|null} signal @returns {this} */
    withSignal(signal) {
        this._options.signal = signal;
        return this;
    }

    /** @param {number} maxTurns @returns {this} */
    withMaxTurns(maxTurns) {
        this._options.maxTurns = Number(maxTurns);
        return this;
    }

    /** @param {number} percent @returns {this} */
    withCompactionThresholdPercent(percent) {
        this._options.compactionThresholdPercent = Number(percent);
        return this;
    }

    /** @param {'CHAT'|'CREATE_AGENT'|'CREATE_AUTOMATION'} intent @returns {this} */
    withIntent(intent) {
        this._options.intent = intent;
        return this;
    }

    /** @param {boolean} value @returns {this} */
    withStopOnAbort(value) {
        this._options.stopOnAbort = Boolean(value);
        return this;
    }

    /** @param {number} count @returns {this} */
    withMaxReconnects(count) {
        this._options.maxReconnects = Math.max(0, Math.floor(count));
        return this;
    }

    /** @param {number} ms @returns {this} */
    withBusyWait(ms) {
        this._options.busyWaitMs = Number(ms);
        return this;
    }

    /**
     * @param {((interaction: CodexisInteraction) => Promise<Partial<import('./types.mjs').CodexisAnswer>|false|void>|Partial<import('./types.mjs').CodexisAnswer>|false|void)|null} handler
     * @returns {this}
     */
    withOnInteraction(handler) {
        this._options.onInteraction = handler;
        return this;
    }

    /** @param {(prompt: string) => string} transform @returns {this} */
    withPromptTransform(transform) {
        this._options.transformPrompt = transform;
        return this;
    }

    /** @param {string} event @param {(event: import('./events.mjs').CodexisEvent) => void} listener @returns {this} */
    on(event, listener) {
        this._emitter.on(event, listener);
        return this;
    }

    /** @param {string} event @param {(event: import('./events.mjs').CodexisEvent) => void} listener @returns {this} */
    once(event, listener) {
        this._emitter.once(event, listener);
        return this;
    }

    /** @param {string} event @param {(event: import('./events.mjs').CodexisEvent) => void} listener @returns {this} */
    off(event, listener) {
        this._emitter.off(event, listener);
        return this;
    }

    /** @param {(event: import('./events.mjs').CodexisEvent) => void} listener @returns {() => void} */
    onAny(listener) {
        return this._emitter.onAny(listener);
    }

    // ── terminal methods ───────────────────────────────────────────────────

    /**
     * Starts one turn and streams typed events. The generator returns the
     * final {@link CodexisTurnResult}.
     * @param {{message?: string, messages?: Array<{role?: string, content?: string}>, initialInput?: string}} [input]
     * @returns {AsyncGenerator<CodexisStreamEvent, CodexisTurnResult, void>}
     */
    async *step(input = {}) {
        if (this._running) throw new CodexisSessionBusyError();
        const prompt = resolvePrompt(input, this._options);
        validatePrompt(prompt);
        this._running = true;
        this._runId = `run_${randomUUID()}`;
        this._lastResult = null;
        this._tracker.reset();
        /** @type {{signal: AbortSignal, cleanup: () => void}} */
        const deadline = this._deadline();
        try {
            this._emit(CODEXIS_EVENTS.SESSION.START, {});
            const attachmentIds = await this._uploadAttachments(deadline.signal);
            const chatId = await this._resolveChat(deadline.signal);
            this._chatId = chatId;

            let receipt;
            const sendMessage = () => this.client.withChatLock(chatId, () => this.client.chats.send(chatId, {
                message: prompt,
                attachmentIds: [...this._options.attachmentIds, ...attachmentIds],
                skillIds: this._options.skillIds,
                agentIds: this._options.agentIds,
                maxTurns: this._options.maxTurns ?? undefined,
                compactionThresholdPercent: this._options.compactionThresholdPercent ?? undefined,
                intent: this._options.intent ?? undefined,
            }, { signal: deadline.signal }));
            try {
                receipt = await sendMessage();
            } catch (error) {
                if (/** @type {{status?: number}} */ (error).status === 409) {
                    // The chat is busy; wait for idle and try once, never retrying a
                    // send that may have started a turn.
                    await this._waitForIdle(chatId, deadline.signal);
                    receipt = await sendMessage();
                } else if (isUnconfirmedSendError(error)) {
                    const promptHash = createHash('sha256').update(prompt).digest('hex');
                    throw new CodexisSendUnconfirmedError({
                        message: 'The send did not get a confirmed response; reconcile the chat before re-sending.',
                        chatId,
                        promptHash,
                        reconcile: () => this._reconcileSend({ chatId, prompt }),
                        cause: error,
                    });
                } else {
                    throw error;
                }
            }
            this._messageId = receipt.assistantMessageId;
            this._emit(CODEXIS_EVENTS.MESSAGE.SENT, {
                userMessageId: receipt.userMessageId,
                assistantMessageId: receipt.assistantMessageId,
            });
            const result = yield* this._streamTurn({
                chatId,
                messageId: receipt.assistantMessageId,
                startedAt: Date.now(),
                signal: deadline.signal,
            });
            return result;
        } catch (error) {
            this._emit(CODEXIS_EVENTS.CLIENT.ERROR, { error: error instanceof Error ? error.message : String(error) });
            this._emit(CODEXIS_EVENTS.MESSAGE.FAILED, { error: error instanceof Error ? error.message : String(error) });
            if (this._options.stopOnAbort && isAbortLike(error)) {
                await this.stop().catch(() => {});
            }
            throw error;
        } finally {
            deadline.cleanup();
            this._running = false;
            this._emit(CODEXIS_EVENTS.SESSION.END, {});
        }
    }

    /**
     * Runs one turn and returns the final cited Markdown, like Merci's
     * `session.run({ initialInput })`.
     * @param {{initialInput?: string, message?: string}} [input]
     * @returns {Promise<string>}
     */
    async run(input = {}) {
        const result = await this.runDetailed(input);
        return result.citedMarkdown || result.text;
    }

    /**
     * Runs one turn and returns the full result.
     * @param {{initialInput?: string, message?: string}} [input]
     * @returns {Promise<CodexisTurnResult>}
     */
    async runDetailed(input = {}) {
        for await (const _event of this.step({ message: input.initialInput ?? input.message })) {
            // consume
        }
        if (!this._lastResult) throw new CodexisTurnFailedError({ chatId: this._chatId ?? undefined, messageId: this._messageId ?? undefined });
        return this._lastResult;
    }

    /**
     * Watches an existing assistant message without sending anything.
     * @param {{chatId: string, messageId: string, signal?: AbortSignal|null}} input
     * @returns {AsyncGenerator<CodexisStreamEvent, CodexisTurnResult, void>}
     */
    async *watch({ chatId, messageId, signal = null }) {
        if (this._running) throw new CodexisSessionBusyError();
        this._running = true;
        this._runId = `run_${randomUUID()}`;
        this._chatId = chatId;
        this._messageId = messageId;
        this._tracker.reset();
        try {
            this._emit(CODEXIS_EVENTS.SESSION.START, {});
            return yield* this._streamTurn({ chatId, messageId, startedAt: Date.now(), signal: signal ?? this._options.signal });
        } finally {
            this._running = false;
            this._emit(CODEXIS_EVENTS.SESSION.END, {});
        }
    }

    /**
     * Answers a pending question and resumes watching the same message.
     * @param {import('./types.mjs').CodexisAnswer & {chatId?: string, messageId?: string, toolCallId: string}} input
     * @returns {Promise<CodexisTurnResult>}
     */
    async answer(input) {
        const chatId = input.chatId ?? this._chatId;
        const messageId = input.messageId ?? this._messageId;
        if (!chatId || !messageId) {
            throw new CodexisConfigurationError({ message: 'answer requires chatId and messageId (or a prior step/run).', option: 'chatId' });
        }
        const { chatId: _chatId, messageId: _messageId, toolCallId, ...answer } = input;
        await this.client.interactions.answer(chatId, messageId, toolCallId, answer);
        this._running = true;
        this._chatId = chatId;
        this._messageId = messageId;
        try {
            for await (const _event of this._streamTurn({ chatId, messageId, startedAt: Date.now(), signal: this._options.signal })) {
                // consume
            }
            if (!this._lastResult) throw new CodexisTurnFailedError({ chatId, messageId });
            return this._lastResult;
        } finally {
            this._running = false;
        }
    }

    /** @returns {Promise<void>} */
    async stop() {
        if (!this._chatId || !this._messageId) return;
        await this.client.chats.stop(this._chatId, this._messageId);
        this._emit(CODEXIS_EVENTS.MESSAGE.STOPPED, {});
    }

    /** @returns {Promise<CodexisMessageSnapshot>} */
    async status() {
        if (!this._chatId || !this._messageId) {
            throw new CodexisConfigurationError({ message: 'status requires a prior step/run or an explicit chatId/messageId.', option: 'messageId' });
        }
        return this.client.messages.status(this._chatId, this._messageId);
    }

    /** @returns {Promise<CodexisChat>} */
    async chat() {
        if (!this._chatId) throw new CodexisConfigurationError({ message: 'chat() requires a prior step/run or withChatId.', option: 'chatId' });
        return this.client.chats.get(this._chatId);
    }

    // ── internals ──────────────────────────────────────────────────────────

    /**
     * @param {string} name
     * @param {Record<string, unknown>} [payload]
     */
    _emit(name, payload = {}) {
        const event = this.client.emitEvent(name, payload, {
            runId: this._runId,
            sessionId: this._sessionId,
            chatId: this._chatId,
            messageId: this._messageId,
        });
        this._emitter.emitSafe(name, event);
    }

    /**
     * @returns {{signal: AbortSignal, cleanup: () => void}}
     */
    _deadline() {
        const external = this._options.signal;
        const controller = new AbortController();
        /** @type {NodeJS.Timeout|undefined} */
        let timer;
        const onAbort = () => controller.abort(external?.reason ?? new CodexisAbortError());
        if (external) {
            if (external.aborted) controller.abort(external.reason ?? new CodexisAbortError());
            else external.addEventListener('abort', onAbort, { once: true });
        }
        if (this._options.timeoutMs && Number.isFinite(this._options.timeoutMs)) {
            const timeoutMs = this._options.timeoutMs;
            timer = setTimeout(() => controller.abort(new CodexisTimeoutError({ message: `Turn timed out after ${timeoutMs} ms.`, timeoutMs })), timeoutMs);
        }
        return {
            signal: controller.signal,
            cleanup: () => {
                if (timer) clearTimeout(timer);
                external?.removeEventListener('abort', onAbort);
            },
        };
    }

    /**
     * Uploads attachments before the chat is created, so a failed upload leaves
     * no empty chat.
     * @param {AbortSignal} signal
     * @returns {Promise<string[]>}
     */
    async _uploadAttachments(signal) {
        /** @type {string[]} */
        const ids = [];
        for (const item of this._options.attachments) {
            if (item && typeof item === 'object' && 'id' in item) {
                ids.push(String(item.id));
                continue;
            }
            const attachment = await this.client.attachments.upload({ file: /** @type {string|Buffer|Uint8Array|Blob} */ (item) }, { signal });
            ids.push(attachment.id);
            this._emit(CODEXIS_EVENTS.ATTACHMENT.UPLOADED, { attachment });
        }
        return ids;
    }

    /**
     * @param {AbortSignal} signal
     * @returns {Promise<string>}
     */
    async _resolveChat(signal) {
        if (this._options.chatId) {
            return this._reuseChat(this._options.chatId, signal);
        }
        const threadId = this._options.threadId;
        if (threadId) {
            const existing = await this._options.chatStore.get(threadId);
            if (existing) return this._reuseChat(existing, signal);
            // Read-check-create is a TOCTOU window: two parallel delegations
            // with the same matter key would otherwise create two chats. The
            // lock is namespaced so it cannot collide with a chat-id send lock.
            return this.client.withChatLock(`thread:${threadId}`, async () => {
                const raced = await this._options.chatStore.get(threadId);
                if (raced) return this._reuseChat(raced, signal);
                return this._createChat(signal);
            });
        }
        return this._createChat(signal);
    }

    /**
     * @param {string} chatId
     * @param {AbortSignal} signal
     * @returns {Promise<string>}
     */
    async _reuseChat(chatId, signal) {
        const chat = await this.client.chats.get(chatId, { signal });
        this._chatId = chat.id;
        this._emit(CODEXIS_EVENTS.CHAT.REUSED, { chat });
        return chat.id;
    }

    /**
     * @param {AbortSignal} signal
     * @returns {Promise<string>}
     */
    async _createChat(signal) {
        const chat = await this.client.chats.create({
            title: this._options.chat.title ?? null,
            capabilities: this._options.chat.capabilities ?? 'READ_ONLY',
            jurisdictions: this._options.chat.jurisdictions ?? null,
            model: this._options.chat.model ?? null,
            fields: this._options.chat.fields ?? null,
            webSearchEnabled: this._options.chat.webSearchEnabled ?? null,
            agentId: this._options.chat.agentId ?? null,
            projectId: this._options.chat.projectId ?? null,
        }, { signal });
        this._chatId = chat.id;
        const threadId = this._options.threadId;
        if (threadId) await this._options.chatStore.set(threadId, chat.id);
        this._emit(CODEXIS_EVENTS.CHAT.CREATED, { chat });
        return chat.id;
    }

    /**
     * Finds the assistant message that follows the user message with this exact
     * prompt, if the send actually landed.
     * @param {{chatId: string, prompt: string}} arg0
     * @returns {Promise<{chatId: string, messageId: string}|null>}
     */
    async _reconcileSend({ chatId, prompt }) {
        const page = await this.client.messages.list(chatId, { limit: 50 });
        /** @type {import('./types.mjs').CodexisMessage[]} */
        const items = page.items ?? [];
        const index = items.findIndex((message) => message.role === 'user' && textFromParts(message.parts ?? []).text === prompt);
        if (index < 0) return null;
        const assistant = items.slice(index + 1).find((message) => message.role === 'assistant');
        return assistant ? { chatId, messageId: assistant.messageId } : null;
    }

    /**
     * Waits until no assistant message in the chat is still streaming.
     * A turn waiting for human input also reports `streaming`; the bounded
     * `busyWaitMs` is the escape hatch, and the send then fails with 409.
     * @param {string} chatId
     * @param {AbortSignal} signal
     * @returns {Promise<void>}
     */
    async _waitForIdle(chatId, signal) {        const startedAt = Date.now();
        while (Date.now() - startedAt < this._options.busyWaitMs) {
            if (signal.aborted) throw signal.reason ?? new CodexisAbortError();
            const page = await this.client.messages.list(chatId, { limit: 50 });
            const streaming = (page.items ?? []).some((/** @type {import('./types.mjs').CodexisMessage} */ message) => message.role === 'assistant' && message.status === 'streaming');
            if (!streaming) return;
            await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
        throw new CodexisTimeoutError({ message: `The chat stayed busy for ${this._options.busyWaitMs} ms.`, timeoutMs: this._options.busyWaitMs });
    }

    /**
     * @param {{chatId: string, messageId: string, startedAt: number, signal: AbortSignal|null}} arg0
     * @returns {AsyncGenerator<CodexisStreamEvent, CodexisTurnResult, void>}
     */
    async *_streamTurn({ chatId, messageId, startedAt, signal }) {
        let attempt = 0;
        /** @type {CodexisMessageSnapshot|null} */
        let last = null;
        for (;;) {
            try {
                let sawIdle = false;
                for await (const snapshot of iterateSnapshots({
                    client: this.client,
                    chatId,
                    messageId,
                    signal,
                    idleTimeoutMs: this._options.streamIdleTimeoutMs ?? this.client.streamIdleTimeoutMs,
                    streamTimeout: this._options.streamTimeout,
                })) {
                    last = snapshot;
                    this._emit(CODEXIS_EVENTS.MESSAGE.SNAPSHOT, { snapshot });
                    yield { type: 'snapshot', snapshot };
                    for (const event of this._tracker.apply(snapshot)) {
                        this._emit(eventNameForEvent(event), event);
                        yield event;
                    }
                    const pending = findPendingQuestion(snapshot);
                    if (pending) {
                        const interaction = await this._loadInteraction(chatId, messageId, pending.toolCallId);
                        this._emit(CODEXIS_EVENTS.MESSAGE.INTERACTION, { interaction });
                        yield { type: 'interaction', interaction };
                        const handled = await this._handleInteraction(interaction);
                        if (!handled) throw new CodexisInteractionRequired({ interaction });
                    }
                    if (snapshot.execution?.state === 'idle') {
                        sawIdle = true;
                        break;
                    }
                }
                if (sawIdle) {
                    const result = await this._finalize({ chatId, messageId, startedAt, fallback: last?.message ?? null });
                    this._emit(CODEXIS_EVENTS.MESSAGE.COMPLETED, { result });
                    yield { type: 'completed', result };
                    return result;
                }
                // The stream ended without idle. Re-read status before reconnecting.
                const status = await this.client.messages.status(chatId, messageId);
                if (status.execution?.state === 'idle') {
                    const result = await this._finalize({ chatId, messageId, startedAt, fallback: status.message ?? last?.message ?? null });
                    this._emit(CODEXIS_EVENTS.MESSAGE.COMPLETED, { result });
                    yield { type: 'completed', result };
                    return result;
                }
            } catch (error) {
                if (isAbortLike(error) || error instanceof CodexisInteractionRequired) throw error;
                if (signal?.aborted) throw signal.reason ?? new CodexisAbortError();
                if (error instanceof CodexisTimeoutError) {
                    this._emit(CODEXIS_EVENTS.MESSAGE.WAIT_TIMEOUT, { message: error.message, attempt: attempt + 1 });
                    yield { type: 'wait_timeout', attempt: attempt + 1 };
                }
                if (!(error instanceof CodexisTimeoutError) && attempt >= this._options.maxReconnects) throw error;
            }
            attempt += 1;
            if (attempt > this._options.maxReconnects) {
                throw new CodexisTimeoutError({ message: 'The message did not reach idle after reconnects.' });
            }
            this._emit(CODEXIS_EVENTS.MESSAGE.RECONNECTED, { attempt });
            yield { type: 'reconnected', attempt };
            await new Promise((resolve) => setTimeout(resolve, Math.min(500 * attempt, 2_000)));
        }
    }

    /**
     * @param {{chatId: string, messageId: string, startedAt: number, fallback: CodexisMessage|null}} arg0
     * @returns {Promise<CodexisTurnResult>}
     */
    async _finalize({ chatId, messageId, startedAt, fallback }) {
        const message = await fetchFinalMessage({ client: this.client, chatId, messageId, fallback });
        if (!message) throw new CodexisTurnFailedError({ chatId, messageId });
        const result = buildTurnResult({ chatId, messageId, message, startedAt });
        this._lastResult = result;
        return result;
    }

    /**
     * @param {string} chatId
     * @param {string} messageId
     * @param {string} toolCallId
     * @returns {Promise<CodexisInteraction>}
     */
    async _loadInteraction(chatId, messageId, toolCallId) {
        const page = await this.client.interactions.list(chatId, messageId, { kind: 'question', limit: 50 });
        const found = (page.items ?? []).find((/** @type {import('./types.mjs').CodexisInteraction} */ item) => item.toolCallId === toolCallId);
        if (found) return found;
        return this.client.interactions.get(chatId, messageId, toolCallId);
    }

    /**
     * @param {CodexisInteraction} interaction
     * @returns {Promise<boolean>}
     */
    async _handleInteraction(interaction) {
        const handler = this._options.onInteraction;
        if (typeof handler !== 'function') return false;
        const answer = await handler(interaction);
        if (answer === false || answer === undefined || answer === null) return false;
        await this.client.interactions.answer(interaction.chatId, interaction.messageId, interaction.toolCallId, {
            ...answer,
            revision: interaction.revision,
        });
        return true;
    }
}

/**
 * @param {CodexisStreamEvent} event
 * @returns {string}
 */
function eventNameForEvent(event) {
    switch (event.type) {
        case 'text': return CODEXIS_EVENTS.MESSAGE.TEXT;
        case 'text_replace': return CODEXIS_EVENTS.MESSAGE.TEXT_REPLACE;
        case 'reasoning': return CODEXIS_EVENTS.MESSAGE.REASONING;
        case 'tool': return CODEXIS_EVENTS.MESSAGE.TOOL;
        case 'citation': return CODEXIS_EVENTS.MESSAGE.CITATION;
        case 'file': return CODEXIS_EVENTS.MESSAGE.FILE;
        case 'skill': return CODEXIS_EVENTS.MESSAGE.SKILL;
        case 'agent': return CODEXIS_EVENTS.MESSAGE.AGENT;
        case 'interaction': return CODEXIS_EVENTS.MESSAGE.INTERACTION;
        case 'completed': return CODEXIS_EVENTS.MESSAGE.COMPLETED;
        default: return CODEXIS_EVENTS.MESSAGE.PART;
    }
}

/**
 * @param {{message?: string, messages?: Array<{role?: string, content?: string}>, initialInput?: string}} input
 * @param {CodexisSessionOptions} options
 * @returns {string}
 */
function resolvePrompt(input, options) {
    const raw = input.message ?? input.initialInput ?? (Array.isArray(input.messages) ? input.messages.filter((m) => m.role !== 'assistant').map((m) => m.content ?? '').join('\n\n') : '');
    const prompt = String(raw ?? '').trim();
    return options.transformPrompt ? options.transformPrompt(prompt) : prompt;
}

/**
 * @param {string} prompt
 */
function validatePrompt(prompt) {
    if (!prompt) throw new CodexisConfigurationError({ message: 'A non-empty message is required.', option: 'message' });
    if (Buffer.byteLength(prompt, 'utf8') > 1024 * 1024) {
        throw new CodexisConfigurationError({ message: 'The message exceeds Codexis\'s 1 MiB UTF-8 input limit.', option: 'message' });
    }
}

/**
 * A send is "unconfirmed" when the transport failed, the client timed out, or
 * the server answered 5xx. A 4xx is a definite refusal and is not unconfirmed.
 * @param {unknown} error
 * @returns {boolean}
 */
function isUnconfirmedSendError(error) {
    return error instanceof CodexisTransportError
        || error instanceof CodexisTimeoutError
        || (error instanceof CodexisApiError && error.status >= 500);
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isAbortLike(error) {
    return error instanceof CodexisAbortError
        || (typeof error === 'object' && error !== null && /** @type {{name?: unknown}} */ (error).name === 'AbortError');
}
