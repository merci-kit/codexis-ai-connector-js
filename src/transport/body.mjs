// @ts-check
/**
 * @file Bounded response-body readers.
 * @version 0.1.0
 *
 * Adapted from Merci SDK `lib/support/body.mjs` (Apache-2.0): stop at the cap,
 * cancel the rest, and report whether the body was actually cut.
 */

/**
 * @param {{response: Response, maxBytes: number, probe?: boolean}} arg0
 * @returns {Promise<{bytes: Uint8Array, truncated: boolean}>}
 */
async function readBodyCapped({ response, maxBytes, probe = false }) {
    const body = /** @type {ReadableStream<Uint8Array>|null} */ (response.body);
    if (!body || typeof body.getReader !== 'function') {
        const text = await response.text();
        return { bytes: new TextEncoder().encode(text), truncated: false };
    }
    const reader = body.getReader();
    /** @type {Uint8Array[]} */
    const chunks = [];
    let total = 0;
    let truncated = false;
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            const chunk = /** @type {Uint8Array} */ (value);
            if (probe ? total + chunk.length > maxBytes : total + chunk.length >= maxBytes) {
                chunks.push(chunk.subarray(0, Math.max(0, maxBytes - total)));
                total = maxBytes;
                truncated = true;
                await reader.cancel().catch(() => { /* already gone */ });
                break;
            }
            chunks.push(chunk);
            total += chunk.length;
            if (probe && total === maxBytes) {
                for (;;) {
                    const next = await reader.read();
                    if (next.done) break;
                    if (next.value && next.value.length > 0) {
                        truncated = true;
                        break;
                    }
                }
                if (truncated) await reader.cancel().catch(() => { /* already gone */ });
                break;
            }
        }
    } finally {
        try { reader.releaseLock(); } catch { /* a pending read owns the lock */ }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
    }
    return { bytes: merged, truncated };
}

/**
 * @param {{response: Response, maxBytes: number}} arg0
 * @returns {Promise<{text: string, truncated: boolean}>}
 */
export async function readBodyTextCappedResult({ response, maxBytes }) {
    const result = await readBodyCapped({ response, maxBytes, probe: true });
    return { text: new TextDecoder().decode(result.bytes), truncated: result.truncated };
}

/**
 * @param {{response: Response, maxBytes: number}} arg0
 * @returns {Promise<string>}
 */
export async function readBodyTextCapped({ response, maxBytes }) {
    return new TextDecoder().decode((await readBodyCapped({ response, maxBytes, probe: false })).bytes);
}

/**
 * @param {{response: Response, maxBytes: number}} arg0
 * @returns {Promise<{buffer: Buffer, truncated: boolean}>}
 */
export async function readBodyBufferCappedResult({ response, maxBytes }) {
    const result = await readBodyCapped({ response, maxBytes, probe: true });
    return { buffer: Buffer.from(result.bytes), truncated: result.truncated };
}
