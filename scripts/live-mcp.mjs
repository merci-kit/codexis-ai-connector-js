#!/usr/bin/env node
// @ts-check
/**
 * Live hosted MCP adapter check.
 *
 * Connects to the Codexis-hosted MCP server through Merci's `McpClient` and
 * lists the tools `@merci-kit/codexis-ai-connector-js/mcp` returns. No Codexis turn is started, so
 * this spends no credits. It does use the real network and API key.
 *
 * Run: node scripts/live-mcp.mjs
 */

import { createCodexisMcpTools } from '../src/mcp/index.mjs';
import { loadCodexisEnv } from './load-env.mjs';

loadCodexisEnv();

const apiKey = process.env.CODEXISAI_API_KEY ?? process.env.CODEXIS_API_KEY;
if (!apiKey) {
    console.error('CODEXISAI_API_KEY is required (scripts/load-env.mjs loads secret.env).');
    process.exit(1);
}

// The repository uses a local SDK checkout rather than an installed peer.
/** @type {() => Promise<{McpClient: any, loadMcpTools: any}>} */
const importSdk = async () => import('../../merci-sdk 7.0.0/lib/tools/index.mjs');

/** @type {Array<Record<string, unknown>> & { stop?: () => Promise<void> }} */
let tools = [];
try {
    tools = await createCodexisMcpTools({ apiKey, importSdk });
    const names = tools.map((tool) => String(tool.name)).sort();
    console.log(`mcp: ${names.length} tools`);
    console.log(`mcp tools: ${names.join(', ')}`);
    const identity = tools.find((tool) => tool.name === 'identity_get');
    if (!identity || typeof identity.execute !== 'function') {
        console.error('mcp: identity_get is missing or not executable');
        process.exitCode = 1;
    } else {
        const result = /** @type {{success?: boolean, error?: unknown}} */ (await identity.execute({ args: {}, signal: null, context: {} }));
        if (result.success !== true) {
            console.error(`mcp: identity_get failed: ${String(result.error ?? 'unknown error')}`);
            process.exitCode = 1;
        } else {
            console.log('mcp: identity_get executed successfully');
        }
    }
    if (names.length === 0) {
        console.error('mcp: the hosted server returned no tools');
        process.exitCode = 1;
    } else if (!process.exitCode) {
        console.log('mcp: hosted Codexis MCP adapter OK');
    }
} finally {
    await tools?.stop?.();
}
