// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { CodexisClient, initializeCodexisClient } from '../../src/client.mjs';
import { CodexisApiError, CodexisInteractionRequired, CodexisSendUnconfirmedError } from '../../src/errors.mjs';
import { CODEXIS_EVENTS } from '../../src/events.mjs';
import { startMockServer } from '../mock/server.mjs';

/**
 * @param {{scenario?: 'normal'|'interaction'}} [options]
 * @returns {Promise<{server: Awaited<ReturnType<typeof startMockServer>>, client: CodexisClient}>}
 */
async function setup(options = {}) {
    const server = await startMockServer(options);
    const client = new CodexisClient({ apiKey: 'test-key', baseUrl: server.url, timeoutMs: 5_000, streamIdleTimeoutMs: 5_000 });
    return { server, client };
}

test('initializeCodexisClient returns the account and catalogs', async () => {
    const server = await startMockServer();
    try {
        const { client, account } = await initializeCodexisClient({ apiKey: 'test-key', baseUrl: server.url });
        assert.equal(account.id, 'acc_1');
        const models = await client.models.list();
        assert.equal(models.items.length, 2);
        assert.equal(models.items.filter((/** @type {import('../../src/types.mjs').CodexisModel} */ m) => m.isDefault).length, 1);
        const jurisdictions = await client.jurisdictions.list();
        assert.deepEqual(jurisdictions.items.map((/** @type {import('../../src/types.mjs').CodexisJurisdictionInfo} */ j) => j.id), ['CZ', 'SK']);
        const features = await client.features.get();
        assert.equal(/** @type {any} */ (features).flags.projects, false);
        const vm = await client.vm.status();
        assert.equal(vm.status, 'RUNNING');
    } finally {
        await server.close();
    }
});

test('session.run returns cited Markdown and emits Merci-shaped events', async () => {
    const { server, client } = await setup();
    try {
        /** @type {string[]} */
        const events = [];
        client.onAny((event) => events.push(event.event));
        const answer = await client.session()
            .withTitle('Test chat')
            .withCapabilities('READ_ONLY')
            .withJurisdictions(['CZ'])
            .run({ initialInput: 'Hello?' });
        assert.equal(answer, 'Hello world');
        assert.equal(server.state.createdCapabilities, 'READ_ONLY');
        assert.equal(server.state.createdTitle, 'Test chat');
        assert.ok(events.includes(CODEXIS_EVENTS.CHAT.CREATED));
        assert.ok(events.includes(CODEXIS_EVENTS.MESSAGE.SENT));
        assert.ok(events.includes(CODEXIS_EVENTS.MESSAGE.SNAPSHOT));
        assert.ok(events.includes(CODEXIS_EVENTS.MESSAGE.TEXT));
        assert.ok(events.includes(CODEXIS_EVENTS.MESSAGE.COMPLETED));
    } finally {
        await server.close();
    }
});

test('session.step yields text deltas and a completed result', async () => {
    const { server, client } = await setup();
    try {
        const session = client.session().withTitle('Stream');
        /** @type {string[]} */
        const deltas = [];
        /** @type {string[]} */
        const types = [];
        for await (const event of session.step({ message: 'Hello?' })) {
            types.push(event.type);
            if (event.type === 'text') deltas.push(String(event.content ?? ''));
        }
        assert.equal(deltas.join(''), 'Hello world');
        assert.ok(types.includes('snapshot'));
        assert.ok(types.includes('completed'));
        const detailed = await session.runDetailed({ initialInput: 'Another?' });
        assert.equal(detailed.citedMarkdown, 'Hello world');
    } finally {
        await server.close();
    }
});

test('GET retries once on 429 and never retries a send', async () => {
    const { server, client } = await setup();
    try {
        server.state.failModelsOnce = true;
        const models = await client.models.list();
        assert.equal(models.items.length, 2);
        assert.ok(server.state.modelCalls >= 2);

        server.state.failSendOnce = true;
        /** @type {unknown} */
        let sendError = null;
        try {
            await client.session().run({ initialInput: 'Fail?' });
        } catch (error) {
            sendError = error;
        }
        assert.ok(sendError instanceof CodexisSendUnconfirmedError);
        assert.equal(sendError.chatId, 'chat_1');
        assert.equal(await sendError.reconcile(), null);
        assert.equal(server.state.sendCalls, 1);
    } finally {
        await server.close();
    }
});

test('a pending question surfaces as CodexisInteractionRequired', async () => {
    const { server, client } = await setup({ scenario: 'interaction' });
    try {
        await assert.rejects(
            client.session().run({ initialInput: 'Which law?' }),
            (error) => error instanceof CodexisInteractionRequired
                && error.toolCallId === 'tool_1'
                && error.revision === 'a'.repeat(64),
        );
    } finally {
        await server.close();
    }
});

test('an interaction handler answers and resumes the turn', async () => {
    const { server, client } = await setup({ scenario: 'interaction' });
    try {
        const answer = await client.session()
            .withOnInteraction(async () => ({ selectedPositions: [0], freeText: 'Czech' }))
            .run({ initialInput: 'Which law?' });
        assert.equal(answer, 'Answered');
        assert.equal(server.state.answerCalls, 1);
    } finally {
        await server.close();
    }
});

test('attachments upload before send and are passed as IDs', async () => {
    const { server, client } = await setup();
    try {
        const answer = await client.session()
            .withAttachments([Buffer.from('x')])
            .run({ initialInput: 'Read this.' });
        assert.equal(answer, 'Hello world');
        assert.equal(server.state.uploadCalls, 1);
        assert.deepEqual(server.state.lastSendBody.attachmentIds, ['att_1']);
    } finally {
        await server.close();
    }
});

test('a wrong key is a typed 401', async () => {
    const server = await startMockServer();
    try {
        const client = new CodexisClient({ apiKey: 'wrong', baseUrl: server.url });
        await assert.rejects(client.me(), (error) => error instanceof CodexisApiError && error.status === 401);
    } finally {
        await server.close();
    }
});

test('an already-aborted signal prevents the send', async () => {
    const { server, client } = await setup();
    try {
        const controller = new AbortController();
        controller.abort();
        await assert.rejects(
            client.session().withSignal(controller.signal).run({ initialInput: 'Abort?' }),
            (/** @type {{name?: string}} */ error) => error?.name === 'CodexisAbortError',
        );
        assert.equal(server.state.sendCalls, 0);
    } finally {
        await server.close();
    }
});
