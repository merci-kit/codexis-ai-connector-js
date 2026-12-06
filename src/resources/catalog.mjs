// @ts-check
/**
 * @file Identity, model, jurisdiction, tool and feature resources.
 * @version 0.1.0
 */

import { request } from '../transport/request.mjs';

/**
 * @param {import('../client.mjs').CodexisClient} client
 * @returns {{
 *   me: (options?: {signal?: AbortSignal|null}) => Promise<import('../types.mjs').CodexisAccount>,
 *   models: {
 *     list: (options?: {limit?: number, cursor?: string|null, signal?: AbortSignal|null}) => Promise<{items: import('../types.mjs').CodexisModel[], nextCursor: string|null}>,
 *     get: (modelId: string, options?: {signal?: AbortSignal|null}) => Promise<import('../types.mjs').CodexisModelConfiguration>,
 *     configure: (modelId: string, options: {fields: Record<string, string>, signal?: AbortSignal|null}) => Promise<import('../types.mjs').CodexisModelConfiguration>
 *   },
 *   jurisdictions: { list: (options?: {limit?: number, cursor?: string|null, signal?: AbortSignal|null}) => Promise<{items: import('../types.mjs').CodexisJurisdictionInfo[], nextCursor: string|null}> },
 *   tools: { list: (options?: {limit?: number, cursor?: string|null, signal?: AbortSignal|null}) => Promise<{items: import('../types.mjs').CodexisTool[], nextCursor: string|null}> },
 *   features: { get: (options?: {signal?: AbortSignal|null}) => Promise<Record<string, unknown>> }
 * }}
 */
export function createCatalogResources(client) {
    return {
        /** @param {{signal?: AbortSignal|null}} [options] @returns {Promise<import('../types.mjs').CodexisAccount>} */
        me: (options = {}) => request({ client, method: 'GET', path: '/api/v2/me', signal: options.signal ?? null }),

        models: {
            /** @param {{limit?: number, cursor?: string|null, signal?: AbortSignal|null}} [options] */
            list: (options = {}) => request({
                client,
                method: 'GET',
                path: '/api/v2/models',
                query: { limit: options.limit, cursor: options.cursor },
                signal: options.signal ?? null,
            }),
            /** @param {string} modelId @param {{signal?: AbortSignal|null}} [options] */
            get: (modelId, options = {}) => request({
                client,
                method: 'GET',
                path: `/api/v2/models/${encodeURIComponent(modelId)}`,
                signal: options.signal ?? null,
            }),
            /** @param {string} modelId @param {{fields: Record<string, string>, signal?: AbortSignal|null}} options */
            configure: (modelId, options) => request({
                client,
                method: 'POST',
                path: `/api/v2/models/${encodeURIComponent(modelId)}/configuration`,
                body: { fields: options.fields },
                signal: options.signal ?? null,
            }),
        },

        jurisdictions: {
            /** @param {{limit?: number, cursor?: string|null, signal?: AbortSignal|null}} [options] */
            list: (options = {}) => request({
                client,
                method: 'GET',
                path: '/api/v2/jurisdictions',
                query: { limit: options.limit, cursor: options.cursor },
                signal: options.signal ?? null,
            }),
        },

        tools: {
            /** @param {{limit?: number, cursor?: string|null, signal?: AbortSignal|null}} [options] */
            list: (options = {}) => request({
                client,
                method: 'GET',
                path: '/api/v2/tools',
                query: { limit: options.limit, cursor: options.cursor },
                signal: options.signal ?? null,
            }),
        },

        features: {
            /** @param {{signal?: AbortSignal|null}} [options] */
            get: (options = {}) => request({ client, method: 'GET', path: '/api/v2/me/features', signal: options.signal ?? null }),
        },
    };
}
