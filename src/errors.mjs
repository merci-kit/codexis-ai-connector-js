// @ts-check
/**
 * @file Typed errors for the Codexis connector.
 * @version 0.1.0
 */

/**
 * The base error. Every connector error is catchable by this type.
 */
export class CodexisError extends Error {
    /**
     * @param {{message: string, code?: string, cause?: unknown}} arg0
     */
    constructor({ message, code = 'CODEXIS_ERROR', cause = undefined }) {
        super(message, cause === undefined ? undefined : { cause });
        this.name = 'CodexisError';
        this.code = code;
    }

    /** @returns {Record<string, unknown>} */
    toJSON() {
        return { name: this.name, code: this.code, message: this.message };
    }
}

/** A caller/configuration problem; never retried. */
export class CodexisConfigurationError extends CodexisError {
    /** @param {{message: string, option?: string, cause?: unknown}} arg0 */
    constructor({ message, option = undefined, cause = undefined }) {
        super({ message, code: 'CONFIGURATION', cause });
        this.name = 'CodexisConfigurationError';
        this.option = option;
    }
}

/**
 * An HTTP error from the Codexis API.
 */
export class CodexisApiError extends CodexisError {
    /**
     * @param {{message: string, status: number, code?: string, requestId?: string|null, detail?: string|null, problem?: unknown, method?: string, url?: string, retryable?: boolean, cause?: unknown}} arg0
     */
    constructor({ message, status, code = 'API_ERROR', requestId = null, detail = null, problem = null, method = 'GET', url = '', retryable = false, cause = undefined }) {
        super({ message, code, cause });
        this.name = 'CodexisApiError';
        this.status = status;
        this.requestId = requestId;
        this.detail = detail;
        this.problem = problem;
        this.method = method;
        this.url = url;
        this.retryable = retryable;
    }

    /** @returns {Record<string, unknown>} */
    toJSON() {
        return {
            name: this.name,
            status: this.status,
            code: this.code,
            requestId: this.requestId,
            detail: this.detail,
            message: this.message,
        };
    }
}

/** DNS/TLS/socket failure before an HTTP response. */
export class CodexisTransportError extends CodexisError {
    /** @param {{message: string, cause?: unknown}} arg0 */
    constructor({ message, cause = undefined }) {
        super({ message, code: 'TRANSPORT', cause });
        this.name = 'CodexisTransportError';
    }
}

/** A client-side deadline or SSE inactivity timeout. */
export class CodexisTimeoutError extends CodexisError {
    /** @param {{message: string, timeoutMs?: number, cause?: unknown}} arg0 */
    constructor({ message, timeoutMs = undefined, cause = undefined }) {
        super({ message, code: 'TIMEOUT', cause });
        this.name = 'CodexisTimeoutError';
        this.timeoutMs = timeoutMs;
    }
}

/** The caller aborted the operation. */
export class CodexisAbortError extends CodexisError {
    /** @param {{message?: string, reason?: unknown}} arg0 */
    constructor({ message = 'The operation was aborted.', reason = undefined } = {}) {
        super({ message, code: 'ABORTED', cause: reason });
        this.name = 'CodexisAbortError';
    }
}

/**
 * A `POST /messages` whose response was lost. The turn may or may not have
 * started; reconcile, do not retry.
 */
export class CodexisSendUnconfirmedError extends CodexisError {
    /**
     * @param {{message: string, chatId: string, promptHash: string, reconcile: () => Promise<{chatId: string, messageId: string}|null>, cause?: unknown}} arg0
     */
    constructor({ message, chatId, promptHash, reconcile, cause = undefined }) {
        super({ message, code: 'SEND_UNCONFIRMED', cause });
        this.name = 'CodexisSendUnconfirmedError';
        this.chatId = chatId;
        this.promptHash = promptHash;
        this.reconcile = reconcile;
    }
}

/**
 * The remote agent is waiting for a human answer.
 */
export class CodexisInteractionRequired extends CodexisError {
    /**
     * @param {{message?: string, interaction: import('./types.mjs').CodexisInteraction}} arg0
     */
    constructor({ message = 'CODEXIS AI is waiting for an answer.', interaction }) {
        super({ message, code: 'INPUT_REQUIRED' });
        this.name = 'CodexisInteractionRequired';
        this.interaction = interaction;
        this.chatId = interaction.chatId;
        this.messageId = interaction.messageId;
        this.toolCallId = interaction.toolCallId;
        this.revision = interaction.revision;
        this.question = interaction.question;
        this.options = interaction.options;
    }
}

/** The turn ended idle but no stored message could be found. */
export class CodexisTurnFailedError extends CodexisError {
    /** @param {{message?: string, chatId?: string, messageId?: string}} arg0 */
    constructor({ message = 'The turn ended without a stored message.', chatId = undefined, messageId = undefined } = {}) {
        super({ message, code: 'TURN_FAILED' });
        this.name = 'CodexisTurnFailedError';
        this.chatId = chatId;
        this.messageId = messageId;
    }
}

/** A session tried to start a second turn before the first finished. */
export class CodexisSessionBusyError extends CodexisConfigurationError {
    /** @param {{message?: string}} arg0 */
    constructor({ message = 'This Codexis session already has a turn in progress.' } = {}) {
        super({ message, option: 'session' });
        this.name = 'CodexisSessionBusyError';
        this.code = 'SESSION_BUSY';
    }
}

/**
 * True for an abort-shaped error (our class or a DOMException named AbortError).
 * @param {unknown} error
 * @returns {boolean}
 */
export function isAbortError(error) {
    return error instanceof CodexisAbortError
        || (typeof error === 'object' && error !== null && /** @type {{name?: unknown}} */ (error).name === 'AbortError');
}
