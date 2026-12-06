// @ts-check
/**
 * @file Credential redaction.
 * @version 0.1.0
 *
 * Adapted from Merci SDK `lib/support/redact.mjs` (Apache-2.0) so the core stays
 * dependency-free. Keep the shapes aligned with the upstream helper.
 */

/**
 * The origin of a URL; userinfo, path, query and fragment are dropped.
 * @param {unknown} url
 * @returns {string}
 */
export function redactUrl(url) {
    try {
        const parsed = new URL(String(url ?? ''));
        return `${parsed.protocol}//${parsed.host}`;
    } catch {
        return '[invalid-url]';
    }
}

const SECRET_RE = new RegExp([
    String.raw`\bBearer\s+[A-Za-z0-9._~+/=:-]{1,512}`,
    String.raw`(?<=\/\/)[^\s\/@?#"'<>]{1,256}@`,
    String.raw`\bsk-[A-Za-z0-9_-]{1,512}`,
    String.raw`\bAIza[A-Za-z0-9_-]{1,512}`,
    String.raw`\bAKIA[A-Z0-9]{1,512}`,
    String.raw`\bghp_[A-Za-z0-9]{1,512}`,
    String.raw`\bxox[bp]-[A-Za-z0-9-]{1,512}`,
    String.raw`(["']?\b[A-Za-z0-9_]{0,64}(?:key|secret|token|password|passwd)["']?[=:])(\"[^\"\n]{0,512}\"|'[^'\n]{0,512}'|[^\s&,;\"'}\]]{1,512})`,
].join('|'), 'gi');

/**
 * Removes credential shapes from a free-text value.
 * @param {unknown} text
 * @returns {string}
 */
export function scrubSecrets(text) {
    const source = String(text ?? '');
    if (!source) return source;
    return source.replace(SECRET_RE, (match, pairKey, pairValue) => {
        if (pairKey) {
            const quote = String(pairValue).startsWith('"') || String(pairValue).startsWith("'") ? String(pairValue)[0] : '';
            if (String(pairValue) === `${quote}[REDACTED]${quote}`) return match;
            return `${pairKey}${quote}[REDACTED]${quote}`;
        }
        if (/^Bearer/i.test(match)) return 'Bearer [REDACTED]';
        if (/^sk-/i.test(match)) return 'sk-[REDACTED]';
        if (/^(AIza|AKIA|ghp_|xox[bp]-)/i.test(match)) return `${match.slice(0, 4)}[REDACTED]`;
        return '';
    });
}

/**
 * Returns a copy of the headers with credentials removed.
 * @param {Headers|Array<[string, string]>|Record<string, string|undefined>|undefined} headers
 * @returns {Record<string, string>}
 */
export function redactHeaders(headers) {
    /** @type {Record<string, string>} */
    const out = {};
    if (!headers) return out;
    /** @type {[string, string][]} */
    let entries = [];
    if (typeof Headers !== 'undefined' && headers instanceof Headers) entries = [...headers.entries()];
    else if (Array.isArray(headers)) entries = headers.map(([k, v]) => [String(k), String(v)]);
    else entries = Object.entries(headers).map(([k, v]) => [k, String(v ?? '')]);
    for (const [key, value] of entries) {
        const lower = key.toLowerCase();
        if (lower === 'x-api-key' || lower === 'authorization' || lower === 'proxy-authorization') {
            out[key] = '[REDACTED]';
        } else {
            out[key] = scrubSecrets(value);
        }
    }
    return out;
}
