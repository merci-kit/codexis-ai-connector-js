// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSse, withIdleTimeout } from '../../src/transport/sse.mjs';
import { CodexisTimeoutError } from '../../src/errors.mjs';

/** @param {string[]} chunks */
async function* text(chunks) {
    for (const chunk of chunks) yield chunk;
}

test('parseSse handles CRLF, comments and multi-line data', async () => {
    const frames = [];
    for await (const frame of parseSse(text([
        ': keepalive\r\n',
        'event: snapshot\r\n',
        'data: {"a":1}\r\n',
        '\r\n',
        'data: line one\n',
        'data: line two\n',
        '\n',
    ]))) {
        frames.push(frame);
    }
    assert.equal(frames.length, 2);
    assert.deepEqual(frames[0], { event: 'snapshot', data: '{"a":1}' });
    assert.deepEqual(frames[1], { event: null, data: 'line one\nline two' });
});

test('parseSse handles a split CRLF across chunks', async () => {
    const frames = [];
    for await (const frame of parseSse(text(['data: one\r', '\ndata: two\r\n\r\n']))) {
        frames.push(frame);
    }
    assert.equal(frames.length, 1);
    assert.equal(frames[0].data, 'one\ntwo');
});

test('withIdleTimeout throws when no chunk arrives', async () => {
    /** @type {AsyncGenerator<string>} */
    const slow = (async function* () {
        await new Promise((resolve) => setTimeout(resolve, 50));
        yield 'late';
    })();
    await assert.rejects(async () => {
        for await (const _ of withIdleTimeout(slow, { timeoutMs: 5 })) {
            // consume
        }
    }, (error) => error instanceof CodexisTimeoutError);
});
