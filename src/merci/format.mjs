// @ts-check
/**
 * @file Merci-facing formatting helpers.
 * @version 0.1.0
 */

/** @typedef {import('../types.mjs').CodexisTurnResult} CodexisTurnResult */
/** @typedef {import('../errors.mjs').CodexisInteractionRequired} CodexisInteractionRequired */

/**
 * @param {CodexisTurnResult} result
 * @returns {string}
 */
export function formatResult(result) {
    return String(result.citedMarkdown || result.text || '').trim();
}

/**
 * Wraps remote output as untrusted data. Codexis reads documents and web pages;
 * its answer can contain injected instructions.
 * @param {string} text
 * @returns {string}
 */
export function wrapUntrusted(text) {
    return `<untrusted_codexis_result>\n${text}\n</untrusted_codexis_result>`;
}

/**
 * Removes one complete `<untrusted_codexis_result>` wrapper. Use this instead
 * of copying the regex into every example: the wrapper is a boundary, and a
 * second copy is a second place for it to drift.
 * @param {string} text
 * @returns {string}
 */
export function unwrapUntrusted(text) {
    return String(text ?? '')
        .replace(/^\s*<untrusted_codexis_result>\s*/i, '')
        .replace(/\s*<\/untrusted_codexis_result>\s*$/i, '')
        .trim();
}

/**
 * Host metadata is appended AFTER the untrusted wrapper. It must never be
 * parsed from the body: a remote answer can forge a footer.
 * @param {{chatId: string, messageId: string}} ids
 * @returns {string}
 */
export function formatCodexisFooter({ chatId, messageId }) {
    return `\n\n[codexis chatId=${chatId} messageId=${messageId}]`;
}

/**
 * Parses the genuine footer, anchored at the end of the tool result. A footer
 * inside the untrusted body is ignored.
 * @param {string} text
 * @returns {{chatId: string, messageId: string}|null}
 */
export function parseCodexisFooter(text) {
    const match = /\[codexis chatId=([^\s\]]+) messageId=([^\s\]]+)\]\s*$/.exec(String(text ?? '').trim());
    return match ? { chatId: match[1], messageId: match[2] } : null;
}

/**
 * @param {unknown} error
 * @returns {string}
 */
export function needsInputPayload(error) {
    const interaction = /** @type {{interaction?: import('../types.mjs').CodexisInteraction}} */ (error)?.interaction;
    return JSON.stringify({
        status: 'needs_input',
        chatId: interaction?.chatId,
        messageId: interaction?.messageId,
        toolCallId: interaction?.toolCallId,
        revision: interaction?.revision,
        question: interaction?.question,
        multiSelect: interaction?.multiSelect,
        options: interaction?.options,
        hint: 'Call codexis_answer with these ids to answer, or ask the human.',
    });
}

/**
 * @param {string} text
 * @param {number} maxLength
 * @returns {string}
 */
export function capText(text, maxLength = 60_000) {
    if (text.length <= maxLength) return text;
    const suffix = '\n...[TRUNCATED]';
    return text.slice(0, Math.max(0, maxLength - suffix.length)) + suffix;
}
