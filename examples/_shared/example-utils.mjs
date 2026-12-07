// @ts-check
/**
 * @file Shared example plumbing for the `@merci-kit/codexis-ai-connector-js` real-life examples.
 * @version 0.1.0
 *
 * The Merci SDK examples share one bootstrap/observability layer
 * (`examples/_shared/example-utils.mjs`). This is the Codexis equivalent:
 *
 *   - the same logger vocabulary and run-log layout (`.logs/<example>/latest.*`)
 *   - a small audit spine (`[AUDIT-*]` frames, scenarios, checks, `[AUDIT-RESULT]`)
 *   - Codexis bootstrap (`connectCodexis`) and Merci bootstrap (`connectMerci`)
 *   - event wiring (`wireCodexisClient`, `wireTurnDisplay`, `wireTaskEvents`)
 *   - operational helpers (`createFileChatStore`, `mapLimit`, artifact writers)
 *
 * Everything here is example plumbing. It is not imported by `src/`.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initializeCodexisClient, CODEXIS_EVENTS } from '../../src/index.mjs';
import { loadCodexisEnv, loadMerciEnv } from '../../scripts/load-env.mjs';
import { log } from './logger.mjs';

/** @typedef {import('../../src/client.mjs').CodexisClient} CodexisClient */
/** @typedef {import('../../src/session.mjs').CodexisSession} CodexisSession */

export { log };

const EXAMPLES_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ANSI_RE = /\u001b\[[0-9;]*m/g;

// ---------------------------------------------------------------------------
// CLI flags and logging
// ---------------------------------------------------------------------------

/**
 * Parses the shared logging flags plus the flags these examples use. Unknown
 * flags are ignored so each example keeps its own argv.
 * @param {{argv?: string[]}} [arg0]
 * @returns {{level: string|null, format: string|null, colors: boolean|null, extended: boolean, model: string|null, merciModel: string|null, keep: boolean, delete: boolean, reset: boolean, items: number|null, concurrency: number, timeoutMs: number|null, reasoning: string|null, argv: string[]}}
 */
export function parseArgs({ argv = process.argv.slice(2) } = {}) {
    /** @type {ReturnType<typeof parseArgs>} */
    const out = {
        level: null, format: null, colors: null, extended: false,
        model: null, merciModel: null,
        keep: false, delete: false, reset: false,
        items: null, concurrency: 2, timeoutMs: null, reasoning: null,
        argv,
    };
    for (const a of argv) {
        if (a === '-v' || a === '--verbose' || a === '--debug') { out.level = 'debug'; out.extended = true; }
        else if (a === '--trace') { out.level = 'trace'; out.extended = true; }
        else if (a === '-q' || a === '--quiet') out.level = 'warn';
        else if (a === '--silent') out.level = 'silent';
        else if (a === '--json') out.format = 'json';
        else if (a === '--pretty') out.format = 'pretty';
        else if (a === '--no-color') out.colors = false;
        else if (a === '--keep') out.keep = true;
        else if (a === '--delete') out.delete = true;
        else if (a === '--reset') out.reset = true;
        else if (a.startsWith('--log-level=')) out.level = a.slice('--log-level='.length);
        else if (a.startsWith('--log-format=')) out.format = a.slice('--log-format='.length);
        else if (a.startsWith('--model=')) out.model = a.slice('--model='.length);
        else if (a.startsWith('--merci-model=')) out.merciModel = a.slice('--merci-model='.length);
        else if (a.startsWith('--items=')) out.items = Number(a.slice('--items='.length));
        else if (a.startsWith('--concurrency=')) out.concurrency = Math.max(1, Number(a.slice('--concurrency='.length)) || 1);
        else if (a.startsWith('--timeout=')) out.timeoutMs = Number(a.slice('--timeout='.length));
        else if (a.startsWith('--reasoning=')) out.reasoning = a.slice('--reasoning='.length);
    }
    return out;
}

/**
 * Applies `-v`/`--trace`/`--json`/`--no-color`/`LOG_LEVEL`/`LOG_FORMAT` to the
 * shared logger, exactly like `resolveExample()` does in the SDK examples.
 * @param {{argv?: string[]}} [arg0]
 * @returns {ReturnType<typeof parseArgs>}
 */
export function configureLogging({ argv = process.argv.slice(2) } = {}) {
    const flags = parseArgs({ argv });
    log.configure({
        ...(flags.level !== null ? { level: flags.level } : {}),
        ...(flags.format !== null ? { format: flags.format } : {}),
        ...(flags.colors !== null ? { colors: flags.colors } : {}),
        extended: flags.extended,
    });
    return flags;
}

// ---------------------------------------------------------------------------
// Audit spine
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} FailMode
 * @property {string} code
 * @property {string} symptom
 * @property {string} [hint]
 */

/**
 * @typedef {Object} CheckRecord
 * @property {string} name
 * @property {boolean} ok
 * @property {string} [expected]
 * @property {string} [observed]
 * @property {string} [detail]
 * @property {string} [hint]
 * @property {number} at
 */

/**
 * @typedef {Object} ScenarioRecord
 * @property {string} id
 * @property {number} index
 * @property {string} title
 * @property {string} [goal]
 * @property {string} [expect]
 * @property {FailMode[]} fails
 * @property {unknown} [input]
 * @property {string} startedAt
 * @property {number} durationMs
 * @property {'pass'|'fail'|'skip'|'running'} outcome
 * @property {Array<{name: string, value: unknown, at: number}>} observations
 * @property {CheckRecord[]} checks
 * @property {{name: string, message: string, code?: string}|null} error
 */

/**
 * @typedef {Object} Audit
 * @property {string} id
 * @property {string} logDir
 * @property {() => void} begin
 * @property {(arg0: {id: string, title: string, goal?: string, expect?: string, fails?: FailMode[], input?: unknown}) => Audit} scenario
 * @property {(arg0: {name: string, value: unknown}) => Audit} observe
 * @property {(arg0: {name: string, ok: boolean, detail?: string|Object, hint?: string, expected?: string}) => boolean} check
 * @property {(arg0: {name: string, why: string}) => Audit} skip
 * @property {() => Audit} end
 * @property {(err: unknown) => void} fatal
 * @property {(main: () => Promise<void>) => Promise<void>} run
 * @property {() => {checks: number, passed: number, failed: number, skipped: number, errors: number}} summary
 */

/**
 * Creates the per-example audit recorder. It captures stdout+stderr (ANSI is
 * stripped in the mirror), prints `[AUDIT-*]` frames, and writes:
 *
 *   examples/.logs/<example>/latest.log
 *   examples/.logs/<example>/latest.json
 *   examples/.logs/<example>/<timestamp>.{log,json}
 *
 * @param {{metaUrl: string, title: string, env?: Record<string, unknown>, id?: string|null}} arg0
 * @returns {Audit}
 */
export function createAudit({ metaUrl, title, env = {}, id = null }) {
    const exampleId = id ?? relative(EXAMPLES_ROOT, fileURLToPath(metaUrl)).replace(/\.[a-z]+$/, '');
    const logDir = join(EXAMPLES_ROOT, '.logs', exampleId);
    const startedMs = Date.now();

    /** @type {ScenarioRecord[]} */
    const scenarios = [];
    /** @type {ScenarioRecord|null} */
    let current = null;
    let finished = false;
    let begun = false;
    /** @type {string[]} */
    const chunks = [];

    const origStdout = process.stdout.write.bind(process.stdout);
    const origStderr = process.stderr.write.bind(process.stderr);

    /** @param {{line: string}} arg0 */
    const out = ({ line }) => { origStdout(`${line}\n`); };

    // Capture everything the logger and the examples print, including streamed
    // assistant text, exactly like createRunLog() in the SDK examples.
    /** @type {any} */ (process.stdout).write = /** @type {(...args: any[]) => any} */ ((chunk, enc, cb) => {
        chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString());
        return origStdout(chunk, enc, cb);
    });
    /** @type {any} */ (process.stderr).write = /** @type {(...args: any[]) => any} */ ((chunk, enc, cb) => {
        chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString());
        return origStderr(chunk, enc, cb);
    });

    /** @param {{id: string, title: string}} arg0 @returns {ScenarioRecord} */
    function makeScenario({ id: scenarioId, title: scenarioTitle }) {
        return {
            id: scenarioId,
            index: scenarios.length + 1,
            title: scenarioTitle,
            fails: [],
            startedAt: new Date().toISOString(),
            durationMs: 0,
            outcome: 'running',
            observations: [],
            checks: [],
            error: null,
        };
    }

    /** @type {Audit} */
    const audit = {
        id: exampleId,
        logDir,

        begin() {
            if (begun) return;
            begun = true;
            out({ line: `[AUDIT-BEGIN] example=${exampleId}` });
            log.header({ t: title });
            const environment = {
                node: process.version,
                platform: `${process.platform}/${process.arch}`,
                tty: Boolean(process.stdout.isTTY),
                ...env,
            };
            for (const [k, v] of Object.entries(environment)) {
                out({ line: `[AUDIT-ENV] ${k} = ${oneLine(typeof v === 'object' ? JSON.stringify(v) : v)}` });
            }
            out({ line: '' });
        },

        scenario({ id: scenarioId, title: scenarioTitle, goal, expect, fails = [], input = null }) {
            if (current) audit.end();
            current = makeScenario({ id: scenarioId, title: scenarioTitle });
            current.goal = goal;
            current.expect = expect;
            current.fails = fails;
            current.input = input;
            scenarios.push(current);
            out({ line: '' });
            out({ line: `[AUDIT-SCENARIO] ${scenarioId} · ${scenarioTitle} (${current.index})` });
            if (goal) out({ line: `  [AUDIT-GOAL] ${oneLine(goal)}` });
            if (expect) out({ line: `  [AUDIT-EXPECT] ${oneLine(expect)}` });
            if (input !== null && input !== undefined) {
                out({ line: `  [AUDIT-INPUT] ${oneLine(typeof input === 'string' ? input : JSON.stringify(input))}` });
            }
            return audit;
        },

        observe({ name, value }) {
            if (current) current.observations.push({ name, value, at: Date.now() });
            out({ line: `  [AUDIT-OBSERVE] ${name} = ${oneLine(typeof value === 'object' ? JSON.stringify(value) : String(value))}` });
            return audit;
        },

        check({ name, ok, detail, hint, expected }) {
            const d = (typeof detail === 'object' && detail !== null ? detail : {});
            /** @type {CheckRecord} */
            const rec = {
                name,
                ok,
                expected: /** @type {any} */ (d).expected ?? expected,
                observed: /** @type {any} */ (d).observed ?? (typeof detail === 'string' ? detail : undefined),
                detail: typeof detail === 'string' ? detail : /** @type {any} */ (d).detail,
                hint: hint ?? /** @type {any} */ (d).hint,
                at: Date.now(),
            };
            if (current) current.checks.push(rec);
            const shown = rec.detail ?? rec.observed ?? '';
            if (ok) out({ line: `  [AUDIT-CHECK] ✓ ${name}${shown ? ` — ${oneLine(shown)}` : ''}` });
            else {
                out({ line: `  [AUDIT-CHECK] ✗ ${name}${shown ? ` — ${oneLine(shown)}` : ''}` });
                if (rec.expected) out({ line: `    expected: ${oneLine(rec.expected)}` });
                if (rec.hint) out({ line: `    hint: ${rec.hint}` });
                process.exitCode = 1;
            }
            return ok;
        },

        skip({ name, why }) {
            if (current) current.checks.push({ name, ok: true, detail: `SKIP: ${why}`, at: Date.now() });
            out({ line: `  [AUDIT-SKIP] ${name} — ${why}` });
            return audit;
        },

        end() {
            if (!current) return audit;
            current.durationMs = Date.now() - Date.parse(current.startedAt);
            const failed = current.checks.some((c) => !c.ok) || Boolean(current.error);
            const allSkipped = current.checks.length > 0 && current.checks.every((c) => c.detail?.startsWith?.('SKIP'));
            current.outcome = failed ? 'fail' : (allSkipped ? 'skip' : 'pass');
            const mark = failed ? '✗' : (allSkipped ? '~' : '✓');
            out({ line: `[AUDIT-OUTCOME] ${mark} ${current.id} · ${current.title} (${current.checks.length} check${current.checks.length === 1 ? '' : 's'})` });
            current = null;
            return audit;
        },

        fatal(err) {
            const rec = {
                name: /** @type {any} */ (err)?.name ?? 'Error',
                message: String(/** @type {any} */ (err)?.message ?? err),
                code: /** @type {any} */ (err)?.code,
            };
            if (current) current.error = rec;
            else {
                const s = makeScenario({ id: 'fatal', title: 'uncaught error' });
                s.error = rec;
                s.outcome = 'fail';
                scenarios.push(s);
            }
        },

        summary() {
            if (finished) return { checks: 0, passed: 0, failed: 0, skipped: 0, errors: 0 };
            finished = true;
            if (current) audit.end();

            const checks = scenarios.flatMap((s) => s.checks);
            const passed = checks.filter((c) => c.ok).length;
            const failed = checks.filter((c) => !c.ok).length;
            const skipped = checks.filter((c) => c.detail?.startsWith?.('SKIP')).length;
            const errors = scenarios.filter((s) => s.error).length;
            const endedMs = Date.now();
            const record = {
                schemaVersion: 1,
                example: exampleId,
                title,
                startedAt: new Date(startedMs).toISOString(),
                endedAt: new Date(endedMs).toISOString(),
                durationMs: endedMs - startedMs,
                environment: { node: process.version, platform: process.platform, ...env },
                scenarios,
                totals: { checks: checks.length, passed, failed, skipped, errors },
            };
            const ts = new Date(startedMs).toISOString().replace(/[:.]/g, '-');
            const result = {
                example: exampleId,
                checks: checks.length,
                passed,
                failed,
                skipped,
                errors,
                durationMs: endedMs - startedMs,
                log: join(logDir, `${ts}.log`),
            };
            let writeError = null;
            try {
                mkdirSync(logDir, { recursive: true });
                const json = JSON.stringify(record, null, 2);
                const text = stripAnsi(`${chunks.join('')}\n[AUDIT-RESULT] ${JSON.stringify(result)}\n[AUDIT-END] failed=${failed} errors=${errors}\n`);
                writeFileSync(join(logDir, `${ts}.json`), json);
                writeFileSync(join(logDir, `${ts}.log`), text);
                writeFileSync(join(logDir, 'latest.json'), json);
                writeFileSync(join(logDir, 'latest.log'), text);
            } catch (err) {
                writeError = err;
            }

            // Restore the real streams before the final lines so the terminal
            // keeps the result even if a log write failed.
            /** @type {any} */ (process.stdout).write = origStdout;
            /** @type {any} */ (process.stderr).write = origStderr;
            out({ line: '' });
            log.divider();
            log.totals({ entries: { example: exampleId, checks: checks.length, passed, failed, skipped, errors, durationMs: `${endedMs - startedMs}ms` } });
            out({ line: `[AUDIT-RESULT] ${JSON.stringify(result)}` });
            if (writeError) out({ line: `[AUDIT-WARN] log not written: ${/** @type {any} */ (writeError).message}` });
            else out({ line: `[AUDIT-LOG] ${join(logDir, `${ts}.log`)}` });
            out({ line: `[AUDIT-END] failed=${failed} errors=${errors}` });
            if (failed || errors) process.exitCode = 1;
            return { checks: checks.length, passed, failed, skipped, errors };
        },

        async run(main) {
            audit.begin();
            try {
                await main();
            } catch (err) {
                audit.fatal(err);
                log.error({ m: 'Example failed', d: /** @type {any} */ (err)?.stack ?? /** @type {any} */ (err)?.message });
                process.exitCode = 1;
            } finally {
                audit.summary();
            }
        },
    };

    return audit;
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} CodexisSetup
 * @property {CodexisClient} client
 * @property {import('../../src/types.mjs').CodexisAccount} account
 * @property {string} model
 * @property {import('../../src/types.mjs').CodexisModelConfiguration} modelConfig
 * @property {string[]} availableJurisdictions
 * @property {string[]} jurisdictions
 */

/**
 * Connects to Codexis, resolves the model and jurisdictions from the account
 * catalog (never hardcodes a model), and logs the resolved options.
 * @param {{audit?: Audit|null, flags: ReturnType<typeof parseArgs>, jurisdictions?: string[]|null}} arg0
 * @returns {Promise<CodexisSetup>}
 */
export async function connectCodexis({ audit = null, flags, jurisdictions = null }) {
    loadCodexisEnv();
    const { client, account } = await initializeCodexisClient({});
    const models = await client.models.list({ limit: 50 });
    const items = models.items ?? [];
    const defaultModel = items.find((m) => m.isDefault) ?? items.find((m) => m.selected) ?? items[0];
    /** @type {import('../../src/types.mjs').CodexisModel} */
    let chosen = defaultModel;
    if (flags.model) {
        const match = items.find((m) => m.id === flags.model);
        if (!match) {
            throw new Error(`Model '${flags.model}' is not in the account catalog. Available: ${items.map((m) => m.id).join(', ')}`);
        }
        chosen = match;
    }
    if (!chosen) throw new Error('The account catalog returned no models.');
    const modelConfig = await client.models.get(chosen.id);
    const catalog = await client.jurisdictions.list({ limit: 20 });
    const availableJurisdictions = (catalog.items ?? []).map((j) => String(j.id));
    const requested = (jurisdictions ?? []).filter((j) => availableJurisdictions.includes(j));
    const effectiveJurisdictions = requested.length ? requested : availableJurisdictions;
    const missing = (jurisdictions ?? []).filter((j) => !availableJurisdictions.includes(j));
    if (missing.length) log.warn({ m: `Jurisdiction(s) not offered by this account: ${missing.join(', ')}` });

    log.option({ name: 'account', value: account.email, source: 'GET /api/v2/me' });
    log.option({ name: 'model', value: chosen.id, source: chosen.isDefault ? 'default model' : 'catalog selection' });
    const fields = Array.isArray(modelConfig.fields) ? modelConfig.fields : [];
    log.option({ name: 'reasoningEffort', value: fields.find((f) => f.key === 'reasoningEffort')?.value ?? '(server default)', source: 'models.get()' });
    log.option({ name: 'jurisdictions', value: effectiveJurisdictions.join(', '), source: 'jurisdictions.list()' });
    log.list({ title: 'account model catalog', items: items.map((m) => `${m.id}${m.isDefault ? ' (default)' : ''}${m.selected ? ' (selected)' : ''}`) });
    audit?.observe({ name: 'account.email', value: account.email });
    audit?.observe({ name: 'model', value: chosen.id });
    audit?.observe({ name: 'jurisdictions', value: effectiveJurisdictions });

    return { client, account, model: chosen.id, modelConfig, availableJurisdictions, jurisdictions: effectiveJurisdictions };
}

/**
 * Resolves the local Merci SDK checkout (or an installed peer) and initializes a
 * real Merci client. Examples pass through the public root entry point only.
 * @param {{audit?: Audit|null, flags: ReturnType<typeof parseArgs>}} arg0
 * @returns {Promise<{sdk: any, provider: string, client: any, model: string, credentials: Record<string, unknown>}>}
 */
export async function connectMerci({ audit = null, flags }) {
    loadMerciEnv();
    const sdk = await importMerciSdk();
    const provider = sdk.resolveProvider();
    const credentials = sdk.loadCredentials({ provider });
    const { client } = await sdk.initializeClient({ provider, options: credentials });
    const model = flags.merciModel ?? sdk.getDefaultModel({ provider });
    log.option({ name: 'provider', value: provider, source: 'resolveProvider()' });
    log.option({ name: 'lead model', value: model, source: 'getDefaultModel({ provider })' });
    audit?.observe({ name: 'merci.provider', value: provider });
    audit?.observe({ name: 'merci.model', value: model });
    return { sdk, provider, client, model, credentials };
}

/**
 * Imports the public Merci SDK root. Resolution order:
 *   `MERCI_SDK_ENTRY` → the sibling `merci-sdk 7.0.0` checkout → installed peer.
 * @returns {Promise<any>}
 */
export async function importMerciSdk() {
    /** @type {string[]} */
    const candidates = [];
    if (process.env.MERCI_SDK_ENTRY) {
        candidates.push(process.env.MERCI_SDK_ENTRY.startsWith('file:')
            ? process.env.MERCI_SDK_ENTRY
            : pathToFileURL(process.env.MERCI_SDK_ENTRY).href);
    }
    candidates.push(new URL('../../../merci-sdk 7.0.0/lib/index.mjs', import.meta.url).href);
    candidates.push('merci-sdk');
    /** @type {unknown[]} */
    const errors = [];
    for (const candidate of candidates) {
        try {
            return await import(candidate);
        } catch (error) {
            errors.push(error);
        }
    }
    throw new Error([
        'merci-sdk was not found.',
        'Install it as a peer, or set MERCI_SDK_ENTRY=/absolute/path/to/merci-sdk/lib/index.mjs.',
        `Tried: ${candidates.join(' | ')}`,
        `Last error: ${String(/** @type {any} */ (errors.at(-1))?.message ?? errors.at(-1))}`,
    ].join('\n'));
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------

const CLIENT_WIRE_EVENTS = new Set(['api_request', 'api_response', 'api_retry']);

/**
 * Wires the client-level observability: the three vendor-call events as
 * `log.wire` briefs, the raw `error`, chat/attachment/session lifecycle as
 * compact lines, and everything unknown at debug. Message-level events are left
 * to `wireTurnDisplay` so a snapshot does not flood the log.
 * @param {{client: CodexisClient}} arg0
 * @returns {CodexisClient}
 */
export function wireCodexisClient({ client }) {
    client.on(CODEXIS_EVENTS.CLIENT.API_REQUEST, (e) => log.wire({ kind: 'request', meta: e }));
    client.on(CODEXIS_EVENTS.CLIENT.API_RESPONSE, (e) => log.wire({ kind: 'response', meta: e }));
    client.on(CODEXIS_EVENTS.CLIENT.API_RETRY, (e) => log.wire({ kind: 'retry', meta: e }));
    client.on(CODEXIS_EVENTS.CLIENT.ERROR, (e) => log.error({ m: 'Codexis client error', d: /** @type {any} */ (e).error }));
    client.on(CODEXIS_EVENTS.CHAT.CREATED, (e) => log.flow({ from: 'chat', to: 'ready', what: /** @type {any} */ (e).chat?.id, why: 'created' }));
    client.on(CODEXIS_EVENTS.CHAT.REUSED, (e) => log.flow({ from: 'chat', to: 'ready', what: /** @type {any} */ (e).chat?.id, why: 'reused' }));
    client.on(CODEXIS_EVENTS.CHAT.DELETED, (e) => log.flow({ from: 'chat', to: 'deleted', what: /** @type {any} */ (e).chatId }));
    client.on(CODEXIS_EVENTS.ATTACHMENT.UPLOADED, (e) => {
        const a = /** @type {any} */ (e).attachment;
        log.option({ name: 'attachment', value: `${a?.name ?? '?'} · ${a?.size ?? '?'}b · ${a?.id ?? '?'}`, source: 'POST /attachments' });
    });
    client.on(CODEXIS_EVENTS.SESSION.START, (e) => log.debug({ m: `session start ${/** @type {any} */ (e).sessionId ?? ''}` }));
    client.on(CODEXIS_EVENTS.SESSION.END, (e) => log.debug({ m: `session end ${/** @type {any} */ (e).sessionId ?? ''}` }));
    client.onAny((e) => {
        const name = String(e.event ?? '');
        if (CLIENT_WIRE_EVENTS.has(name)) return;
        if (name.startsWith('codexis:message:')) return; // rendered by wireTurnDisplay
        if ([CODEXIS_EVENTS.CLIENT.ERROR, CODEXIS_EVENTS.CHAT.CREATED, CODEXIS_EVENTS.CHAT.REUSED, CODEXIS_EVENTS.CHAT.DELETED, CODEXIS_EVENTS.ATTACHMENT.UPLOADED, CODEXIS_EVENTS.SESSION.START, CODEXIS_EVENTS.SESSION.END].includes(/** @type {any} */ (name))) return;
        if (!log.isLevelEnabled({ level: 'debug' })) return;
        if (log.level === 'trace') log.dump({ label: `event:${name}`, value: e });
        else log.debug({ m: `event ${name} ${compactEvent(e)}` });
    });
    return client;
}

/**
 * Renders one session's message stream with the SDK's display conventions:
 * streamed assistant text, tool call/result pairs, citations, interactions,
 * reconnects and a final success line.
 * @param {{session: CodexisSession, audit?: Audit|null}} arg0
 * @returns {{sawText: boolean, chars: number, close: () => void}}
 */
export function wireTurnDisplay({ session, audit = null }) {
    let sawText = false;
    let chars = 0;
    /** @type {string[]} */
    const citations = [];
    const state = {
        get sawText() { return sawText; },
        get chars() { return chars; },
        get citations() { return [...citations]; },
        close() { closeAssistant(); },
    };
    const closeAssistant = () => {
        if (!log.isStreamOpen()) return;
        process.stdout.write('\n');
        log.markStreamClosed();
    };
    const openAssistant = () => {
        if (log.isStreamOpen()) return;
        log.assistant({ m: '', isStreaming: true });
    };

    session.on(CODEXIS_EVENTS.MESSAGE.TEXT, (event) => {
        const chunk = String(/** @type {any} */ (event).content ?? '');
        if (!chunk) return;
        sawText = true;
        chars += chunk.length;
        if (log.format === 'json') return; // keep NDJSON parseable
        openAssistant();
        process.stdout.write(chunk);
    });
    session.on(CODEXIS_EVENTS.MESSAGE.TEXT_REPLACE, () => {
        closeAssistant();
        log.warn({ m: 'The remote rewrote a text part; the final cited Markdown is authoritative.' });
    });
    session.on(CODEXIS_EVENTS.MESSAGE.REASONING, (event) => {
        if (log.format === 'json' || !log.isLevelEnabled({ level: 'debug' })) return;
        process.stdout.write(log.dim({ t: String(/** @type {any} */ (event).content ?? '') }));
    });
    session.on(CODEXIS_EVENTS.MESSAGE.TOOL, (event) => {
        const e = /** @type {any} */ (event);
        if (e.state === 'PENDING') log.toolCall({ n: e.toolName ?? 'tool', a: capForLog(e.part?.input ?? '', 300) });
        else if (e.state === 'COMPLETE') log.toolResult({ n: `← ${e.toolName ?? 'tool'}`, r: capForLog(e.part?.output ?? '', 500) });
        else if (e.state === 'ERROR') log.error({ m: `tool ${e.toolName ?? 'tool'} failed`, d: capForLog(e.part?.output ?? '', 300) });
    });
    session.on(CODEXIS_EVENTS.MESSAGE.CITATION, (event) => {
        // Collected and listed after the turn: a citation must not split the
        // streamed Markdown line it belongs to.
        const label = citationLabel(/** @type {any} */ (event).citation);
        if (!citations.includes(label)) citations.push(label);
    });
    session.on(CODEXIS_EVENTS.MESSAGE.INTERACTION, (event) => {
        const q = /** @type {any} */ (event).interaction;
        log.warn({ m: `CODEXIS asks: ${q?.question ?? '(question unavailable)'}` });
        audit?.observe({ name: 'interaction.question', value: q?.question ?? null });
    });
    session.on(CODEXIS_EVENTS.MESSAGE.WAIT_TIMEOUT, (event) => {
        log.warn({ m: `No snapshot before the deadline; the remote turn continues (attempt ${/** @type {any} */ (event).attempt ?? '?'}).` });
    });
    session.on(CODEXIS_EVENTS.MESSAGE.RECONNECTED, (event) => {
        log.warn({ m: `SSE reconnected (attempt ${/** @type {any} */ (event).attempt ?? '?'}).` });
    });
    session.on(CODEXIS_EVENTS.MESSAGE.COMPLETED, (event) => {
        closeAssistant();
        const r = /** @type {any} */ (event).result;
        log.success({ m: `completed · chat=${r?.chatId ?? '?'} · message=${r?.messageId ?? '?'} · ${r?.elapsedMs ?? '?'}ms · ${r?.citations?.length ?? 0} citation(s)` });
        if (citations.length) log.list({ title: 'citations', items: citations });
    });
    session.on(CODEXIS_EVENTS.MESSAGE.STOPPED, () => {
        closeAssistant();
        log.warn({ m: 'The turn was stopped.' });
    });
    session.on(CODEXIS_EVENTS.MESSAGE.FAILED, (event) => {
        closeAssistant();
        log.error({ m: 'The turn failed', d: /** @type {any} */ (event).error });
    });
    session.on(CODEXIS_EVENTS.MESSAGE.PART, (event) => {
        const p = /** @type {any} */ (event).part;
        log.debug({ m: `part type=${p?.type ?? '?'} id=${p?.partId ?? '?'}` });
    });
    return state;
}

/**
 * Streams Codexis assistant text from the client-level event bus. Use this when
 * the session is created inside a connector profile (the task tool) and the
 * example does not own the session object. Do not combine it with
 * `wireTurnDisplay` for the same session, or the text appears twice.
 * @param {{client: CodexisClient, prefix?: string}} arg0
 * @returns {{close: () => void}}
 */
export function wireCodexisTextStream({ client, prefix = 'codexis' }) {
    /** @type {string[]} */
    const citations = [];
    const close = () => {
        if (!log.isStreamOpen()) return;
        process.stdout.write('\n');
        log.markStreamClosed();
    };
    client.on(CODEXIS_EVENTS.MESSAGE.TEXT, (event) => {
        const chunk = String(/** @type {any} */ (event).content ?? '');
        if (!chunk) return;
        if (log.format === 'json') return;
        if (!log.isStreamOpen()) log.assistant({ m: '', isStreaming: true });
        process.stdout.write(chunk);
    });
    client.on(CODEXIS_EVENTS.MESSAGE.CITATION, (event) => {
        const label = citationLabel(/** @type {any} */ (event).citation);
        if (!citations.includes(label)) citations.push(label);
    });
    client.on(CODEXIS_EVENTS.MESSAGE.COMPLETED, () => {
        close();
        if (citations.length) log.list({ title: `${prefix} citations`, items: citations });
    });
    client.on(CODEXIS_EVENTS.MESSAGE.COMPLETED, close);
    client.on(CODEXIS_EVENTS.MESSAGE.STOPPED, close);
    client.on(CODEXIS_EVENTS.MESSAGE.FAILED, close);
    client.on(CODEXIS_EVENTS.MESSAGE.INTERACTION, (event) => {
        const q = /** @type {any} */ (event).interaction;
        log.warn({ m: `${prefix} asks: ${q?.question ?? '(question unavailable)'}` });
    });
    return { close };
}

/**
 * Wires the Merci `task` tool events with the same vocabulary the SDK examples
 * use (`task → name`, `task ← name`).
 * @param {any} client
 * @returns {any}
 */
export function wireTaskEvents(client) {
    client.on('task:start', (e) => {
        log.toolCall({ n: `task → ${e?.subagent_type ?? '?'}`, a: e?.description ?? '' });
        if (e?.background) log.info({ m: 'task started in the background' });
    });
    client.on('task:finish', (e) => {
        if (e?.id) process.stdout.write('\n');
        log.toolResult({ n: `task ← ${e?.subagent_type ?? '?'}`, r: capForLog(e?.result ?? '', 600) });
    });
    client.on('task:error', (e) => {
        if (e?.id) process.stdout.write('\n');
        log.error({ m: `task ✗ ${e?.subagent_type ?? '?'}`, d: e?.error });
    });
    client.on('task:fallback', (e) => {
        log.warn({ m: `task ↻ ${e?.subagent_type ?? '?'} → ${e?.fallbackModel ?? '?'} (${e?.reason ?? '?'})` });
    });
    client.on('task:hedge', (e) => {
        log.info({ m: `task ⏱ ${e?.subagent_type ?? '?'} hedged after ${e?.hedgeAfterMs ?? '?'}ms` });
    });
    return client;
}

/**
 * Wires a real Merci client: vendor-call wire briefs, the raw `error`, the
 * registry-driven catch-all from `merci-sdk` (using this example's logger), and
 * the `task:*` delegation lines.
 * @param {{client: any, sdk: any}} arg0
 * @returns {any}
 */
export function wireMerciClient({ client, sdk }) {
    const handled = new Set(['api_request', 'api_response', 'api_retry', 'error']);
    client.on('api_request', (e) => log.wire({ kind: 'request', meta: e }));
    client.on('api_response', (e) => log.wire({ kind: 'response', meta: e }));
    client.on('api_retry', (e) => log.wire({ kind: 'retry', meta: e }));
    client.on('error', (e) => log.error({ m: 'Merci error', d: e?.error ?? e }));
    if (typeof sdk.attachEventLogger === 'function') {
        sdk.attachEventLogger({
            emitter: client,
            log,
            level: 'info',
            filter: ({ name }) => !handled.has(name) && !String(name).startsWith('task:'),
        });
    }
    wireTaskEvents(client);
    return client;
}

// ---------------------------------------------------------------------------
// Persistence and operations
// ---------------------------------------------------------------------------

/**
 * A durable `CodexisChatStore` backed by one JSON file. Used to keep a matter's
 * Codexis chat id across process restarts.
 * @param {{file: string}} arg0
 * @returns {import('../../src/types.mjs').CodexisChatStore & {all: () => Record<string, string>}}
 */
export function createFileChatStore({ file }) {
    /** @returns {Record<string, string>} */
    const read = () => {
        if (!existsSync(file)) return {};
        try {
            const parsed = JSON.parse(readFileSync(file, 'utf8'));
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch {
            return {};
        }
    };
    /** @param {Record<string, string>} data */
    const write = (data) => {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
    };
    return {
        get(key) { return read()[key] ?? null; },
        set(key, chatId) { const data = read(); data[key] = String(chatId); write(data); },
        delete(key) { const data = read(); delete data[key]; write(data); },
        all() { return read(); },
    };
}

/**
 * An in-memory store with the same shape; useful for one batch run.
 * @returns {import('../../src/types.mjs').CodexisChatStore & {all: () => Record<string, string>}}
 */
export function memoryChatStore() {
    /** @type {Map<string, string>} */
    const map = new Map();
    return {
        get(key) { return map.get(key) ?? null; },
        set(key, chatId) { map.set(key, String(chatId)); },
        delete(key) { map.delete(key); },
        all() { return Object.fromEntries(map); },
    };
}

/**
 * Creates `examples/.out/<example>/<slug>/<timestamp>/` and returns it.
 * @param {{exampleId: string, slug?: string|null}} arg0
 * @returns {string}
 */
export function createOutputDir({ exampleId, slug = null }) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dir = join(EXAMPLES_ROOT, '.out', exampleId, ...(slug ? [slug] : []), stamp);
    mkdirSync(dir, { recursive: true });
    return dir;
}

/**
 * A stable directory for state that must survive process restarts (a durable
 * matter), without the timestamp segment `createOutputDir()` adds.
 * @param {{exampleId: string, slug: string}} arg0
 * @returns {string}
 */
export function createStableOutputDir({ exampleId, slug }) {
    const dir = join(EXAMPLES_ROOT, '.out', exampleId, slug);
    mkdirSync(dir, { recursive: true });
    return dir;
}

/**
 * @param {string} file
 * @returns {unknown|null}
 */
export function readJson(file) {
    if (!existsSync(file)) return null;
    try {
        return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

/**
 * @param {string} file
 * @param {unknown} value
 * @returns {string} the written path
 */
export function writeJson(file, value) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
    return file;
}

/**
 * @param {string} file
 * @param {string} text
 * @returns {string} the written path
 */
export function writeText(file, text) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`);
    return file;
}

/**
 * @param {string} file
 * @returns {string}
 */
export function readText(file) {
    return readFileSync(file, 'utf8');
}

/**
 * Runs `fn` over `items` with at most `limit` in flight; never rejects. Results
 * keep the input order.
 * @template T, R
 * @param {{items: T[], limit: number, fn: (item: T, index: number) => Promise<R>}} arg0
 * @returns {Promise<Array<{status: 'fulfilled', value: R}|{status: 'rejected', reason: unknown}>>}
 */
export async function mapLimit({ items, limit, fn }) {
    /** @type {Array<{status: 'fulfilled', value: R}|{status: 'rejected', reason: unknown}>} */
    const results = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
        for (;;) {
            const index = next;
            next += 1;
            if (index >= items.length) return;
            try {
                results[index] = { status: 'fulfilled', value: await fn(items[index], index) };
            } catch (reason) {
                results[index] = { status: 'rejected', reason };
            }
        }
    });
    await Promise.all(workers);
    return results;
}

/**
 * Deletes one Codexis chat; a cleanup failure is a warning, never a crash.
 * @param {{client: CodexisClient, chatId: string|null|undefined, label?: string}} arg0
 * @returns {Promise<boolean>}
 */
export async function deleteChat({ client, chatId, label = 'chat' }) {
    if (!chatId) return false;
    try {
        await client.chats.delete(String(chatId));
        log.flow({ from: 'chat', to: 'deleted', what: String(chatId), why: label });
        return true;
    } catch (error) {
        log.warn({ m: `Could not delete ${label} ${chatId}: ${String(/** @type {any} */ (error)?.message ?? error)}` });
        return false;
    }
}

/**
 * Deletes every chat id in `chatIds`, ignoring blanks and duplicates.
 * @param {{client: CodexisClient, chatIds: Array<string|null|undefined>, label?: string}} arg0
 * @returns {Promise<number>} deleted count
 */
export async function deleteChats({ client, chatIds, label = 'chat' }) {
    let deleted = 0;
    for (const id of [...new Set(chatIds.filter(Boolean))]) {
        if (await deleteChat({ client, chatId: id, label })) deleted += 1;
    }
    return deleted;
}

// ---------------------------------------------------------------------------
// Formatting and parsing
// ---------------------------------------------------------------------------

/**
 * @param {string} text
 * @returns {string}
 */
export function stripAnsi(text) {
    return String(text ?? '').replace(ANSI_RE, '');
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function oneLine(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
export function capForLog(value, max = 400) {
    const text = typeof value === 'string' ? value : safeJson(value);
    return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function safeJson(value) {
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

/**
 * @param {unknown} citation
 * @returns {string}
 */
export function citationLabel(citation) {
    const c = /** @type {any} */ (citation);
    const source = c?.source ?? {};
    const file = source.file ?? {};
    if (file.path) return `${source.type ?? 'file'}:${file.path}`;
    if (source.url) return `${source.type ?? 'url'}:${source.url}`;
    if (source.path) return `${source.type ?? 'file'}:${source.path}`;
    return capForLog(source, 160);
}

/**
 * @param {{parts?: Array<{type?: string}>}} result
 * @returns {Record<string, number>}
 */
export function partsSummary(result) {
    /** @type {Record<string, number>} */
    const counts = {};
    for (const part of result.parts ?? []) {
        const type = String(part.type ?? 'unknown');
        counts[type] = (counts[type] ?? 0) + 1;
    }
    return counts;
}

/**
 * @param {{text?: string, citedMarkdown?: string, status?: string, citations?: unknown[], parts?: Array<{type?: string}>, elapsedMs?: number}} result
 * @returns {{chars: number, words: number, citations: number, parts: Record<string, number>, elapsedMs: number, status: string}}
 */
export function turnStats(result) {
    const text = String(result.citedMarkdown || result.text || '');
    return {
        chars: text.length,
        words: text.trim() ? text.trim().split(/\s+/).length : 0,
        citations: (result.citations ?? []).length,
        parts: partsSummary(result),
        elapsedMs: Number(result.elapsedMs ?? 0),
        status: String(result.status ?? 'unknown'),
    };
}

/**
 * Finds the first JSON object in a model answer, tolerating a ```json fence and
 * prose around it. Returns null instead of throwing: a raw answer is still a
 * useful batch result.
 * @param {string} text
 * @returns {Record<string, unknown>|null}
 */
export function extractJson(text) {
    const source = String(text ?? '');
    const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1] : source;
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    const body = candidate.slice(start, end + 1);
    // Codexis's cited Markdown escapes brackets (`\[1\]`) and other
    // punctuation. Those are not valid JSON escapes; drop the backslash before
    // any character JSON does not allow.
    const normalized = body.replace(/\\([^"\\/bfnrtu])/g, '$1');
    try {
        const parsed = JSON.parse(normalized);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? /** @type {Record<string, unknown>} */ (parsed) : null;
    } catch {
        return null;
    }
}

/**
 * @param {string} value
 * @returns {string}
 */
export function csvCell(value) {
    const s = String(value ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * @param {{columns: string[], rows: Array<Record<string, unknown>>}} arg0
 * @returns {string}
 */
export function toCsv({ columns, rows }) {
    const lines = [columns.join(',')];
    for (const row of rows) lines.push(columns.map((c) => csvCell(row[c])).join(','));
    return `${lines.join('\n')}\n`;
}

/**
 * Compact event summary for debug lines; never includes `snapshot`, `message`
 * or `result` bodies, which can be large and may contain document text.
 * @param {any} event
 * @returns {string}
 */
function compactEvent(event) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const key of ['chatId', 'messageId', 'runId', 'sessionId', 'attempt', 'state']) {
        if (event?.[key] !== undefined) out[key] = event[key];
    }
    if (event?.chat?.id) out.chat = event.chat.id;
    if (event?.attachment?.id) out.attachment = event.attachment.id;
    return Object.keys(out).length ? safeJson(out) : '';
}
