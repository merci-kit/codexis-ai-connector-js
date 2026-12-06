// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCodexisProfile } from '../../src/merci/index.mjs';

/**
 * A Codexis client stub that records the exact prompt the profile sends.
 * @returns {{ prompts: string[], client: any }}
 */
function recordingClient() {
    /** @type {string[]} */
    const prompts = [];
    const session = {
        withChat() { return this; },
        withSignal() { return this; },
        withStopOnAbort() { return this; },
        withBusyWait() { return this; },
        withMaxReconnects() { return this; },
        /** @param {{initialInput: string}} input */
        async runDetailed(input) {
            prompts.push(String(input.initialInput));
            return { citedMarkdown: 'specialist answer', text: '', parts: [] };
        },
    };
    return { prompts, client: { session: () => session } };
}

/**
 * Drives the real Merci task tool with a parent session that carries a global
 * objective. `handoff` lets a test force the framing a lead could request.
 * @param {{ handoff?: object, parentRows?: unknown[] }} [options]
 */
async function runTaskThroughMerci({ handoff = undefined, parentRows = [] } = {}) {
    /** @type {any} */
    let sdk;
    try {
        const url = new URL('../../../merci-sdk 7.0.0/lib/index.mjs', import.meta.url);
        sdk = await import(url.href);
    } catch {
        return null;
    }

    const { prompts, client } = recordingClient();
    const profile = createCodexisProfile({ client });
    const fakeMerci = {
        on() { return this; },
        once() { return this; },
        off() { return this; },
        emit() { return true; },
    };
    sdk.withTaskAgents({ client: fakeMerci, agents: [profile] });
    const registry = sdk.getSpawnRegistry({ client: fakeMerci });

    const objective = 'LEAD ONLY: call the task tool twice, then write the board memo.';
    const session = {
        client: fakeMerci,
        provider: 'fake',
        model: 'fake-model',
        eventEmitter: fakeMerci,
        _taskAgents: registry.agents,
        _taskDepth: 0,
        _taskMaxDepth: 1,
        _taskMaxDepthDeclared: true,
        _lastStepMessages: parentRows,
        _agentContext: {
            objective,
            /** @param {{label?: string}} [arg0] */
            toModelBlock({ label = 'Global Objective' } = {}) {
                return `[${label}]\n${objective}\nAuthoritative: deliver what this objective asks; do not substitute a different deliverable.`;
            },
        },
    };

    const tool = sdk.createTaskTool({ session });
    await tool.execute({
        args: { subagent_type: 'codexis', prompt: 'SPECIALIST BRIEF', description: 'intake', ...(handoff ? { handoff } : {}) },
        signal: null,
    });
    return prompts;
}

test('the Merci task tool does not leak the lead objective into the Codexis prompt', async (t) => {
    const prompts = await runTaskThroughMerci();
    if (!prompts) {
        t.skip('merci-sdk checkout not available in this environment');
        return;
    }
    assert.equal(prompts.length, 1);
    assert.doesNotMatch(prompts[0], /\[Global Objective\]/);
    assert.doesNotMatch(prompts[0], /LEAD ONLY/);
    assert.match(prompts[0], /SPECIALIST BRIEF/);
});

test('an explicit full handoff is stripped at the adapter boundary', async (t) => {
    const prompts = await runTaskThroughMerci({
        handoff: { goal: 'full', context: 'full' },
        parentRows: [{ role: 'user', content: 'LEAD SECRET: do not tell the specialist.' }],
    });
    if (!prompts) {
        t.skip('merci-sdk checkout not available in this environment');
        return;
    }
    assert.equal(prompts.length, 1);
    assert.doesNotMatch(prompts[0], /\[Global Objective\]/);
    assert.doesNotMatch(prompts[0], /LEAD ONLY|LEAD SECRET|\[Parent conversation/);
    assert.match(prompts[0], /SPECIALIST BRIEF/);
});

test('a plain delegation brief passes through unchanged', async (t) => {
    /** @type {any} */
    let sdk;
    try {
        const url = new URL('../../../merci-sdk 7.0.0/lib/index.mjs', import.meta.url);
        sdk = await import(url.href);
    } catch {
        t.skip('merci-sdk checkout not available in this environment');
        return;
    }
    const { prompts, client } = recordingClient();
    const profile = createCodexisProfile({ client });
    await profile.execute({ prompt: '  Specialista: posuď čl. 6.', signal: null, session: {} });
    assert.deepEqual(prompts, ['Specialista: posuď čl. 6.']);
});
