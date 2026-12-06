// @ts-check
/**
 * @file Spec-driven contract test.
 *
 * The vendored OpenAPI documents are the source of truth. This test fails when:
 *  - a client helper points at a path/method the spec does not declare;
 *  - an operationId drifts;
 *  - the client starts calling a path that is not in the spec;
 *  - a spec field the client relies on disappears;
 *  - the vendor adds an operation this package has not classified.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { CodexisClient } from '../../src/client.mjs';

const ROOT = new URL('../../', import.meta.url);
const v1 = parse(readFileSync(new URL('spec/codexis-v1.openapi.yaml', ROOT), 'utf8'));
const v2 = parse(readFileSync(new URL('spec/codexis-v2.openapi.yaml', ROOT), 'utf8'));
const SPEC_SHA256 = {
    'codexis-v1.openapi.yaml': '0626f73fadfb20dbb4276faac762325d1e78ad7a718f6b3336088e4983dfdc3a',
    'codexis-v2.openapi.yaml': '52d7cbe2cfb6cdbc15c1c957804d5cb0a79195ce23bb61b8290be6eefd551aaf',
};

/**
 * @typedef {Object} OperationClaim
 * @property {string} helper
 * @property {string} operationId
 * @property {'GET'|'POST'|'PUT'|'PATCH'|'DELETE'} method
 * @property {string} path
 * @property {'v1'|'v2'} spec
 */

/** @type {OperationClaim[]} */
const CLAIMS = [
    // v2 catalog and identity
    { helper: 'me', operationId: 'getIdentity', method: 'GET', path: '/api/v2/me', spec: 'v2' },
    { helper: 'models.list', operationId: 'listModels', method: 'GET', path: '/api/v2/models', spec: 'v2' },
    { helper: 'models.get', operationId: 'getModel', method: 'GET', path: '/api/v2/models/{modelId}', spec: 'v2' },
    { helper: 'models.configure', operationId: 'configureModel', method: 'POST', path: '/api/v2/models/{modelId}/configuration', spec: 'v2' },
    { helper: 'jurisdictions.list', operationId: 'listJurisdictions', method: 'GET', path: '/api/v2/jurisdictions', spec: 'v2' },
    { helper: 'tools.list', operationId: 'listTools', method: 'GET', path: '/api/v2/tools', spec: 'v2' },
    { helper: 'features.get', operationId: 'getFeatures', method: 'GET', path: '/api/v2/me/features', spec: 'v2' },
    // v2 chats and messages
    { helper: 'chats.create', operationId: 'createChat', method: 'POST', path: '/api/v2/chats', spec: 'v2' },
    { helper: 'chats.list', operationId: 'listChats', method: 'GET', path: '/api/v2/chats', spec: 'v2' },
    { helper: 'chats.get', operationId: 'getChat', method: 'GET', path: '/api/v2/chats/{chatId}', spec: 'v2' },
    { helper: 'chats.update', operationId: 'updateChat', method: 'PATCH', path: '/api/v2/chats/{chatId}', spec: 'v2' },
    { helper: 'chats.delete', operationId: 'deleteChat', method: 'DELETE', path: '/api/v2/chats/{chatId}', spec: 'v2' },
    { helper: 'chats.send', operationId: 'submitMessage', method: 'POST', path: '/api/v2/chats/{chatId}/messages', spec: 'v2' },
    { helper: 'chats.stop', operationId: 'stopChat', method: 'POST', path: '/api/v2/chats/{chatId}/stop', spec: 'v2' },
    { helper: 'messages.get', operationId: 'getMessage', method: 'GET', path: '/api/v2/chats/{chatId}/messages/{messageId}', spec: 'v2' },
    { helper: 'messages.list', operationId: 'listMessages', method: 'GET', path: '/api/v2/chats/{chatId}/messages', spec: 'v2' },
    { helper: 'messages.status', operationId: 'getMessageStatus', method: 'GET', path: '/api/v2/chats/{chatId}/messages/{messageId}/status', spec: 'v2' },
    { helper: 'messages.watch', operationId: 'watchMessage', method: 'GET', path: '/api/v2/chats/{chatId}/messages/{messageId}/events', spec: 'v2' },
    // v2 interactions
    { helper: 'interactions.list', operationId: 'listInteractions', method: 'GET', path: '/api/v2/chats/{chatId}/messages/{messageId}/interactions', spec: 'v2' },
    { helper: 'interactions.get', operationId: 'getInteraction', method: 'GET', path: '/api/v2/chats/{chatId}/messages/{messageId}/interactions/{toolCallId}', spec: 'v2' },
    { helper: 'interactions.answer', operationId: 'answerQuestion', method: 'POST', path: '/api/v2/chats/{chatId}/messages/{messageId}/interactions/{toolCallId}/answer', spec: 'v2' },
    // v2 attachments
    { helper: 'attachments.upload', operationId: 'uploadAttachment', method: 'POST', path: '/api/v2/attachments', spec: 'v2' },
    { helper: 'attachments.get', operationId: 'getAttachment', method: 'GET', path: '/api/v2/attachments/{attachmentId}', spec: 'v2' },
    { helper: 'attachments.download', operationId: 'downloadAttachment', method: 'GET', path: '/api/v2/attachments/{attachmentId}/content', spec: 'v2' },
    { helper: 'attachments.delete', operationId: 'deleteAttachment', method: 'DELETE', path: '/api/v2/attachments/{attachmentId}', spec: 'v2' },
    // v2 projects
    { helper: 'projects.list', operationId: 'listProjects', method: 'GET', path: '/api/v2/projects', spec: 'v2' },
    { helper: 'projects.create', operationId: 'createProject', method: 'POST', path: '/api/v2/projects', spec: 'v2' },
    { helper: 'projects.get', operationId: 'getProject', method: 'GET', path: '/api/v2/projects/{projectId}', spec: 'v2' },
    { helper: 'projects.update', operationId: 'updateProject', method: 'PUT', path: '/api/v2/projects/{projectId}', spec: 'v2' },
    { helper: 'projects.delete', operationId: 'deleteProject', method: 'DELETE', path: '/api/v2/projects/{projectId}', spec: 'v2' },
    { helper: 'projects.chats', operationId: 'listProjectChats', method: 'GET', path: '/api/v2/projects/{projectId}/chats', spec: 'v2' },
    // v2 agents
    { helper: 'agents.list', operationId: 'listAgents', method: 'GET', path: '/api/v2/agents', spec: 'v2' },
    { helper: 'agents.create', operationId: 'createAgent', method: 'POST', path: '/api/v2/agents', spec: 'v2' },
    { helper: 'agents.get', operationId: 'getAgent', method: 'GET', path: '/api/v2/agents/{agentId}', spec: 'v2' },
    { helper: 'agents.update', operationId: 'updateAgent', method: 'PUT', path: '/api/v2/agents/{agentId}', spec: 'v2' },
    { helper: 'agents.delete', operationId: 'deleteAgent', method: 'DELETE', path: '/api/v2/agents/{agentId}', spec: 'v2' },

    // v1 VM lifecycle
    { helper: 'vm.status', operationId: 'getVmStatus', method: 'GET', path: '/api/v1/vm', spec: 'v1' },
    { helper: 'vm.start', operationId: 'startVm', method: 'POST', path: '/api/v1/vm/start', spec: 'v1' },
    { helper: 'vm.stop', operationId: 'stopVm', method: 'POST', path: '/api/v1/vm/stop', spec: 'v1' },
    // v1 catalogs
    { helper: 'v1.models.list', operationId: 'listModels', method: 'GET', path: '/api/v1/models', spec: 'v1' },
    { helper: 'v1.jurisdictions.list', operationId: 'listJurisdictions', method: 'GET', path: '/api/v1/jurisdictions', spec: 'v1' },
    { helper: 'v1.skills.list', operationId: 'listSkills', method: 'GET', path: '/api/v1/skills', spec: 'v1' },
    { helper: 'v1.agents.list', operationId: 'listAgents', method: 'GET', path: '/api/v1/agents', spec: 'v1' },
    // v1 chats
    { helper: 'v1.chats.list', operationId: 'listChats', method: 'GET', path: '/api/v1/chats', spec: 'v1' },
    { helper: 'v1.chats.send', operationId: 'sendMessage', method: 'POST', path: '/api/v1/chats', spec: 'v1' },
    { helper: 'v1.chats.get', operationId: 'getChat', method: 'GET', path: '/api/v1/chats/{chatId}', spec: 'v1' },
    { helper: 'v1.chats.delete', operationId: 'deleteChat', method: 'DELETE', path: '/api/v1/chats/{chatId}', spec: 'v1' },
    { helper: 'v1.chats.stop', operationId: 'stopChat', method: 'POST', path: '/api/v1/chats/{chatId}/stop', spec: 'v1' },
    { helper: 'v1.chats.streamChat', operationId: 'streamChat', method: 'GET', path: '/api/v1/chats/{chatId}/events', spec: 'v1' },
    { helper: 'v1.chats.streamMessage', operationId: 'streamMessage', method: 'GET', path: '/api/v1/chats/{chatId}/messages/{messageId}/events', spec: 'v1' },
    { helper: 'v1.chats.getMessage', operationId: 'getMessage', method: 'GET', path: '/api/v1/chats/{chatId}/messages/{messageId}', spec: 'v1' },
    // v1 files and attachments
    { helper: 'v1.files.listHome', operationId: 'listHomeDirectory', method: 'GET', path: '/api/v1/directories', spec: 'v1' },
    { helper: 'v1.files.list', operationId: 'listDirectory', method: 'GET', path: '/api/v1/directories/{path}', spec: 'v1' },
    { helper: 'v1.files.createDirectory', operationId: 'createDirectory', method: 'POST', path: '/api/v1/directories/{path}', spec: 'v1' },
    { helper: 'v1.files.upload', operationId: 'uploadFile', method: 'POST', path: '/api/v1/files', spec: 'v1' },
    { helper: 'v1.files.download', operationId: 'downloadFile', method: 'GET', path: '/api/v1/files/{path}', spec: 'v1' },
    { helper: 'v1.files.delete', operationId: 'deleteFile', method: 'DELETE', path: '/api/v1/files/{path}', spec: 'v1' },
    { helper: 'v1.attachments.upload', operationId: 'uploadAttachments', method: 'POST', path: '/api/v1/attachments', spec: 'v1' },
];

/**
 * v2 operations this package intentionally does not expose. Keeping this list
 * explicit makes a vendor addition fail the test instead of silently drifting.
 */
const V2_UNIMPLEMENTED = new Set([
    'getWorkspaceStorage',
    'getWorkspaceStorageBreakdown',
    'listMessageSubagents',
    'getSubagent',
    'listSubagentMessages',
]);

/**
 * Request fields the client sends. A rename in a request schema is a breaking
 * change even when the URL is stable.
 * @type {Array<{spec: 'v1'|'v2', schema: string, fields: string[]}>}
 */
const REQUEST_FIELDS = [
    { spec: 'v2', schema: 'PublicChatCreate', fields: ['title', 'model', 'fields', 'agentId', 'capabilities', 'jurisdictions', 'webSearchEnabled', 'projectId', 'projectFilesAccess'] },
    { spec: 'v2', schema: 'PublicChatUpdate', fields: ['title', 'pinned', 'capabilities'] },
    { spec: 'v2', schema: 'PublicSendMessageRequest', fields: ['message', 'attachmentIds', 'skillIds', 'agentIds', 'maxTurns', 'compactionThresholdPercent', 'intent'] },
    { spec: 'v2', schema: 'PublicQuestionAnswerRequest', fields: ['revision', 'selectedPositions', 'freeText', 'attachmentIds'] },
    { spec: 'v2', schema: 'PublicModelConfigurationInput', fields: ['fields'] },
    { spec: 'v2', schema: 'PublicAgentInput', fields: ['name', 'description', 'model', 'modelConfiguration', 'tools', 'disallowedTools', 'skills', 'maxTurns', 'jurisdictions', 'instructions', 'displayName', 'summary', 'examplePrompts'] },
    { spec: 'v2', schema: 'PublicProjectCreate', fields: ['name', 'description', 'instructions', 'desktopFolders', 'driveFolders'] },
    { spec: 'v2', schema: 'PublicProjectReplacement', fields: ['name', 'description', 'instructions', 'desktopFolders', 'driveFolders'] },
    { spec: 'v2', schema: 'PublicStopRequest', fields: ['messageId'] },
    { spec: 'v1', schema: 'ApiChatRequest', fields: ['chatId', 'model', 'settings', 'webSearchEnabled', 'input', 'skillIds', 'agentId', 'attachmentIds', 'jurisdictions'] },
];

/**
 * Fields the client reads from a response schema. A rename in the vendor spec
 * is a breaking change for the connector, even if the URL stays the same.
 * @type {Array<{spec: 'v1'|'v2', schema: string, fields: string[]}>}
 */
const RESPONSE_FIELDS = [
    { spec: 'v2', schema: 'PublicIdentity', fields: ['id', 'email', 'name'] },
    { spec: 'v2', schema: 'PublicModel', fields: ['id', 'label', 'description', 'provider', 'status', 'selected', 'isDefault', 'disabledReason', 'creditUsage', 'features'] },
    { spec: 'v2', schema: 'PublicModelField', fields: ['key', 'label', 'description', 'options', 'value', 'defaultValue', 'disabled'] },
    { spec: 'v2', schema: 'PublicModelConfiguration', fields: ['model', 'fields', 'estimatedCostMultiplier', 'estimatedCostDeltaPercent'] },
    { spec: 'v2', schema: 'PublicChat', fields: ['id', 'title', 'model', 'fields', 'createdAt', 'modifiedAt', 'pinned', 'capabilities', 'jurisdictions', 'webSearchEnabled', 'contextTokens', 'projectId', 'projectFilesAccess', 'desktopFolders', 'connections'] },
    { spec: 'v2', schema: 'PublicChatPage', fields: ['items', 'nextCursor'] },
    { spec: 'v2', schema: 'PublicMessage', fields: ['chatId', 'messageId', 'role', 'createdAt', 'streaming', 'status', 'parts'] },
    { spec: 'v2', schema: 'PublicMessageSnapshot', fields: ['chatId', 'messageId', 'execution', 'message', 'subagents'] },
    { spec: 'v2', schema: 'PublicTextMessagePart', fields: ['type', 'partId', 'text', 'citedMarkdown', 'citations'] },
    { spec: 'v2', schema: 'PublicToolMessagePart', fields: ['type', 'partId', 'toolCallId', 'toolName', 'state', 'input', 'output', 'sources'] },
    { spec: 'v2', schema: 'PublicMessageCitation', fields: ['citationId', 'source'] },
    { spec: 'v2', schema: 'PublicAttachment', fields: ['id', 'name', 'size', 'createdAt', 'contentUrl'] },
    { spec: 'v2', schema: 'PublicMessageAccepted', fields: ['chatId', 'userMessageId', 'assistantMessageId'] },
    { spec: 'v2', schema: 'PublicAgent', fields: ['name', 'description', 'model', 'id', 'fullName'] },
    { spec: 'v2', schema: 'PublicProject', fields: ['name', 'description', 'instructions', 'desktopFolders', 'driveFolders', 'id', 'createdAt', 'modifiedAt'] },
    { spec: 'v2', schema: 'PublicProblem', fields: ['type', 'title', 'status', 'detail', 'instance', 'code', 'requestId'] },

    { spec: 'v1', schema: 'ApiChatRequest', fields: ['chatId', 'model', 'settings', 'webSearchEnabled', 'input', 'skillIds', 'agentId', 'attachmentIds', 'jurisdictions'] },
    { spec: 'v1', schema: 'ApiChatResponse', fields: ['id', 'chatId', 'status', 'createdAt', 'model', 'text', 'parts'] },
    { spec: 'v1', schema: 'ApiChatSummary', fields: ['chatId', 'title', 'status', 'createdAt', 'modifiedAt', 'model', 'pinned', 'webSearchEnabled', 'jurisdictions'] },
    { spec: 'v1', schema: 'ApiChatPage', fields: ['chats', 'offset', 'limit', 'totalCount'] },
    { spec: 'v1', schema: 'ApiChatDetail', fields: ['chat', 'messages'] },
    { spec: 'v1', schema: 'ApiChatMessage', fields: ['id', 'role', 'status', 'createdAt', 'text', 'parts'] },
    { spec: 'v1', schema: 'ApiMessagePart', fields: ['partId', 'type', 'content', 'citations', 'toolName', 'toolCallId', 'state', 'query', 'sources'] },
    { spec: 'v1', schema: 'ApiFile', fields: ['name', 'path', 'size'] },
    { spec: 'v1', schema: 'ApiFileEntry', fields: ['name', 'path', 'type', 'size', 'modifiedTime', 'mimeType'] },
    { spec: 'v1', schema: 'ApiDirectoryListing', fields: ['path', 'entries', 'totalEntries'] },
    { spec: 'v1', schema: 'ApiAttachment', fields: ['id', 'name', 'size', 'createdAt'] },
    { spec: 'v1', schema: 'ApiModel', fields: ['id', 'label', 'description', 'provider', 'status', 'default', 'disabled', 'supportsWebSearch', 'settings'] },
    { spec: 'v1', schema: 'ApiModelSetting', fields: ['key', 'label', 'description', 'options', 'defaultValue'] },
];

/**
 * @param {string} path
 * @returns {string}
 */
function normalizePath(path) {
    return String(path).replace(/\$\{[^}]+\}/g, '*').replace(/\{[^}]+\}/g, '*');
}

/**
 * @param {'v1'|'v2'} name
 * @returns {Record<string, any>}
 */
function specFor(name) {
    return name === 'v1' ? v1 : v2;
}

/**
 * @param {'v1'|'v2'} name
 * @returns {Map<string, {method: string, operationId: string, path: string}>}
 */
function operationsFor(name) {
    /** @type {Map<string, {method: string, operationId: string, path: string}>} */
    const operations = new Map();
    const prefix = name === 'v2' ? '/api/v2' : '';
    for (const [path, item] of Object.entries(specFor(name).paths ?? {})) {
        for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
            const operation = /** @type {any} */ (item)[method];
            if (!operation?.operationId) continue;
            operations.set(operation.operationId, { method: method.toUpperCase(), operationId: operation.operationId, path: `${prefix}${path}` });
        }
    }
    return operations;
}

test('every client helper maps to a declared operationId', () => {
    for (const claim of CLAIMS) {
        const operations = operationsFor(claim.spec);
        const operation = operations.get(claim.operationId);
        assert.ok(operation, `${claim.helper}: ${claim.spec} spec has no operationId ${claim.operationId}`);
        assert.equal(operation.method, claim.method, `${claim.helper}: method drift`);
        assert.equal(normalizePath(operation.path), normalizePath(claim.path), `${claim.helper}: path drift`);
    }
});

test('the vendored specs match their pinned SHA-256', () => {
    for (const [name, expected] of Object.entries(SPEC_SHA256)) {
        const bytes = readFileSync(new URL(`spec/${name}`, ROOT));
        assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, `${name} checksum drift`);
    }
});

test('every claimed helper exists on a real client instance', () => {
    const client = new CodexisClient({
        apiKey: 'contract-test',
        fetch: async () => new Response('{}', { status: 200 }),
    });
    for (const claim of CLAIMS) {
        const helper = claim.helper.split('.').reduce((value, key) => (value == null ? undefined : value[key]), /** @type {any} */ (client));
        assert.equal(typeof helper, 'function', `${claim.helper} is missing from CodexisClient`);
    }
});

test('every source request call has the declared method and path', () => {
    /** @type {Set<string>} */
    const declared = new Set();
    for (const name of /** @type {const} */ (['v1', 'v2'])) {
        for (const operation of operationsFor(name).values()) declared.add(`${operation.method} ${normalizePath(operation.path)}`);
    }
    /** @type {Set<string>} */
    const v1Calls = new Set();
    /** @type {string[]} */
    const undocumented = [];
    for (const file of walk(new URL('src/', ROOT))) {
        const calls = scanRequestCalls(readFileSync(file, 'utf8'));
        for (const call of calls) {
            if (!call.path || !call.path.startsWith('/api/')) continue;
            if (!call.method) {
                undocumented.push(`${file.pathname}: request call with missing method for ${call.path}`);
                continue;
            }
            const key = `${call.method} ${normalizePath(call.path)}`;
            if (!declared.has(key)) undocumented.push(`${file.pathname}: ${key}`);
            if (key.startsWith('GET /api/v1/') || key.startsWith('POST /api/v1/') || key.startsWith('DELETE /api/v1/')) v1Calls.add(key);
        }
    }
    assert.deepEqual(undocumented, [], 'client calls an undocumented method/path');
    const v1Ops = operationsFor('v1');
    // The two v1 stream helpers pass their concrete path into a shared
    // `iterateV1Events` helper, so the generic request call has a path variable.
    // Their paths are still checked by the literal-path test and their existence
    // by the helper test above.
    const expectedV1 = new Set([...v1Ops.values()]
        .filter((operation) => operation.operationId !== 'streamChat' && operation.operationId !== 'streamMessage')
        .map((operation) => `${operation.method} ${normalizePath(operation.path)}`));
    assert.deepEqual([...expectedV1].filter((key) => !v1Calls.has(key)), [], 'a v1 operation has no source request call');
});

test('every v1 operation is implemented, and every v2 operation is classified', () => {
    const v1Ops = operationsFor('v1');
    const claimedV1 = new Set(CLAIMS.filter((claim) => claim.spec === 'v1').map((claim) => claim.operationId));
    assert.deepEqual([...v1Ops.keys()].filter((id) => !claimedV1.has(id)), [], 'v1 operations missing a client helper');

    const v2Ops = operationsFor('v2');
    const claimedV2 = new Set(CLAIMS.filter((claim) => claim.spec === 'v2').map((claim) => claim.operationId));
    const unclassified = [...v2Ops.keys()].filter((id) => !claimedV2.has(id) && !V2_UNIMPLEMENTED.has(id));
    assert.deepEqual(unclassified, [], 'new v2 operations need a helper or an explicit V2_UNIMPLEMENTED entry');
    for (const id of V2_UNIMPLEMENTED) assert.ok(v2Ops.has(id), `V2_UNIMPLEMENTED names a missing operationId: ${id}`);
});

test('the source calls no path the vendored specs do not declare', () => {
    /** @type {Set<string>} */
    const declared = new Set();
    for (const name of /** @type {const} */ (['v1', 'v2'])) {
        for (const operation of operationsFor(name).values()) declared.add(normalizePath(operation.path));
    }

    /** @type {string[]} */
    const undocumented = [];
    const sourceRoot = new URL('src/', ROOT);
    for (const file of walk(sourceRoot)) {
        if (file.pathname.endsWith('/transport/url.mjs')) continue; // base-URL helpers, not API calls
        const text = readFileSync(file, 'utf8');
        for (const match of text.matchAll(/(['"`])(\/api\/[^'"`]*)\1/g)) {
            const literal = match[2];
            if (!literal.startsWith('/api/v1/') && !literal.startsWith('/api/v2/')) continue;
            if (!declared.has(normalizePath(literal))) undocumented.push(`${file.pathname}: ${literal}`);
        }
    }
    assert.deepEqual(undocumented, [], 'client calls an undocumented path');
});

test('response fields the client reads still exist in the spec', () => {
    for (const entry of RESPONSE_FIELDS) {
        const schema = specFor(entry.spec).components?.schemas?.[entry.schema];
        assert.ok(schema, `${entry.spec} spec has no schema ${entry.schema}`);
        const properties = Object.keys(schema.properties ?? {});
        const missing = entry.fields.filter((field) => !properties.includes(field));
        assert.deepEqual(missing, [], `${entry.spec}.${entry.schema}: missing field(s)`);
    }
});

test('request fields the client sends still exist in the spec', () => {
    for (const entry of REQUEST_FIELDS) {
        const schema = specFor(entry.spec).components?.schemas?.[entry.schema];
        assert.ok(schema, `${entry.spec} spec has no schema ${entry.schema}`);
        const properties = Object.keys(schema.properties ?? {});
        const missing = entry.fields.filter((field) => !properties.includes(field));
        assert.deepEqual(missing, [], `${entry.spec}.${entry.schema}: missing request field(s)`);
    }
});

/**
 * Extracts `request({...})` / `requestStream({...})` calls from source text.
 * @param {string} text
 * @returns {Array<{method: string|null, path: string|null}>}
 */
function scanRequestCalls(text) {
    /** @type {Array<{method: string|null, path: string|null}>} */
    const calls = [];
    const opener = /\b(?:request|requestStream)\(\{/g;
    for (const match of text.matchAll(opener)) {
        const start = (match.index ?? 0) + match[0].length - 1;
        let depth = 0;
        let quote = '';
        let escaped = false;
        let end = start;
        for (let index = start; index < text.length; index += 1) {
            const char = text[index];
            if (quote) {
                if (escaped) escaped = false;
                else if (char === '\\') escaped = true;
                else if (char === quote) quote = '';
                continue;
            }
            if (char === '"' || char === "'" || char === '`') {
                quote = char;
                continue;
            }
            if (char === '{') depth += 1;
            else if (char === '}') {
                depth -= 1;
                if (depth === 0) {
                    end = index;
                    break;
                }
            }
        }
        const block = text.slice(start, end + 1);
        const method = /method:\s*'(GET|POST|PUT|PATCH|DELETE)'/.exec(block)?.[1] ?? null;
        const path = /path:\s*(?:'([^']+)'|`([^`]+)`)/.exec(block);
        calls.push({ method, path: path ? (path[1] ?? path[2] ?? null) : null });
    }
    return calls;
}

/**
 * @param {URL} url
 * @returns {URL[]}
 */
function walk(url) {
    /** @type {URL[]} */
    const files = [];
    for (const entry of readdirSync(url, { withFileTypes: true })) {
        const child = new URL(entry.name + (entry.isDirectory() ? '/' : ''), url);
        if (entry.isDirectory()) files.push(...walk(child));
        else if (entry.name.endsWith('.mjs')) files.push(child);
    }
    return files;
}
