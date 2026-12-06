// @ts-check
/**
 * @file URL construction for the Codexis API.
 * @version 0.1.0
 *
 * `baseUrl` is the origin (`https://vm.codexis.ai`). Resources own their API
 * prefix (`/api/v2`, `/api/v1`), so a base URL that already carries a path is a
 * configuration error rather than a silent `/api/v2/api/v2`.
 */

import { CodexisConfigurationError } from '../errors.mjs';
import { redactUrl } from './redact.mjs';

/**
 * Validates and normalizes the origin.
 * @param {{baseUrl?: string|null}} [arg0]
 * @returns {string}
 */
export function normalizeBaseUrl({ baseUrl = null } = {}) {
    const raw = String(baseUrl ?? 'https://vm.codexis.ai').trim();
    /** @type {URL} */
    let parsed;
    try {
        parsed = new URL(raw);
    } catch {
        throw new CodexisConfigurationError({ message: `Invalid baseUrl '${redactUrl(raw)}': an absolute URL is required.`, option: 'baseUrl' });
    }
    if (parsed.username || parsed.password) {
        throw new CodexisConfigurationError({ message: `Invalid baseUrl '${redactUrl(raw)}': userinfo is not supported.`, option: 'baseUrl' });
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new CodexisConfigurationError({ message: `Invalid baseUrl '${redactUrl(raw)}': http(s) is required.`, option: 'baseUrl' });
    }
    const path = parsed.pathname.replace(/\/+$/, '');
    if (path !== '') {
        throw new CodexisConfigurationError({ message: `Invalid baseUrl '${redactUrl(raw)}': pass the origin only, without '${path}'.`, option: 'baseUrl' });
    }
    if (parsed.search || parsed.hash) {
        throw new CodexisConfigurationError({ message: `Invalid baseUrl '${redactUrl(raw)}': query and hash are not supported.`, option: 'baseUrl' });
    }
    return `${parsed.protocol}//${parsed.host}`;
}

/**
 * Joins an origin, a path and a query object.
 * @param {{baseUrl: string, path: string, query?: Record<string, string|number|boolean|undefined|null>|null}} arg0
 * @returns {string}
 */
export function buildUrl({ baseUrl, path, query = null }) {
    const normalized = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(`${baseUrl}${normalized}`);
    for (const [key, value] of Object.entries(query ?? {})) {
        if (value === undefined || value === null || value === '') continue;
        url.searchParams.set(key, String(value));
    }
    return url.toString();
}

/**
 * URL-encodes one path segment.
 * @param {string} value
 * @returns {string}
 */
export function segment(value) {
    return encodeURIComponent(String(value));
}
