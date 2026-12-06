// @ts-check
/**
 * @file Merci tool definitions for direct Codexis calls.
 * @version 0.1.0
 *
 * The subagent profile is the primary integration. These tools exist for hosts
 * that want the Merci model to keep control: ask, answer a pending question,
 * read status, and (opt-in) upload a file.
 */

import { capText, formatCodexisFooter, formatResult, wrapUntrusted } from './format.mjs';

/** @typedef {import('../client.mjs').CodexisClient} CodexisClient */
/** @typedef {import('../types.mjs').CodexisChatOptions} CodexisChatOptions */

/**
 * @typedef {Object} CodexisToolsOptions
 * @property {CodexisClient} client
 * @property {CodexisChatOptions} [defaultChat]
 * @property {boolean} [allowUpload]
 * @property {number} [maxTextLength]
 * @property {boolean} [allowChatOverride] - Let the model continue any chat ID. Default false.
 * @property {boolean} [allowModelOverrides] - Let the model choose model, jurisdictions or web search. Default false.
 */

/**
 * @param {CodexisToolsOptions} options
 * @returns {Array<Record<string, unknown>>}
 */
export function createCodexisTools({ client, defaultChat = {}, allowUpload = false, maxTextLength = 60_000, allowChatOverride = false, allowModelOverrides = false }) {
    /** @type {Record<string, unknown>} */
    const askProperties = {
        message: { type: 'string', description: 'The legal question or instruction.' },
    };
    if (allowChatOverride) askProperties.chatId = { type: 'string', description: 'Continue an existing Codexis chat instead of creating one.' };
    if (allowModelOverrides) {
        askProperties.model = { type: 'string', description: 'Optional model ID from codexis.models.list().' };
        askProperties.jurisdictions = {
            type: 'array',
            items: { type: 'string', enum: ['CZ', 'SK', 'EU', 'AT', 'NL', 'FR'] },
            description: 'Optional legal jurisdictions.',
        };
        askProperties.webSearchEnabled = { type: 'boolean', description: 'Enable web search for this chat.' };
    }
    /** @type {Array<Record<string, unknown>>} */
    const tools = [
        {
            name: 'codexis_ask',
            description: 'Ask CODEXIS AI a legal research or document-review question. Returns cited Markdown and the chat/message IDs for the host.',
            parameters: {
                type: 'object',
                additionalProperties: false,
                properties: askProperties,
                required: ['message'],
            },
            /**
             * @param {{args: Record<string, any>, signal?: AbortSignal|null}} arg0
             * @returns {Promise<string>}
             */
            execute: async ({ args, signal = null }) => {
                const session = client.session().withChat(defaultChat).withSignal(signal);
                if (allowChatOverride && args.chatId) session.withChatId(String(args.chatId));
                if (allowModelOverrides && args.model) session.withModel(String(args.model));
                if (allowModelOverrides && Array.isArray(args.jurisdictions)) session.withJurisdictions(args.jurisdictions);
                if (allowModelOverrides && typeof args.webSearchEnabled === 'boolean') session.withWebSearch(args.webSearchEnabled);
                const result = await session.runDetailed({ initialInput: String(args.message ?? '') });
                const body = formatResult(result);
                const footer = formatCodexisFooter({ chatId: result.chatId, messageId: result.messageId });
                return wrapUntrusted(capText(body, maxTextLength)) + footer;
            },
        },
        {
            name: 'codexis_answer',
            description: 'Answer a pending CODEXIS AI question by chatId, messageId, toolCallId and revision. Requires human approval.',
            requiresApproval: true,
            parameters: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    chatId: { type: 'string' },
                    messageId: { type: 'string' },
                    toolCallId: { type: 'string' },
                    revision: { type: 'string', pattern: '^[0-9a-f]{64}$' },
                    selectedPositions: { type: 'array', items: { type: 'integer', minimum: 0 } },
                    freeText: { type: 'string' },
                    attachmentIds: { type: 'array', items: { type: 'string' } },
                },
                required: ['chatId', 'messageId', 'toolCallId', 'revision'],
            },
            /**
             * @param {{args: Record<string, any>}} arg0
             * @returns {Promise<string>}
             */
            execute: async ({ args }) => {
                const ack = await client.interactions.answer(
                    String(args.chatId),
                    String(args.messageId),
                    String(args.toolCallId),
                    {
                        revision: String(args.revision),
                        ...(Array.isArray(args.selectedPositions) ? { selectedPositions: args.selectedPositions } : {}),
                        ...(typeof args.freeText === 'string' ? { freeText: args.freeText } : {}),
                        ...(Array.isArray(args.attachmentIds) ? { attachmentIds: args.attachmentIds } : {}),
                    },
                );
                return JSON.stringify(ack);
            },
        },
        {
            name: 'codexis_status',
            description: 'Read the current status of a CODEXIS AI message. No side effects.',
            parameters: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    chatId: { type: 'string' },
                    messageId: { type: 'string' },
                },
                required: ['chatId', 'messageId'],
            },
            /**
             * @param {{args: Record<string, any>}} arg0
             * @returns {Promise<string>}
             */
            execute: async ({ args }) => {
                const status = await client.messages.status(String(args.chatId), String(args.messageId));
                // The status payload contains the answer parts, so it is remote
                // text too: wrap it before the model sees it.
                return wrapUntrusted(capText(JSON.stringify(status), maxTextLength));
            },
        },
    ];

    if (allowUpload) {
        tools.push({
            name: 'codexis_upload',
            description: 'Upload a local file to CODEXIS AI and return its attachment ID. Requires human approval.',
            requiresApproval: true,
            parameters: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    path: { type: 'string', description: 'Absolute or workspace-relative path to the file.' },
                },
                required: ['path'],
            },
            /**
             * @param {{args: Record<string, any>}} arg0
             * @returns {Promise<string>}
             */
            execute: async ({ args }) => {
                const attachment = await client.attachments.upload({ file: String(args.path) });
                return JSON.stringify(attachment);
            },
        });
    }

    return tools;
}
