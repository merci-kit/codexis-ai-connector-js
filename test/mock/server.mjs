// @ts-nocheck
/**
 * @file Mock CODEXIS AI v2 server for offline tests.
 * @version 0.1.0
 *
 * No network, no credits. It emulates the turn lifecycle, SSE snapshots,
 * attachments, interactions, 409/429/401 and the final message.
 */

import { createServer } from 'node:http';

/**
 * @param {{apiKey?: string, scenario?: 'normal'|'interaction'}} [options]
 */
export function startMockServer({ apiKey = 'test-key', scenario = 'normal', createDelayMs = 0 } = {}) {
    /** @type {Map<string, any>} */
    const chats = new Map();
    /** @type {Map<string, any>} */
    const messages = new Map();
    /** @type {Map<string, any>} */
    const attachments = new Map();
    /** @type {Map<string, any>} */
    const v1Chats = new Map();
    /** @type {Map<string, any>} */
    const v1Messages = new Map();
    /** @type {Map<string, any>} */
    const v1Files = new Map();
    const state = {
        apiKey,
        scenario,
        chats,
        messages,
        attachments,
        v1Chats,
        v1Messages,
        v1Files,
        modelCalls: 0,
        createCalls: 0,
        sendCalls: 0,
        answerCalls: 0,
        uploadCalls: 0,
        v1UploadCalls: 0,
        v1SendCalls: 0,
        v1LastUpload: /** @type {string|null} */ (null),
        v1LastQuery: /** @type {any} */ (null),
        v1LastBody: /** @type {any} */ (null),
        failModelsOnce: false,
        failSendOnce: false,
        busy: false,
        answered: false,
        createdCapabilities: /** @type {string|null} */ (null),
        createdTitle: /** @type {string|null} */ (null),
        lastSendBody: /** @type {any} */ (null),
        pending: /** @type {any} */ (null),
    };

    const server = createServer(async (req, res) => {
        try {
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            const path = url.pathname;
            if (req.headers['x-api-key'] !== apiKey) {
                return problem(res, 401, 'UNAUTHORIZED', 'Invalid API key.');
            }

            if (req.method === 'GET' && path === '/api/v2/me') {
                return json(res, 200, { id: 'acc_1', email: 'test@example.com', name: 'Test User' });
            }
            if (req.method === 'GET' && path === '/api/v2/models') {
                state.modelCalls += 1;
                if (state.failModelsOnce) {
                    state.failModelsOnce = false;
                    res.setHeader('Retry-After', '0');
                    return problem(res, 429, 'RATE_LIMITED', 'Slow down.');
                }
                return json(res, 200, {
                    items: [
                        model('MODEL_A', true),
                        model('MODEL_B', false),
                    ],
                    nextCursor: null,
                });
            }
            const modelMatch = path.match(/^\/api\/v2\/models\/([^/]+)$/);
            if (req.method === 'GET' && modelMatch) {
                return json(res, 200, modelConfiguration(decodeURIComponent(modelMatch[1])));
            }
            const configMatch = path.match(/^\/api\/v2\/models\/([^/]+)\/configuration$/);
            if (req.method === 'POST' && configMatch) {
                return json(res, 200, modelConfiguration(decodeURIComponent(configMatch[1])));
            }
            if (req.method === 'GET' && path === '/api/v2/jurisdictions') {
                return json(res, 200, { items: [{ id: 'CZ', label: 'Czechia' }, { id: 'SK', label: 'Slovakia' }], nextCursor: null });
            }
            if (req.method === 'GET' && path === '/api/v2/tools') {
                return json(res, 200, { items: [{ toolName: 'ask_question', displayName: 'Ask', description: 'Ask', iconUrl: '', kind: 'BUILTIN', source: null }], nextCursor: null });
            }
            if (req.method === 'GET' && path === '/api/v2/me/features') {
                return json(res, 200, { agent: { locked: false, requiredPart: null }, academia: false, flags: { projects: false } });
            }
            if (req.method === 'GET' && path === '/api/v1/vm') {
                return json(res, 200, { status: 'RUNNING' });
            }

            // ── v1 catalogs ──────────────────────────────────────────────────
            if (req.method === 'GET' && path === '/api/v1/models') {
                return json(res, 200, [{
                    id: 'MODEL_V1',
                    label: 'Model v1',
                    provider: 'OPENAI',
                    status: 'UP',
                    default: true,
                    disabled: false,
                    supportsWebSearch: true,
                    settings: [{ key: 'reasoningEffort', label: 'Reasoning', options: [{ value: 'LOW', label: 'Low' }], defaultValue: 'LOW' }],
                }]);
            }
            if (req.method === 'GET' && path === '/api/v1/jurisdictions') {
                return json(res, 200, [{ id: 'CZ', label: 'Czechia' }]);
            }
            if (req.method === 'GET' && path === '/api/v1/skills') {
                return json(res, 200, [{ id: 'skill-1', name: 'Skill', fullName: 'test:skill', description: 'A skill' }]);
            }
            if (req.method === 'GET' && path === '/api/v1/agents') {
                return json(res, 200, [{ id: 'agent-1', name: 'Agent', fullName: 'test:agent', description: 'An agent' }]);
            }

            // ── v1 chats ─────────────────────────────────────────────────────
            if (req.method === 'GET' && path === '/api/v1/chats') {
                const chatsPage = [...v1Chats.values()];
                return json(res, 200, { chats: chatsPage, offset: numberParam(url, 'offset', 0), limit: numberParam(url, 'limit', 50), totalCount: chatsPage.length });
            }
            if (req.method === 'POST' && path === '/api/v1/chats') {
                state.v1SendCalls += 1;
                const body = await readJson(req);
                state.v1LastBody = body;
                const chatId = body.chatId ?? `v1_chat_${v1Chats.size + 1}`;
                if (!v1Chats.has(chatId)) {
                    v1Chats.set(chatId, {
                        chatId,
                        title: body.input.slice(0, 30),
                        status: 'completed',
                        createdAt: new Date().toISOString(),
                        modifiedAt: new Date().toISOString(),
                        model: body.model ?? 'MODEL_V1',
                        pinned: false,
                        webSearchEnabled: body.webSearchEnabled ?? false,
                        jurisdictions: body.jurisdictions ?? [],
                    });
                }
                const messageId = `v1_msg_${state.v1SendCalls}`;
                const response = {
                    id: messageId,
                    chatId,
                    status: 'in_progress',
                    createdAt: new Date().toISOString(),
                    model: body.model ?? 'MODEL_V1',
                    text: '',
                    parts: [],
                };
                v1Messages.set(messageId, { ...response, status: 'completed', text: 'V1 answer', parts: [{ partId: 'p1', type: 'TEXT', content: '<p>V1 answer</p>', citations: [] }] });
                return json(res, 202, response);
            }
            const v1ChatMatch = path.match(/^\/api\/v1\/chats\/([^/]+)$/);
            if (v1ChatMatch && req.method === 'GET') {
                const chatId = decodeURIComponent(v1ChatMatch[1]);
                const chat = v1Chats.get(chatId);
                if (!chat) return problem(res, 404, 'NOT_FOUND', 'Chat not found.');
                const messages = [...v1Messages.values()].filter((m) => m.chatId === chatId).map((m) => ({
                    id: m.id,
                    role: 'ASSISTANT',
                    status: m.status,
                    createdAt: m.createdAt,
                    text: m.text,
                    parts: m.parts,
                }));
                return json(res, 200, { chat, messages });
            }
            if (v1ChatMatch && req.method === 'DELETE') {
                v1Chats.delete(decodeURIComponent(v1ChatMatch[1]));
                return json(res, 204, null);
            }
            const v1StopMatch = path.match(/^\/api\/v1\/chats\/([^/]+)\/stop$/);
            if (req.method === 'POST' && v1StopMatch) {
                const chatId = decodeURIComponent(v1StopMatch[1]);
                const chat = v1Chats.get(chatId);
                return json(res, 202, chat ?? { chatId, status: 'completed' });
            }
            const v1EventsMatch = path.match(/^\/api\/v1\/chats\/([^/]+)\/messages\/([^/]+)\/events$/);
            if (req.method === 'GET' && v1EventsMatch) {
                const chatId = decodeURIComponent(v1EventsMatch[1]);
                const messageId = decodeURIComponent(v1EventsMatch[2]);
                const final = v1Messages.get(messageId) ?? { id: messageId, chatId, status: 'completed', text: 'V1 answer', parts: [] };
                res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
                writeV1Sse(res, 'message', { ...final, status: 'in_progress', text: 'V1 ' });
                await sleep(5);
                writeV1Sse(res, 'completed', final);
                res.end();
                return;
            }
            const v1ChatEventsMatch = path.match(/^\/api\/v1\/chats\/([^/]+)\/events$/);
            if (req.method === 'GET' && v1ChatEventsMatch) {
                const chatId = decodeURIComponent(v1ChatEventsMatch[1]);
                const final = [...v1Messages.values()].find((m) => m.chatId === chatId) ?? { id: 'v1_msg_0', chatId, status: 'completed', text: 'V1 answer', parts: [] };
                res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
                writeV1Sse(res, 'message', final);
                writeV1Sse(res, 'completed', final);
                res.end();
                return;
            }
            const v1MessageMatch = path.match(/^\/api\/v1\/chats\/([^/]+)\/messages\/([^/]+)$/);
            if (req.method === 'GET' && v1MessageMatch) {
                const messageId = decodeURIComponent(v1MessageMatch[2]);
                const message = v1Messages.get(messageId);
                return message ? json(res, 200, message) : problem(res, 404, 'NOT_FOUND', 'Message not found.');
            }

            // ── v1 workspace files ───────────────────────────────────────────
            if (req.method === 'GET' && path === '/api/v1/directories') {
                state.v1LastQuery = Object.fromEntries(url.searchParams);
                return json(res, 200, listing('/home/codexis', [
                    { name: 'docs', path: '/home/codexis/docs', type: 'DIRECTORY' },
                ]));
            }
            const v1DirectoryMatch = path.match(/^\/api\/v1\/directories\/(.+)$/);
            if (v1DirectoryMatch && (req.method === 'GET' || req.method === 'POST')) {
                state.v1LastQuery = Object.fromEntries(url.searchParams);
                const workspacePath = '/' + decodeWorkspacePath(v1DirectoryMatch[1]);
                if (req.method === 'POST') {
                    return json(res, 201, { name: workspacePath.split('/').pop(), path: workspacePath });
                }
                return json(res, 200, listing(workspacePath, [
                    { name: 'contract.txt', path: `${workspacePath}/contract.txt`, type: 'FILE', size: 12, mimeType: 'text/plain' },
                ]));
            }
            if (req.method === 'POST' && path === '/api/v1/files') {
                state.v1UploadCalls += 1;
                state.v1LastQuery = Object.fromEntries(url.searchParams);
                const raw = await readRaw(req);
                state.v1LastUpload = raw;
                const file = { name: 'sample.txt', path: '/home/codexis/sample.txt', size: Buffer.byteLength(raw) };
                v1Files.set(file.path, file);
                return json(res, 201, file);
            }
            const v1FileMatch = path.match(/^\/api\/v1\/files\/(.+)$/);
            if (v1FileMatch && req.method === 'GET') {
                state.v1LastQuery = Object.fromEntries(url.searchParams);
                const workspacePath = '/' + decodeWorkspacePath(v1FileMatch[1]);
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end(v1Files.get(workspacePath)?.name ? Buffer.from(`content:${workspacePath}`) : Buffer.from(`content:${workspacePath}`));
                return;
            }
            if (v1FileMatch && req.method === 'DELETE') {
                state.v1LastQuery = Object.fromEntries(url.searchParams);
                v1Files.delete('/' + decodeWorkspacePath(v1FileMatch[1]));
                return json(res, 204, null);
            }
            if (req.method === 'POST' && path === '/api/v1/attachments') {
                state.v1UploadCalls += 1;
                const raw = await readRaw(req);
                const names = [...raw.matchAll(/filename="([^"]+)"/g)].map((match) => match[1]);
                return json(res, 201, names.map((name, index) => ({ id: `v1_att_${index + 1}`, name, size: raw.length, createdAt: new Date().toISOString() })));
            }
            if (req.method === 'POST' && path === '/api/v2/chats') {
                const body = await readJson(req);
                state.createCalls += 1;
                // Widen the read-check-create window so a missing per-key lock
                // is a deterministic failure in the concurrency test.
                if (createDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, createDelayMs));
                const id = `chat_${chats.size + 1}`;
                state.createdCapabilities = body.capabilities ?? null;
                state.createdTitle = body.title ?? null;
                const chat = {
                    id,
                    title: body.title ?? null,
                    model: body.model ?? 'MODEL_A',
                    fields: body.fields ?? {},
                    createdAt: new Date().toISOString(),
                    modifiedAt: null,
                    pinned: false,
                    capabilities: body.capabilities ?? 'READ_ONLY',
                    jurisdictions: body.jurisdictions ?? [],
                    webSearchEnabled: body.webSearchEnabled ?? false,
                    contextTokens: 0,
                    projectId: body.projectId ?? null,
                    projectFilesAccess: 'READ_ONLY',
                    desktopFolders: [],
                    connections: [],
                };
                chats.set(id, chat);
                return json(res, 201, chat);
            }
            const chatMatch = path.match(/^\/api\/v2\/chats\/([^/]+)$/);
            if (chatMatch && req.method === 'GET') {
                const chat = chats.get(decodeURIComponent(chatMatch[1]));
                return chat ? json(res, 200, chat) : problem(res, 404, 'NOT_FOUND', 'Chat not found.');
            }
            if (chatMatch && req.method === 'DELETE') {
                chats.delete(decodeURIComponent(chatMatch[1]));
                return json(res, 204, null);
            }
            if (chatMatch && req.method === 'PATCH') {
                const chat = chats.get(decodeURIComponent(chatMatch[1]));
                if (!chat) return problem(res, 404, 'NOT_FOUND', 'Chat not found.');
                const body = await readJson(req);
                Object.assign(chat, body);
                return json(res, 200, chat);
            }
            if (req.method === 'GET' && path === '/api/v2/chats') {
                return json(res, 200, { items: [...chats.values()], nextCursor: null });
            }

            const sendMatch = path.match(/^\/api\/v2\/chats\/([^/]+)\/messages$/);
            if (req.method === 'POST' && sendMatch) {
                const chatId = decodeURIComponent(sendMatch[1]);
                const chat = chats.get(chatId);
                if (!chat) return problem(res, 404, 'NOT_FOUND', 'Chat not found.');
                state.sendCalls += 1;
                if (state.failSendOnce) {
                    state.failSendOnce = false;
                    return problem(res, 500, 'SERVER_ERROR', 'Synthetic send failure.');
                }
                if (state.busy) return problem(res, 409, 'CHAT_BUSY', 'A turn is already running.');
                const body = await readJson(req);
                state.lastSendBody = body;
                state.busy = true;
                state.answered = false;
                const userMessageId = `user_${state.sendCalls}`;
                const assistantMessageId = `assistant_${state.sendCalls}`;
                messages.set(assistantMessageId, finalMessage({ chatId, messageId: assistantMessageId, text: state.scenario === 'interaction' ? 'Waiting' : 'Hello world', status: 'streaming' }));
                state.pending = { chatId, messageId: assistantMessageId, body, res: null };
                return json(res, 202, { chatId, userMessageId, assistantMessageId });
            }
            const listMessagesMatch = path.match(/^\/api\/v2\/chats\/([^/]+)\/messages$/);
            if (req.method === 'GET' && listMessagesMatch) {
                const chatId = decodeURIComponent(listMessagesMatch[1]);
                const items = [...messages.values()].filter((m) => m.chatId === chatId);
                return json(res, 200, { items, nextCursor: null });
            }
            const eventsMatch = path.match(/^\/api\/v2\/chats\/([^/]+)\/messages\/([^/]+)\/events$/);
            if (req.method === 'GET' && eventsMatch) {
                const chatId = decodeURIComponent(eventsMatch[1]);
                const messageId = decodeURIComponent(eventsMatch[2]);
                res.writeHead(200, {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-cache',
                    Connection: 'keep-alive',
                });
                if (state.scenario === 'interaction') {
                    const pending = pendingSnapshot(chatId, messageId);
                    writeSse(res, pending);
                    state.pending = { ...state.pending, res };
                    // The answer POST writes the completion; a 10s guard closes it.
                    const timer = setTimeout(() => {
                        if (!res.writableEnded) {
                            writeSse(res, idleSnapshot(chatId, messageId, 'Waiting'));
                            res.end();
                        }
                    }, 10_000);
                    res.on('close', () => clearTimeout(timer));
                    return;
                }
                writeSse(res, runningSnapshot(chatId, messageId, 'Hello', []));
                await sleep(10);
                writeSse(res, runningSnapshot(chatId, messageId, 'Hello world', [citation()]));
                await sleep(10);
                const final = finalMessage({ chatId, messageId, text: 'Hello world', status: 'completed' });
                messages.set(messageId, final);
                state.busy = false;
                writeSse(res, { chatId, messageId, execution: { state: 'idle' }, message: final, subagents: { items: [], nextCursor: null } });
                res.end();
                return;
            }
            const statusMatch = path.match(/^\/api\/v2\/chats\/([^/]+)\/messages\/([^/]+)\/status$/);
            if (req.method === 'GET' && statusMatch) {
                const chatId = decodeURIComponent(statusMatch[1]);
                const messageId = decodeURIComponent(statusMatch[2]);
                const message = messages.get(messageId) ?? null;
                return json(res, 200, {
                    chatId,
                    messageId,
                    execution: { state: state.busy ? 'running' : 'idle' },
                    message,
                    subagents: { items: [], nextCursor: null },
                });
            }
            const messageMatch = path.match(/^\/api\/v2\/chats\/([^/]+)\/messages\/([^/]+)$/);
            if (req.method === 'GET' && messageMatch) {
                const messageId = decodeURIComponent(messageMatch[2]);
                const message = messages.get(messageId);
                return message ? json(res, 200, message) : problem(res, 404, 'NOT_FOUND', 'Message not found.');
            }
            const interactionsMatch = path.match(/^\/api\/v2\/chats\/([^/]+)\/messages\/([^/]+)\/interactions$/);
            if (req.method === 'GET' && interactionsMatch) {
                const chatId = decodeURIComponent(interactionsMatch[1]);
                const messageId = decodeURIComponent(interactionsMatch[2]);
                return json(res, 200, {
                    items: state.scenario === 'interaction' ? [interaction(chatId, messageId)] : [],
                    nextCursor: null,
                });
            }
            const interactionMatch = path.match(/^\/api\/v2\/chats\/([^/]+)\/messages\/([^/]+)\/interactions\/([^/]+)$/);
            if (req.method === 'GET' && interactionMatch) {
                return json(res, 200, interaction(decodeURIComponent(interactionMatch[1]), decodeURIComponent(interactionMatch[2]), decodeURIComponent(interactionMatch[3])));
            }
            const answerMatch = path.match(/^\/api\/v2\/chats\/([^/]+)\/messages\/([^/]+)\/interactions\/([^/]+)\/answer$/);
            if (req.method === 'POST' && answerMatch) {
                state.answerCalls += 1;
                state.answered = true;
                const chatId = decodeURIComponent(answerMatch[1]);
                const messageId = decodeURIComponent(answerMatch[2]);
                const final = finalMessage({ chatId, messageId, text: 'Answered', status: 'completed' });
                messages.set(messageId, final);
                state.busy = false;
                if (state.pending?.res && !state.pending.res.writableEnded) {
                    writeSse(state.pending.res, { chatId, messageId, execution: { state: 'idle' }, message: final, subagents: { items: [], nextCursor: null } });
                    state.pending.res.end();
                }
                return json(res, 202, { chatId, messageId, toolCallId: decodeURIComponent(answerMatch[3]) });
            }
            const stopMatch = path.match(/^\/api\/v2\/chats\/([^/]+)\/stop$/);
            if (req.method === 'POST' && stopMatch) {
                state.busy = false;
                return json(res, 202, { chatId: decodeURIComponent(stopMatch[1]), messageId: state.pending?.messageId ?? 'assistant_1' });
            }
            if (req.method === 'POST' && path === '/api/v2/attachments') {
                state.uploadCalls += 1;
                const id = `att_${state.uploadCalls}`;
                const attachment = { id, name: 'test.bin', size: 1, createdAt: new Date().toISOString(), contentUrl: `/api/v2/attachments/${id}/content` };
                attachments.set(id, attachment);
                return json(res, 201, attachment);
            }
            const attachmentMatch = path.match(/^\/api\/v2\/attachments\/([^/]+)\/content$/);
            if (req.method === 'GET' && attachmentMatch) {
                res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
                res.end(Buffer.from('x'));
                return;
            }

            return problem(res, 404, 'NOT_FOUND', `No route for ${req.method} ${path}`);
        } catch (error) {
            return problem(res, 500, 'MOCK_ERROR', error instanceof Error ? error.message : String(error));
        }
    });

    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            const port = typeof address === 'object' && address ? address.port : 0;
            resolve({
                url: `http://127.0.0.1:${port}`,
                state,
                close: () => new Promise((done) => server.close(() => done())),
            });
        });
    });
}

function model(id, isDefault) {
    return {
        id,
        label: id,
        description: id,
        provider: 'OPENAI',
        status: 'UP',
        selected: isDefault,
        isDefault,
        disabledReason: null,
        creditUsage: 'BILLED',
        features: [{ type: 'WEB_SEARCH', enabled: true }],
    };
}

function modelConfiguration(id) {
    return {
        model: model(id, id === 'MODEL_A'),
        fields: [
            { key: 'reasoningEffort', label: 'Reasoning', description: '', options: [{ value: 'LOW', label: 'Low' }], value: 'LOW', defaultValue: 'LOW', disabled: false },
        ],
        estimatedCostMultiplier: 1,
        estimatedCostDeltaPercent: 0,
    };
}

function citation() {
    return { citationId: 'c1', source: { type: 'URL', url: 'https://example.test/source' } };
}

function runningSnapshot(chatId, messageId, text, citations) {
    return {
        chatId,
        messageId,
        execution: { state: 'running' },
        message: {
            chatId,
            messageId,
            role: 'assistant',
            createdAt: new Date().toISOString(),
            streaming: true,
            status: 'streaming',
            parts: [{ type: 'text', partId: 'p1', text, citedMarkdown: text, citations }],
        },
        subagents: { items: [], nextCursor: null },
    };
}

function idleSnapshot(chatId, messageId, text) {
    return {
        chatId,
        messageId,
        execution: { state: 'idle' },
        message: finalMessage({ chatId, messageId, text, status: 'completed' }),
        subagents: { items: [], nextCursor: null },
    };
}

function pendingSnapshot(chatId, messageId) {
    return {
        chatId,
        messageId,
        execution: { state: 'running' },
        message: {
            chatId,
            messageId,
            role: 'assistant',
            createdAt: new Date().toISOString(),
            streaming: true,
            status: 'streaming',
            parts: [{
                type: 'tool',
                partId: 'tp1',
                toolCallId: 'tool_1',
                toolName: 'ask_question',
                state: 'PENDING',
                startedAt: new Date().toISOString(),
                completedAt: null,
                input: {
                    type: 'ask_question',
                    question: 'Which law should apply?',
                    options: [{ label: 'Czech', description: null, recommended: true }, { label: 'EU', description: null, recommended: false }],
                    multiSelect: false,
                },
                output: [],
                sources: [],
            }],
        },
        subagents: { items: [], nextCursor: null },
    };
}

function finalMessage({ chatId, messageId, text, status }) {
    return {
        chatId,
        messageId,
        role: 'assistant',
        createdAt: new Date().toISOString(),
        streaming: status === 'streaming',
        status,
        parts: [{ type: 'text', partId: 'p1', text, citedMarkdown: text, citations: [] }],
    };
}

function interaction(chatId, messageId, toolCallId = 'tool_1') {
    return {
        type: 'question',
        chatId,
        messageId,
        toolCallId,
        revision: 'a'.repeat(64),
        availability: 'open',
        question: 'Which law should apply?',
        multiSelect: false,
        options: [
            { position: 0, label: 'Czech', description: null, recommended: true },
            { position: 1, label: 'EU', description: null, recommended: false },
        ],
    };
}

function writeSse(res, payload) {
    res.write(`event: snapshot\ndata: ${JSON.stringify(payload)}\n\n`);
}

function writeV1Sse(res, event, payload) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function listing(path, entries) {
    return { path, entries, totalEntries: entries.length };
}

function decodeWorkspacePath(path) {
    return path.split('/').map((segment) => decodeURIComponent(segment)).join('/');
}

function numberParam(url, name, fallback) {
    const value = Number(url.searchParams.get(name));
    return Number.isFinite(value) ? value : fallback;
}

async function readRaw(req) {
    /** @type {Buffer[]} */
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return Buffer.concat(chunks).toString('utf8');
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function json(res, status, body) {
    if (status === 204 || body === null) {
        res.writeHead(status);
        res.end();
        return;
    }
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(text);
}

function problem(res, status, code, detail) {
    res.writeHead(status, { 'Content-Type': 'application/problem+json' });
    res.end(JSON.stringify({ type: 'about:blank', title: code, status, detail, instance: '/', code, requestId: 'req_test' }));
}

async function readJson(req) {
    let text = '';
    for await (const chunk of req) text += chunk;
    return text ? JSON.parse(text) : {};
}
