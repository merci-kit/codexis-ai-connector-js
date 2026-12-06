#!/usr/bin/env node
/**
 * Codexis client smoke.
 *
 * Default: metadata only (no credits).
 * `--chat`: one trivial READ_ONLY turn, then delete the chat. Minimal credits.
 *
 * Run:
 *   node --env-file=./secret.env scripts/smoke.mjs
 *   node --env-file=./secret.env scripts/smoke.mjs --chat
 *
 * The script never prints the API key, the prompt or the answer text.
 */

import { CodexisClient } from '../src/index.mjs';
import { loadCodexisEnv } from './load-env.mjs';

loadCodexisEnv();

const WITH_CHAT = process.argv.includes('--chat');

let client;
try {
    client = new CodexisClient({
        apiKey: process.env.CODEXISAI_API_KEY ?? process.env.CODEXIS_API_KEY,
        baseUrl: process.env.CODEXIS_BASE_URL,
        timeoutMs: 60_000,
        streamIdleTimeoutMs: 120_000,
    });
} catch (error) {
    console.error(`smoke failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
}

try {
    const account = await client.me();
    console.log(`identity: ok (${account.email ? 'email present' : 'email missing'})`);

    const models = await client.models.list({ limit: 200 });
    const items = models.items ?? [];
    const def = items.find((m) => m.isDefault) ?? items.find((m) => m.selected) ?? null;
    console.log(`models: ${items.length}, default=${def?.id ?? 'none'}`);

    const jurisdictions = await client.jurisdictions.list({ limit: 10 });
    console.log(`jurisdictions: ${(jurisdictions.items ?? []).map((j) => j.id).join(', ')}`);

    const features = await client.features.get();
    console.log(`features: projects=${features?.flags?.projects}`);

    const vm = await client.vm.status();
    console.log(`vm: ${vm?.status}`);

    if (!WITH_CHAT) {
        console.log('chat smoke skipped (pass --chat to spend minimal credits)');
    } else {
        const session = client.session()
            .withTitle('merci-connector-smoke')
            .withCapabilities('READ_ONLY');
        let chatId = null;
        try {
            const answer = await session.run({ initialInput: 'Reply with the single word OK. Do not use any tools.' });
            console.log(`chat: completed (textLength=${answer.length})`);
            chatId = session.chatId;
        } finally {
            if (chatId) {
                const res = await client.chats.delete(chatId);
                console.log(`cleanup: DELETE ${res === null ? 204 : 'ok'}`);
            }
        }
    }
} catch (error) {
    console.error(`smoke failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
}
