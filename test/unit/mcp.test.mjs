// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCodexisMcpTools } from '../../src/mcp/index.mjs';
import { CodexisConfigurationError } from '../../src/errors.mjs';

test('the MCP adapter wires the hosted URL and key through Merci McpClient', async () => {
    /** @type {any} */
    let seen = null;
    let stopped = false;
    const sdk = {
        McpClient: class {
            /** @param {any} options */
            constructor(options) { seen = options; }
        },
        /** @param {{mcpClient: unknown}} arg0 */
        loadMcpTools: async ({ mcpClient }) => {
            assert.ok(mcpClient);
            /** @type {any} */
            const tools = [{ name: 'chat_create' }, { name: 'message_send' }];
            tools.stop = async () => { stopped = true; };
            return tools;
        },
    };
    const tools = await createCodexisMcpTools({
        apiKey: 'test-key',
        baseUrl: 'https://example.test/',
        headers: { 'X-Extra': '1', 'X-Api-Key': 'wrong-key' },
        sdk,
    });
    assert.deepEqual(tools.map((tool) => tool.name), ['chat_create', 'message_send']);
    assert.equal(seen.options.url, 'https://example.test/mcp');
    assert.equal(seen.options.headers['X-Api-Key'], 'test-key');
    assert.equal(seen.options.headers['X-Extra'], '1');
    assert.equal(seen.options.trustToolApprovals, false);
    await /** @type {any} */ (tools).stop();
    assert.equal(stopped, true);
});

test('the MCP adapter requires a key before importing the peer', async () => {
    await assert.rejects(
        createCodexisMcpTools({ apiKey: '', importSdk: async () => { throw new Error('must not import'); } }),
        (error) => error instanceof CodexisConfigurationError && error.option === 'apiKey',
    );
});

test('a missing optional Merci peer maps to a configuration error', async () => {
    await assert.rejects(
        createCodexisMcpTools({ apiKey: 'test-key', importSdk: async () => { throw new Error('not installed'); } }),
        (error) => error instanceof CodexisConfigurationError && error.option === 'merci-sdk',
    );
});

test('the MCP adapter rejects a base URL that already carries a path', async () => {
    await assert.rejects(
        createCodexisMcpTools({ apiKey: 'test-key', baseUrl: 'https://example.test/api/v2' }),
        (error) => error instanceof CodexisConfigurationError && error.option === 'baseUrl',
    );
});
