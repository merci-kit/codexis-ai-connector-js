// @ts-check
/**
 * @file Optional Merci MCP shortcut.
 * @version 0.1.0
 *
 * CODEXIS already ships a hosted MCP server. This adapter only wires it into
 * Merci's `McpClient`; it does not reimplement the protocol.
 */

import { CodexisConfigurationError } from '../errors.mjs';
import { normalizeBaseUrl } from '../transport/url.mjs';

/**
 * @typedef {Array<Record<string, unknown>> & {stop?: () => Promise<void>}} CodexisMcpToolSet
 */

/**
 * @param {{apiKey?: string, baseUrl?: string, headers?: Record<string, string>, trustToolApprovals?: boolean, trustReadOnlyHints?: boolean, sdk?: {McpClient: any, loadMcpTools: any}, importSdk?: () => Promise<{McpClient: any, loadMcpTools: any}>}} [options]
 * @returns {Promise<CodexisMcpToolSet>}
 */
export async function createCodexisMcpTools(options = {}) {
    const apiKey = options.apiKey ?? process.env.CODEXISAI_API_KEY ?? process.env.CODEXIS_API_KEY;
    if (!apiKey) {
        throw new CodexisConfigurationError({ message: 'createCodexisMcpTools requires an API key.', option: 'apiKey' });
    }
    const baseUrl = normalizeBaseUrl({ baseUrl: options.baseUrl ?? process.env.CODEXIS_BASE_URL ?? 'https://vm.codexis.ai' });
    /** @type {{McpClient: any, loadMcpTools: any}} */
    let sdk;
    try {
        if (options.sdk) {
            sdk = options.sdk;
        } else if (options.importSdk) {
            sdk = await options.importSdk();
        } else {
            // @ts-expect-error - merci-sdk is an optional peer, absent in a core-only install
            sdk = await import('merci-sdk/tools');
        }
    } catch (error) {
        throw new CodexisConfigurationError({
            message: 'createCodexisMcpTools requires the optional peer merci-sdk (>= 0.27).',
            option: 'merci-sdk',
            cause: error,
        });
    }
    const mcpClient = new sdk.McpClient({
        options: {
            url: `${baseUrl}/mcp`,
            // The client's key wins over an extra header; a caller must not replace it.
            headers: { ...(options.headers ?? {}), 'X-Api-Key': apiKey },
            trustToolApprovals: options.trustToolApprovals === true,
            trustReadOnlyHints: options.trustReadOnlyHints === true,
        },
    });
    return sdk.loadMcpTools({ mcpClient });
}
