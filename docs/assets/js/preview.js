/* assets/js/preview.js
 *
 * Shared preview engine for index.html and demo.html.
 *
 * Shape selects the integration surface (@merci-kit/codexis-ai-connector-js, /merci profile,
 * /merci tools, /mcp). Pattern selects the workflow inside that surface.
 * Changing either one re-renders the driver snippet and resets the simulated
 * telemetry, so no control is decorative.
 */
(function () {
    'use strict';

    const SHAPES = {
        standalone: {
            patterns: [
                ['quickstart', 'Streaming Quickstart'],
                ['hitl', 'HITL Interaction'],
                ['reuse', 'Durable Chat Reuse'],
                ['v1', 'API v1 + Files'],
            ],
            snippets: {
                quickstart: `import { initializeCodexisClient, CODEXIS_EVENTS } from '@merci-kit/codexis-ai-connector-js';

const { client } = await initializeCodexisClient({
  apiKey: process.env.CODEXISAI_API_KEY,
});

const session = client.session()
  .withCapabilities('READ_ONLY')
  .withJurisdictions(['CZ'])
  .withModel('GPT_6_2_SOL')
  .on(CODEXIS_EVENTS.MESSAGE.TEXT, (e) => process.stdout.write(e.content ?? ''));

const answer = await session.run({
  initialInput: 'Zkontroluj výpovědní lhůty v přiložené smlouvě.',
});`,
                hitl: `import { initializeCodexisClient, CodexisInteractionRequired } from '@merci-kit/codexis-ai-connector-js';

const { client } = await initializeCodexisClient({ apiKey: process.env.CODEXISAI_API_KEY });
const session = client.session().withCapabilities('READ_ONLY');

try {
  await session.run({ initialInput: 'Připrav návrh výpovědi.' });
} catch (error) {
  if (!(error instanceof CodexisInteractionRequired)) throw error;

  await session.answer({
    toolCallId: error.toolCallId,
    revision: error.revision,
    selectedPositions: [0],
    freeText: 'Použij české právo.',
  });
}`,
                reuse: `import { initializeCodexisClient } from '@merci-kit/codexis-ai-connector-js';

const { client } = await initializeCodexisClient({ apiKey: process.env.CODEXISAI_API_KEY });

const session = client.session()
  .withThreadId('matter-42')
  .withChatStore({
    async get(key) { return store.get(key); },
    async set(key, chatId) { await store.set(key, chatId); },
  });

// A second process with the same key reuses the chat, it does not create one.
await session.run({ initialInput: 'Navaz na předchozí review.' });`,
                v1: `const receipt = await client.v1.chats.send({
  input: 'Shrň smlouvu.',
  jurisdictions: ['CZ'],
});

for await (const frame of client.v1.chats.streamMessage(receipt.chatId, receipt.id)) {
  if (frame.data.status === 'completed') console.log(frame.data.text);
}

await client.v1.files.upload({
  chatId: receipt.chatId,
  file: './smlouva.pdf',
  destination: '/home/codexis/docs',
});`,
            },
        },

        merci: {
            patterns: [
                ['delegation', 'Task Delegation'],
                ['twice', 'Two Delegations, One Chat'],
                ['hitl', 'needs_input Handoff'],
            ],
            snippets: {
                delegation: `import { withTaskAgents } from 'merci-sdk';
import { createCodexisProfile } from '@merci-kit/codexis-ai-connector-js/merci';

withTaskAgents({
  client: merciClient,
  agents: [
    createCodexisProfile({
      client: codexisClient,
      reuse: 'thread',
      chatKey: ({ session }) => String(session?._threadId),
    }),
  ],
});

// The lead model now sees a \`codexis\` profile and calls
// task({ subagent_type: 'codexis', prompt })`,
                twice: `import { withTaskAgents } from 'merci-sdk';
import { createCodexisProfile } from '@merci-kit/codexis-ai-connector-js/merci';

const profile = createCodexisProfile({
  client: codexisClient,
  reuse: 'thread',
  chatKey: () => 'matter-2026-014',   // one Codexis chat, two turns
});

withTaskAgents({ client: merciClient, agents: [profile] });

// Lead: task -> intake review; task -> board memo.
// Both delegations land in the same cited chat.`,
                hitl: `import { withTaskAgents } from 'merci-sdk';
import { createCodexisProfile, createCodexisTools } from '@merci-kit/codexis-ai-connector-js/merci';

withTaskAgents({
  client: merciClient,
  agents: [createCodexisProfile({
    client: codexisClient,
    onInteraction: 'return',   // structured needs_input, not a failed spawn
  })],
});

// Pair the profile with the answer tool so the lead can resume:
session.withAdditionalTools({ tools: createCodexisTools({ client: codexisClient }) });
// codexis_answer is approval-gated.`,
            },
        },

        tools: {
            patterns: [
                ['quickstart', 'Direct Tools'],
                ['hitl', 'Approval-gated Answer'],
                ['upload', 'Opt-in Upload'],
            ],
            snippets: {
                quickstart: `import { createCodexisTools } from '@merci-kit/codexis-ai-connector-js/merci';

const tools = createCodexisTools({
  client: codexisClient,
  defaultChat: { capabilities: 'READ_ONLY', jurisdictions: ['CZ'] },
});

session.withAdditionalTools({ tools });

// The model can call codexis_ask, codexis_answer and codexis_status.`,
                hitl: `import { createCodexisTools } from '@merci-kit/codexis-ai-connector-js/merci';

const tools = createCodexisTools({ client: codexisClient });
session.withAdditionalTools({ tools });

// Pending ask_question:
//   codexis_status  -> read the snapshot
//   codexis_answer  -> { toolCallId, revision, selectedPositions }
// codexis_answer is approval-gated: a human sees the exact question first.`,
                upload: `import { createCodexisTools } from '@merci-kit/codexis-ai-connector-js/merci';

const tools = createCodexisTools({
  client: codexisClient,
  allowUpload: true,   // opt-in; still requiresApproval: true
});

session.withAdditionalTools({ tools });

// codexis_upload discloses a document, so the host approves each upload.`,
            },
        },

        mcp: {
            patterns: [
                ['quickstart', 'Hosted MCP'],
                ['watch', 'Watch + Answer'],
                ['identity', 'Read-only Identity'],
            ],
            snippets: {
                quickstart: `import { createCodexisMcpTools } from '@merci-kit/codexis-ai-connector-js/mcp';

const tools = await createCodexisMcpTools({
  apiKey: process.env.CODEXISAI_API_KEY,
});

console.log(tools.length);   // 39 hosted Codexis tools, e.g. chat_create
await tools.stop();`,
                watch: `import { createCodexisMcpTools } from '@merci-kit/codexis-ai-connector-js/mcp';

const tools = await createCodexisMcpTools({ apiKey: process.env.CODEXISAI_API_KEY });
session.withAdditionalTools({ tools });

// Hosted control flow:
//   chat_create -> message_send -> message_watch
//   WAIT_TIMEOUT       -> call message_watch again (turn continues)
//   INPUT_REQUIRED     -> question_answer with the pending toolCallId`,
                identity: `import { createCodexisMcpTools } from '@merci-kit/codexis-ai-connector-js/mcp';

const tools = await createCodexisMcpTools({ apiKey: process.env.CODEXISAI_API_KEY });

// Read-only smoke: list the surface, call identity_get, no turn, no credits.
await tools.stop();`,
            },
        },
    };

    const shapeSelect = document.getElementById('cdx-backend-select');
    const patternSelect = document.getElementById('cdx-pattern-select');
    const runButton = document.getElementById('cdx-run-btn');
    const terminal = document.getElementById('cdx-terminal-output');
    const codeOutput = document.getElementById('cdx-code-output');
    const statusBadge = document.getElementById('cdx-status-badge');
    const sourceBadge = document.getElementById('cdx-tokens-badge');
    const transportBadge = document.getElementById('cdx-latency-badge');

    if (!shapeSelect || !patternSelect || !codeOutput) return;

    const currentShape = () => (SHAPES[shapeSelect.value] ? shapeSelect.value : 'standalone');

    const fillPatterns = () => {
        const shape = SHAPES[currentShape()];
        const previous = patternSelect.value;
        patternSelect.innerHTML = '';

        shape.patterns.forEach(([value, label]) => {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            option.className = 'bg-slate-900 text-white';
            patternSelect.appendChild(option);
        });

        const keep = shape.patterns.some(([value]) => value === previous);
        patternSelect.value = keep ? previous : shape.patterns[0][0];
    };

    const paint = () => {
        const shape = SHAPES[currentShape()];
        const snippet = shape.snippets[patternSelect.value] ?? shape.snippets[shape.patterns[0][0]];

        if (window.__cxHighlightSyntax) {
            codeOutput.innerHTML = window.__cxHighlightSyntax(snippet);
        } else {
            codeOutput.textContent = snippet;
        }
    };

    const resetTelemetry = () => {
        if (!terminal) return;
        terminal.innerHTML = '<div class="text-slate-500 text-xs font-mono italic">Click "Play Preview" above to view simulated console output.</div>';
        if (sourceBadge) sourceBadge.textContent = 'READ_ONLY';
        if (transportBadge) transportBadge.textContent = 'v2 SSE';
        if (statusBadge) statusBadge.textContent = 'Ready';
    };

    const shapeChanged = () => {
        fillPatterns();
        paint();
        resetTelemetry();
    };

    shapeSelect.addEventListener('change', shapeChanged);
    patternSelect.addEventListener('change', () => {
        paint();
        resetTelemetry();
    });

    fillPatterns();
    paint();

    const line = (className, text) => {
        if (!terminal) return;
        const row = document.createElement('div');
        row.className = 'my-1 text-sm leading-relaxed ' + className;
        row.textContent = text;
        terminal.appendChild(row);
        terminal.scrollTop = terminal.scrollHeight;
    };

    const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

    if (runButton) {
        runButton.addEventListener('click', async () => {
            const shape = currentShape();
            const pattern = patternSelect.value;
            const label = (SHAPES[shape].patterns.find(([value]) => value === pattern) || [])[1] || pattern;

            if (terminal) terminal.innerHTML = '';
            if (statusBadge) statusBadge.textContent = 'Running';

            line('text-blue-400 font-semibold', `[INIT] shape=${shape} pattern=${pattern}`);
            await sleep(180);

            if (shape === 'standalone') {
                line('text-purple-400 font-mono text-xs', '[WIRE >>] POST /api/v2/chats (capabilities=READ_ONLY)');
                await sleep(220);
                line('text-amber-300 font-mono text-xs', '[SNAPSHOT] execution.state=running, parts=text:1');
                await sleep(220);
                line('text-emerald-300 whitespace-pre-wrap', 'Výpovědní lhůta činí 3 měsíce [1]. Riziko: automatické prodloužení.');
                await sleep(180);
                line('text-amber-300 font-mono text-xs', '[CITATION] [1] Zákoník práce §51 — Codexis source');
            } else if (shape === 'merci') {
                line('text-purple-400 font-mono text-xs', '[MERCI] task({ subagent_type: "codexis", prompt })');
                await sleep(220);
                line('text-amber-300 font-mono text-xs', '[SPAWN] reuse=thread, chatKey=matter-2026-014');
                await sleep(220);
                line('text-emerald-300 whitespace-pre-wrap', 'Specialist answer with citations returned to the lead.');
            } else if (shape === 'tools') {
                line('text-purple-400 font-mono text-xs', '[TOOL] codexis_ask({ question })');
                await sleep(220);
                line('text-amber-300 font-mono text-xs', '[TOOL] codexis_status({ chatId, messageId }) -> idle');
                await sleep(220);
                line('text-emerald-300 whitespace-pre-wrap', '<untrusted_codexis_result> cited Markdown, wrapped </untrusted_codexis_result>');
            } else {
                line('text-purple-400 font-mono text-xs', '[MCP] chat_create -> message_send -> message_watch');
                await sleep(220);
                line('text-amber-300 font-mono text-xs', '[MCP] message_watch -> WAIT_TIMEOUT (25s), call again');
                await sleep(220);
                line('text-emerald-300 whitespace-pre-wrap', '[MCP] execution.state=idle, text part received');
            }

            await sleep(180);
            line('text-blue-400 font-semibold', `[EVENT] ${label} complete. Chat deleted by the cleanup step.`);
            if (statusBadge) statusBadge.textContent = 'Ready';
            if (transportBadge) transportBadge.textContent = shape === 'mcp' ? 'MCP 39 tools' : shape === 'merci' ? 'task profile' : shape === 'tools' ? 'model tools' : 'v2 SSE';
        });
    }

    // The SDK's generic copy handler cannot find a <code> node in this panel,
    // so bind the preview's own button.
    document.querySelectorAll('.copy-code-btn').forEach((button) => {
        button.addEventListener('click', () => {
            if (!navigator.clipboard) return;
            navigator.clipboard.writeText(codeOutput.textContent).then(() => {
                const original = button.innerHTML;
                button.textContent = 'Copied!';
                setTimeout(() => { button.innerHTML = original; }, 1500);
            }).catch(() => {});
        });
    });
})();
