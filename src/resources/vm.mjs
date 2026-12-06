// @ts-check
/**
 * @file VM lifecycle resources (API v1; v2 has no VM endpoints).
 * @version 0.1.0
 */

import { request } from '../transport/request.mjs';
import { sleep } from '../transport/request.mjs';
import { CodexisTimeoutError } from '../errors.mjs';

/**
 * @param {import('../client.mjs').CodexisClient} client
 */
export function createVmResources(client) {
    return {
        vm: {
            /** @param {{signal?: AbortSignal|null}} [options] @returns {Promise<{status: string}>} */
            status: (options = {}) => request({ client, method: 'GET', path: '/api/v1/vm', signal: options.signal ?? null }),
            /** @param {{signal?: AbortSignal|null}} [options] @returns {Promise<{status: string}>} */
            start: (options = {}) => request({ client, method: 'POST', path: '/api/v1/vm/start', signal: options.signal ?? null }),
            /** @param {{signal?: AbortSignal|null}} [options] @returns {Promise<{status: string}>} */
            stop: (options = {}) => request({ client, method: 'POST', path: '/api/v1/vm/stop', signal: options.signal ?? null }),
            /**
             * Polls until the VM reaches `state`.
             * @param {'RUNNING'|'STOPPED'} state
             * @param {{timeoutMs?: number, intervalMs?: number, signal?: AbortSignal|null}} [options]
             * @returns {Promise<{status: string}>}
             */
            waitFor: async (state, options = {}) => {
                const timeoutMs = options.timeoutMs ?? 120_000;
                const intervalMs = options.intervalMs ?? 2_000;
                const startedAt = Date.now();
                for (;;) {
                    const current = await request({ client, method: 'GET', path: '/api/v1/vm', signal: options.signal ?? null });
                    if (current?.status === state) return current;
                    if (Date.now() - startedAt > timeoutMs) {
                        throw new CodexisTimeoutError({ message: `VM did not reach ${state} within ${timeoutMs} ms.`, timeoutMs });
                    }
                    await sleep({ ms: intervalMs, signal: options.signal ?? null });
                }
            },
        },
    };
}
