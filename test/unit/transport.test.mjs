// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUrl, normalizeBaseUrl } from '../../src/transport/url.mjs';
import { buildHeaders } from '../../src/transport/headers.mjs';
import { redactUrl, scrubSecrets } from '../../src/transport/redact.mjs';
import { readBodyBufferCappedResult } from '../../src/transport/body.mjs';

test('normalizeBaseUrl accepts an origin and rejects a path', () => {
    assert.equal(normalizeBaseUrl({ baseUrl: 'https://vm.codexis.ai/' }), 'https://vm.codexis.ai');
    assert.throws(() => normalizeBaseUrl({ baseUrl: 'https://vm.codexis.ai/api/v2' }), /origin only/);
    assert.throws(() => normalizeBaseUrl({ baseUrl: 'https://user:pass@vm.codexis.ai' }), /userinfo/);
});

test('buildUrl joins path and query', () => {
    const url = buildUrl({ baseUrl: 'https://vm.codexis.ai', path: '/api/v2/chats', query: { limit: 5, cursor: null } });
    assert.equal(url, 'https://vm.codexis.ai/api/v2/chats?limit=5');
});

test('redaction removes credentials', () => {
    assert.equal(redactUrl('https://user:pass@vm.codexis.ai/api/v2?x=1'), 'https://vm.codexis.ai');
    const redacted = scrubSecrets('Authorization: Bearer abc123 and api_key=secret');
    assert.ok(!redacted.includes('abc123'));
    assert.ok(!redacted.includes('secret'));
    assert.ok(redacted.includes('[REDACTED]'));
});

test('the client key wins over an extra header', () => {
    const headers = buildHeaders({ apiKey: 'real-key', headers: { 'X-Api-Key': 'other-key' } });
    assert.equal(headers.get('X-Api-Key'), 'real-key');
});

test('binary body reads stop at the cap instead of buffering the whole response', async () => {
    const stream = new ReadableStream({
        start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]));
            controller.enqueue(new Uint8Array([4, 5, 6]));
            controller.close();
        },
    });
    const result = await readBodyBufferCappedResult({ response: new Response(stream), maxBytes: 4 });
    assert.equal(result.truncated, true);
    assert.equal(result.buffer.length, 4);
});
