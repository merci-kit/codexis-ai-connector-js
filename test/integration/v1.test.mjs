// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { CodexisClient } from '../../src/client.mjs';
import { encodeWorkspacePath } from '../../src/resources/v1.mjs';
import { startMockServer } from '../mock/server.mjs';

async function setup() {
    const server = await startMockServer();
    const client = new CodexisClient({ apiKey: 'test-key', baseUrl: server.url, timeoutMs: 5_000, streamIdleTimeoutMs: 5_000 });
    return { server, client };
}

test('v1 catalogs and chat lifecycle work against the mock server', async () => {
    const { server, client } = await setup();
    try {
        const models = await client.v1.models.list();
        assert.equal(models[0]?.id, 'MODEL_V1');
        assert.equal((await client.v1.jurisdictions.list())[0]?.id, 'CZ');
        assert.equal((await client.v1.skills.list())[0]?.id, 'skill-1');
        assert.equal((await client.v1.agents.list())[0]?.id, 'agent-1');

        const receipt = await client.v1.chats.send({ input: 'Hello v1?', jurisdictions: ['CZ'] });
        assert.equal(receipt.status, 'in_progress');
        assert.equal(receipt.chatId, 'v1_chat_1');
        assert.equal(server.state.v1LastBody.input, 'Hello v1?');

        /** @type {Array<{event: string, data: any}>} */
        const frames = [];
        for await (const frame of client.v1.chats.streamMessage(receipt.chatId, receipt.id)) frames.push(frame);
        assert.deepEqual(frames.map((frame) => frame.event), ['message', 'completed']);
        assert.equal(frames[1].data.text, 'V1 answer');

        const final = await client.v1.chats.getMessage(receipt.chatId, receipt.id);
        assert.equal(final.text, 'V1 answer');

        const page = await client.v1.chats.list({ limit: 10 });
        assert.equal(page.chats.length, 1);
        assert.equal(page.limit, 10);

        const detail = await client.v1.chats.get(receipt.chatId);
        assert.equal(detail.chat.chatId, receipt.chatId);
        assert.equal(detail.messages.length, 1);

        const stopped = await client.v1.chats.stop(receipt.chatId);
        assert.equal(stopped.chatId, receipt.chatId);

        /** @type {Array<{event: string, data: any}>} */
        const chatFrames = [];
        for await (const frame of client.v1.chats.streamChat(receipt.chatId)) chatFrames.push(frame);
        assert.equal(chatFrames.length, 2);

        assert.equal(await client.v1.chats.delete(receipt.chatId), null);
        assert.equal(server.state.v1Chats.size, 0);
    } finally {
        await server.close();
    }
});

test('v1 continues an existing chat and preserves the query', async () => {
    const { server, client } = await setup();
    try {
        const first = await client.v1.chats.send({ input: 'First' });
        const second = await client.v1.chats.send({ chatId: first.chatId, input: 'Second' });
        assert.equal(second.chatId, first.chatId);
        assert.equal(server.state.v1Chats.size, 1);
        assert.equal(server.state.v1SendCalls, 2);
    } finally {
        await server.close();
    }
});

test('v1 workspace files list, upload, download and delete', async () => {
    const { server, client } = await setup();
    try {
        const home = await client.v1.files.listHome({ chatId: 'v1_chat_1' });
        assert.equal(home.path, '/home/codexis');
        assert.equal(home.entries[0]?.type, 'DIRECTORY');
        assert.equal(server.state.v1LastQuery.chatId, 'v1_chat_1');

        const listing = await client.v1.files.list({ chatId: 'v1_chat_1', path: '/home/codexis/docs' });
        assert.equal(listing.entries[0]?.name, 'contract.txt');

        const created = await client.v1.files.createDirectory({ chatId: 'v1_chat_1', path: '/home/codexis/batch 2026' });
        assert.equal(created.path, '/home/codexis/batch 2026');

        const uploaded = await client.v1.files.upload({
            chatId: 'v1_chat_1',
            file: Buffer.from('contract body'),
            fileName: 'sample.txt',
            destination: '/home/codexis/docs',
        });
        assert.equal(uploaded.name, 'sample.txt');
        assert.ok(Number(uploaded.size) > 0);
        assert.equal(server.state.v1LastQuery.chatId, 'v1_chat_1');
        assert.match(server.state.v1LastUpload ?? '', /filename="sample.txt"/);
        assert.match(server.state.v1LastUpload ?? '', /contract body/);

        const content = await client.v1.files.download({ chatId: 'v1_chat_1', path: '/home/codexis/sample.txt' });
        assert.ok(Buffer.isBuffer(content));
        assert.equal(content.toString(), 'content:/home/codexis/sample.txt');

        assert.equal(await client.v1.files.delete({ chatId: 'v1_chat_1', path: '/home/codexis/sample.txt', recursive: false }), null);
        assert.equal(server.state.v1LastQuery.recursive, 'false');
    } finally {
        await server.close();
    }
});

test('v1 attachments upload several files in one request', async () => {
    const { server, client } = await setup();
    try {
        const uploaded = await client.v1.attachments.upload({
            files: [Buffer.from('one'), Buffer.from('two')],
            fileNames: ['one.txt', 'two.txt'],
        });
        assert.deepEqual(uploaded.map((attachment) => attachment.name), ['one.txt', 'two.txt']);
        assert.equal(server.state.v1UploadCalls, 1);
    } finally {
        await server.close();
    }
});

test('encodeWorkspacePath keeps slashes and encodes each segment', () => {
    assert.equal(encodeWorkspacePath('/home/codexis/docs/contract 1.txt'), 'home/codexis/docs/contract%201.txt');
    assert.equal(encodeWorkspacePath('home/codexis'), 'home/codexis');
    assert.throws(() => encodeWorkspacePath(''));
    assert.throws(() => encodeWorkspacePath('/home/../etc/passwd'));
});
