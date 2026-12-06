// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { CodexisClient } from '../../src/client.mjs';
import { createCodexisProfile } from '../../src/merci/index.mjs';

test('the profile registers with the real Merci withTaskAgents when the SDK is present', async (t) => {
    /** @type {any} */
    let sdk;
    try {
        const url = new URL('../../../merci-sdk 7.0.0/lib/index.mjs', import.meta.url);
        sdk = await import(url.href);
    } catch {
        t.skip('merci-sdk checkout not available in this environment');
        return;
    }
    const client = new CodexisClient({ apiKey: 'test-key', baseUrl: 'http://127.0.0.1:1' });
    const profile = createCodexisProfile({ client });
    const fakeMerci = {
        on() { return this; },
        once() { return this; },
        off() { return this; },
        emit() { return true; },
    };
    sdk.withTaskAgents({ client: fakeMerci, agents: [profile] });
    const registry = sdk.getSpawnRegistry({ client: fakeMerci });
    assert.equal(registry.agents.get('codexis')?.name, 'codexis');
    assert.equal(registry.agents.get('codexis')?.requiresAnswerTool, true);
});

test('the real Merci task tool runs the Codexis profile against the mock server', async (t) => {
    /** @type {any} */
    let sdk;
    try {
        const url = new URL('../../../merci-sdk 7.0.0/lib/index.mjs', import.meta.url);
        sdk = await import(url.href);
    } catch {
        t.skip('merci-sdk checkout not available in this environment');
        return;
    }
    const { startMockServer } = await import('../mock/server.mjs');
    const server = await startMockServer();
    try {
        const codexis = new CodexisClient({ apiKey: 'test-key', baseUrl: server.url, timeoutMs: 5_000, streamIdleTimeoutMs: 5_000 });
        const profile = createCodexisProfile({ client: codexis });
        const fakeMerci = {
            on() { return this; },
            once() { return this; },
            off() { return this; },
            emit() { return true; },
        };
        sdk.withTaskAgents({ client: fakeMerci, agents: [profile] });
        const registry = sdk.getSpawnRegistry({ client: fakeMerci });
        const session = {
            client: fakeMerci,
            provider: 'fake',
            model: 'fake-model',
            eventEmitter: fakeMerci,
            _taskAgents: registry.agents,
            _taskDepth: 0,
            _taskMaxDepth: 1,
            _taskMaxDepthDeclared: true,
        };
        const tool = sdk.createTaskTool({ session });
        const result = await tool.execute({
            args: { subagent_type: 'codexis', prompt: 'Hello?', description: 'offline delegation' },
            signal: null,
        });
        assert.match(String(result), /<untrusted_codexis_result>/);
        assert.match(String(result), /Hello world/);
    } finally {
        await server.close();
    }
});
