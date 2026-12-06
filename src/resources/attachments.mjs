// @ts-check
/**
 * @file Attachment and binary content resources.
 * @version 0.1.0
 */

import { fileName, request, toBlob } from '../transport/request.mjs';
import { CodexisConfigurationError } from '../errors.mjs';

/** @typedef {import('../types.mjs').CodexisAttachment} CodexisAttachment */

/**
 * @param {import('../client.mjs').CodexisClient} client
 */
export function createAttachmentResources(client) {
    return {
        attachments: {
            /**
             * Uploads one file. v2 accepts one file per multipart request.
             * @param {{file: string|Buffer|Uint8Array|Blob, fileName?: string}} input
             * @param {{signal?: AbortSignal|null}} [options]
             * @returns {Promise<CodexisAttachment>}
             */
            upload: async ({ file, fileName: explicitName }, options = {}) => {
                if (file === undefined || file === null) {
                    throw new CodexisConfigurationError({ message: 'attachments.upload requires a file.', option: 'file' });
                }
                const blob = await toBlob({ value: file });
                const name = explicitName ?? await fileName({ value: file });
                const form = new FormData();
                form.append('file', blob, name);
                return request({
                    client,
                    method: 'POST',
                    path: '/api/v2/attachments',
                    body: form,
                    signal: options.signal ?? null,
                });
            },
            /** @param {string} attachmentId @param {{signal?: AbortSignal|null}} [options] @returns {Promise<CodexisAttachment>} */
            get: (attachmentId, options = {}) => request({
                client,
                method: 'GET',
                path: `/api/v2/attachments/${encodeURIComponent(attachmentId)}`,
                signal: options.signal ?? null,
            }),
            /** @param {string} attachmentId @param {{signal?: AbortSignal|null}} [options] @returns {Promise<Buffer>} */
            download: (attachmentId, options = {}) => request({
                client,
                method: 'GET',
                path: `/api/v2/attachments/${encodeURIComponent(attachmentId)}/content`,
                responseType: 'buffer',
                timeoutMs: 120_000,
                maxBodyBytes: 50 * 1024 * 1024,
                signal: options.signal ?? null,
            }),
            /** @param {string} attachmentId @param {{signal?: AbortSignal|null}} [options] @returns {Promise<null>} */
            delete: (attachmentId, options = {}) => request({
                client,
                method: 'DELETE',
                path: `/api/v2/attachments/${encodeURIComponent(attachmentId)}`,
                signal: options.signal ?? null,
            }),
        },
    };
}
