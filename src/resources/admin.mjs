// @ts-check
/**
 * @file Project and agent administration resources.
 * @version 0.1.0
 */

import { request } from '../transport/request.mjs';

/**
 * @param {import('../client.mjs').CodexisClient} client
 */
export function createAdminResources(client) {
    return {
        projects: {
            /**
             * @param {{name: string, description?: string, instructions?: string, desktopFolders?: unknown[], driveFolders?: unknown[]}} input
             * @param {{signal?: AbortSignal|null}} [options]
             * @returns {Promise<Record<string, unknown>>}
             */
            create: (input, options = {}) => request({ client, method: 'POST', path: '/api/v2/projects', body: input, signal: options.signal ?? null }),
            /** @param {string} projectId @param {{signal?: AbortSignal|null}} [options] */
            get: (projectId, options = {}) => request({ client, method: 'GET', path: `/api/v2/projects/${encodeURIComponent(projectId)}`, signal: options.signal ?? null }),
            /**
             * @param {string} projectId
             * @param {Record<string, unknown>} input
             * @param {{signal?: AbortSignal|null}} [options]
             */
            update: (projectId, input, options = {}) => request({ client, method: 'PUT', path: `/api/v2/projects/${encodeURIComponent(projectId)}`, body: input, signal: options.signal ?? null }),
            /** @param {string} projectId @param {{signal?: AbortSignal|null}} [options] */
            delete: (projectId, options = {}) => request({ client, method: 'DELETE', path: `/api/v2/projects/${encodeURIComponent(projectId)}`, signal: options.signal ?? null }),
            /** @param {{limit?: number, cursor?: string|null, signal?: AbortSignal|null}} [options] */
            list: (options = {}) => request({
                client,
                method: 'GET',
                path: '/api/v2/projects',
                query: { limit: options.limit, cursor: options.cursor },
                signal: options.signal ?? null,
            }),
            /** @param {string} projectId @param {{limit?: number, cursor?: string|null, signal?: AbortSignal|null}} [options] */
            chats: (projectId, options = {}) => request({
                client,
                method: 'GET',
                path: `/api/v2/projects/${encodeURIComponent(projectId)}/chats`,
                query: { limit: options.limit, cursor: options.cursor },
                signal: options.signal ?? null,
            }),
        },

        agents: {
            /** @param {Record<string, unknown>} input @param {{signal?: AbortSignal|null}} [options] */
            create: (input, options = {}) => request({ client, method: 'POST', path: '/api/v2/agents', body: input, signal: options.signal ?? null }),
            /** @param {string} agentId @param {{signal?: AbortSignal|null}} [options] */
            get: (agentId, options = {}) => request({ client, method: 'GET', path: `/api/v2/agents/${encodeURIComponent(agentId)}`, signal: options.signal ?? null }),
            /** @param {string} agentId @param {Record<string, unknown>} input @param {{signal?: AbortSignal|null}} [options] */
            update: (agentId, input, options = {}) => request({ client, method: 'PUT', path: `/api/v2/agents/${encodeURIComponent(agentId)}`, body: input, signal: options.signal ?? null }),
            /** @param {string} agentId @param {{signal?: AbortSignal|null}} [options] */
            delete: (agentId, options = {}) => request({ client, method: 'DELETE', path: `/api/v2/agents/${encodeURIComponent(agentId)}`, signal: options.signal ?? null }),
            /** @param {{limit?: number, cursor?: string|null, search?: string|null, signal?: AbortSignal|null}} [options] */
            list: (options = {}) => request({
                client,
                method: 'GET',
                path: '/api/v2/agents',
                query: { limit: options.limit, cursor: options.cursor, search: options.search },
                signal: options.signal ?? null,
            }),
        },
    };
}
