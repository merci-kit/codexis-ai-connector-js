// @ts-check
/**
 * @file Header construction.
 * @version 0.1.0
 */

/**
 * @param {{apiKey: string, json?: boolean, accept?: string|null, userAgent?: string, headers?: Record<string, string|undefined|null>|null}} arg0
 * @returns {Headers}
 */
export function buildHeaders({ apiKey, json = true, accept = 'application/json', userAgent = 'merci-codexis/0.1.0', headers = null }) {
    const result = new Headers();
    if (json) result.set('Content-Type', 'application/json');
    if (accept) result.set('Accept', accept);
    if (userAgent) result.set('User-Agent', userAgent);
    for (const [name, value] of Object.entries(headers ?? {})) {
        if (value === undefined || value === null) continue;
        result.set(name, value);
    }
    // The client's key wins over any extra header; a caller must not replace it.
    if (apiKey) result.set('X-Api-Key', apiKey);
    return result;
}
