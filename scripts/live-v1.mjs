#!/usr/bin/env node
// @ts-check
/**
 * Live API v1 check: one trivial chat turn plus a workspace file round-trip.
 * Spends minimal Codexis credits and deletes the chat afterwards.
 *
 * Run: node scripts/live-v1.mjs
 */

import { CodexisClient } from '../src/index.mjs';
import { loadCodexisEnv } from './load-env.mjs';

loadCodexisEnv();

const apiKey = process.env.CODEXISAI_API_KEY ?? process.env.CODEXIS_API_KEY;
if (!apiKey) {
    console.error('CODEXISAI_API_KEY is required (scripts/load-env.mjs loads secret.env).');
    process.exit(1);
}

const client = new CodexisClient({ apiKey });
/** @type {string|null} */
let chatId = null;
let failure = null;
try {
    const models = await client.v1.models.list();
    const jurisdictions = await client.v1.jurisdictions.list();
    console.log(`v1 catalogs: models=${models.length} jurisdictions=${jurisdictions.length}`);

    const receipt = await client.v1.chats.send({
        input: 'Reply with the single word OK. Do not use any tools.',
        jurisdictions: ['CZ'],
    });
    chatId = receipt.chatId;
    console.log(`v1 chat: created ${chatId} message ${receipt.id} status=${receipt.status}`);

    /** @type {string[]} */
    const events = [];
    let text = '';
    for await (const frame of client.v1.chats.streamMessage(chatId, receipt.id)) {
        events.push(frame.event);
        if (frame.data.status === 'completed') text = String(frame.data.text ?? '');
    }
    console.log(`v1 stream: events=${events.join(',')} textLength=${text.length}`);

    const final = await client.v1.chats.getMessage(chatId, receipt.id);
    const detail = await client.v1.chats.get(chatId);
    const root = await client.v1.files.listHome({ chatId });
    const upload = await client.v1.files.upload({
        chatId,
        file: Buffer.from('merci v1 smoke'),
        fileName: 'merci-v1-smoke.txt',
        destination: root.path,
    });
    const listing = await client.v1.files.list({ chatId, path: root.path });
    const bytes = await client.v1.files.download({ chatId, path: upload.path });
    await client.v1.files.delete({ chatId, path: upload.path });
    console.log(`v1 readback: status=${final.status} messages=${detail.messages.length}`);
    console.log(`v1 files: root=${root.path} entries=${root.entries.length} upload=${upload.path}`);
    console.log(`v1 files: listed=${listing.entries.some((entry) => entry.path === upload.path)} bytes=${bytes.length}`);

    if (models.length === 0 || jurisdictions.length === 0) {
        failure = 'v1 catalogs were empty';
    } else if (!listing.entries.some((entry) => entry.path === upload.path)) {
        failure = 'v1 uploaded file was not in the directory listing';
    } else if (!events.includes('message') || !events.includes('completed')) {
        failure = `v1 stream used unexpected event names: ${events.join(',')}`;
    } else if (final.status !== 'completed' || detail.messages.length < 1) {
        failure = 'v1 chat did not return a completed stored message';
    } else if (!root.path) {
        failure = 'v1 workspace root listing returned no path';
    } else if (bytes.toString() !== 'merci v1 smoke') {
        failure = 'v1 uploaded file content did not round-trip';
    } else {
        console.log('v1: live chat and workspace files OK');
    }
} catch (error) {
    failure = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    console.error(`v1: live check failed: ${failure}`);
} finally {
    if (chatId) {
        try {
            await client.v1.chats.delete(chatId);
            console.log(`cleanup: deleted v1 chat ${chatId}`);
        } catch (error) {
            console.error(`cleanup: could not delete v1 chat ${chatId}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}

if (failure) process.exitCode = 1;
