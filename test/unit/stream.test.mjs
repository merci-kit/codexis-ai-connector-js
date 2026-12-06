// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { PartTracker } from '../../src/stream.mjs';

/** @param {Partial<import('../../src/types.mjs').CodexisMessageSnapshot>} value */
function snapshot(value) {
    return /** @type {import('../../src/types.mjs').CodexisMessageSnapshot} */ ({
        chatId: 'c',
        messageId: 'm',
        execution: { state: 'running' },
        message: { chatId: 'c', messageId: 'm', role: 'assistant', createdAt: '', streaming: true, status: 'streaming', parts: [] },
        subagents: { items: [], nextCursor: null },
        ...value,
    });
}

test('PartTracker emits text deltas and a replace', () => {
    const tracker = new PartTracker();
    const first = tracker.apply(snapshot({
        message: { chatId: 'c', messageId: 'm', role: 'assistant', createdAt: '', streaming: true, status: 'streaming', parts: [{ type: 'text', partId: 'p1', text: 'Hello', citedMarkdown: 'Hello', citations: [] }] },
    }));
    assert.equal(first[0].type, 'text');
    assert.equal(first[0].content, 'Hello');

    const second = tracker.apply(snapshot({
        message: { chatId: 'c', messageId: 'm', role: 'assistant', createdAt: '', streaming: true, status: 'streaming', parts: [{ type: 'text', partId: 'p1', text: 'Hello world', citedMarkdown: 'Hello world', citations: [] }] },
    }));
    assert.equal(second[0].type, 'text');
    assert.equal(second[0].content, ' world');

    const third = tracker.apply(snapshot({
        message: { chatId: 'c', messageId: 'm', role: 'assistant', createdAt: '', streaming: true, status: 'streaming', parts: [{ type: 'text', partId: 'p1', text: 'Bye', citedMarkdown: 'Bye', citations: [] }] },
    }));
    assert.equal(third[0].type, 'text_replace');
    assert.equal(third[0].text, 'Bye');
});

test('PartTracker deduplicates citations and emits tools once', () => {
    const tracker = new PartTracker();
    const textPart = /** @type {import('../../src/types.mjs').CodexisPart} */ ({ type: 'text', partId: 'p1', text: 'A', citedMarkdown: 'A', citations: [{ citationId: 'c1', source: { type: 'URL', url: 'https://x' } }] });
    const toolPart = /** @type {import('../../src/types.mjs').CodexisPart} */ ({ type: 'tool', partId: 't1', toolCallId: 'tool_1', toolName: 'ask_question', state: 'PENDING', startedAt: '', completedAt: null, input: { type: 'ask_question' }, output: [], sources: [] });
    const first = tracker.apply(snapshot({
        message: { chatId: 'c', messageId: 'm', role: 'assistant', createdAt: '', streaming: true, status: 'streaming', parts: [textPart, toolPart] },
    }));
    assert.ok(first.some((event) => event.type === 'citation'));
    assert.ok(first.some((event) => event.type === 'tool'));
    const second = tracker.apply(snapshot({
        message: { chatId: 'c', messageId: 'm', role: 'assistant', createdAt: '', streaming: true, status: 'streaming', parts: [textPart, toolPart] },
    }));
    assert.equal(second.length, 0);
});
