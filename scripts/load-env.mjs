// @ts-check
/**
 * @file Load local development env files for examples and scripts.
 * @version 0.1.0
 *
 * The library itself never reads `secret.env`; examples and developer scripts
 * do. Existing environment variables always win, so `node --env-file=...`
 * remains the explicit path.
 */

import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);

/**
 * @param {URL} url
 * @returns {boolean}
 */
function loadIfPresent(url) {
    const file = fileURLToPath(url);
    if (!existsSync(file)) return false;
    try {
        loadEnvFile(file);
        return true;
    } catch (error) {
        console.warn(`Could not load ${file}: ${error instanceof Error ? error.message : String(error)}`);
        return false;
    }
}

/**
 * Loads the connector's `secret.env` when the Codexis key is not already set.
 * @returns {boolean} true when the file was loaded
 */
export function loadCodexisEnv() {
    if (process.env.CODEXISAI_API_KEY || process.env.CODEXIS_API_KEY) return false;
    return loadIfPresent(new URL('secret.env', root));
}

/**
 * Loads the Merci checkout's `secret.env` when a provider is not already set.
 * Used only by the Merci subagent example.
 * @returns {boolean} true when the file was loaded
 */
export function loadMerciEnv() {
    if (process.env.PROVIDER) return false;
    return loadIfPresent(new URL('../merci-sdk 7.0.0/secret.env', root));
}
