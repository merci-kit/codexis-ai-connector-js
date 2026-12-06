// @ts-check
/**
 * @file Example logger — the Merci SDK console vocabulary, dependency-free.
 * @version 0.1.0
 *
 * Mirrors `merci-sdk/lib/support/logger.mjs` (v0.27.0, Apache-2.0) for the
 * methods the examples use, so a Codexis example looks and reads exactly like
 * an SDK example without making the standalone client depend on `merci-sdk`.
 *
 * The ANSI palette, line prefixes, level gates and JSON/NDJSON record shape are
 * the same. Only run correlation and namespaces are omitted: the Codexis event
 * envelope already carries `runId`/`sessionId`/`chatId`.
 *
 * Do not call this from `src/`. It is example plumbing, not public API.
 */

import { scrubSecrets } from '../../src/transport/redact.mjs';

/** @type {Record<string, string>} */
const ANSI = {
    reset: '\x1b[0m',
    bold: '\x1b[1m', dim: '\x1b[2m', italic: '\x1b[3m',
    underline: '\x1b[4m', strike: '\x1b[9m',
    black: '\x1b[30m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m',
    blue: '\x1b[34m', magenta: '\x1b[35m', cyan: '\x1b[36m', white: '\x1b[37m',
    gray: '\x1b[90m', brightRed: '\x1b[91m', brightGreen: '\x1b[92m',
    brightYellow: '\x1b[93m', brightBlue: '\x1b[94m', brightMagenta: '\x1b[95m',
    brightCyan: '\x1b[96m', brightWhite: '\x1b[97m',
    bgBlack: '\x1b[40m', bgRed: '\x1b[41m', bgGreen: '\x1b[42m', bgYellow: '\x1b[43m',
    bgBlue: '\x1b[44m', bgMagenta: '\x1b[45m', bgCyan: '\x1b[46m', bgWhite: '\x1b[47m',
};

/** The same shapes Merci's logger uses. Kept local so this file is standalone. */
const LIMITS = Object.freeze({
    log_truncate_chars: 160,
    log_divider_width: 72,
    log_indent_width: 2,
    log_tool_result_chars: 400,
    log_box_width: 100,
    log_box_min_width: 20,
});

/** @type {Record<string, number>} */
const LEVELS = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60, silent: 99 };

const ANSI_RE = /\x1b\[[0-9;]*m/g;

/** @param {{text: string}} arg0 @returns {string} */
function stripAnsi({ text }) { return text.replace(ANSI_RE, ''); }

function colorEnabled() {
    return Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
}

/**
 * The console-like sink `configure({ sink })` accepts: each member receives the
 * already-rendered text.
 * @typedef {Object} LogSink
 * @property {(text: string) => void} log
 * @property {(text: string) => void} error
 * @property {(text: string) => void} write
 */

/**
 * Pretty-printing console logger. Level-gated (`info`/`success`/`debug`/`trace`
 * respect `configure({ level })`); `warn`/`error` always print. `format` selects
 * `pretty` (default) or `json` (one NDJSON record per line).
 */
export class Logger {
    constructor() {
        this._level = LEVELS.info;
        this._extended = false;
        this._quiet = false;
        this._timestamps = false;
        this._colors = colorEnabled();
        this._format = 'pretty';
        this._redact = ['authorization', 'apikey', 'password', 'passwd', 'secret', 'token', 'privatekey', 'cookie', 'setcookie'];
        this._fields = {};
        this._streamOpen = false;
        /** @type {LogSink} */
        this._sink = {
            log: (t) => console.log(t),
            error: (t) => console.error(t),
            write: (t) => process.stdout.write(t),
        };
    }

    /**
     * Applies logging options. Chainable.
     * @param {{level?: string, extended?: boolean, quiet?: boolean, timestamps?: boolean, colors?: boolean, sink?: LogSink, format?: string, redact?: Array<string>, fields?: Object}} [arg0]
     * @returns {Logger}
     */
    configure({ level, extended, quiet, timestamps, colors, sink, format, redact, fields } = {}) {
        const lvl = level ?? process.env.LOG_LEVEL;
        const fmt = format ?? process.env.LOG_FORMAT;
        if (lvl !== undefined) this._level = LEVELS[lvl] ?? this._level;
        if (extended !== undefined) this._extended = Boolean(extended);
        if (quiet !== undefined) this._quiet = Boolean(quiet);
        if (timestamps !== undefined) this._timestamps = Boolean(timestamps);
        if (colors !== undefined) this._colors = Boolean(colors);
        if (sink !== undefined) this._sink = sink;
        if (fmt !== undefined) this._format = fmt;
        if (redact !== undefined) this._redact = redact;
        if (fields !== undefined) this._fields = /** @type {Record<string, any>} */ (this._redactDeep({ value: { ...this._fields, ...fields } }));
        return this;
    }

    /** @returns {string} */
    get level() { return Object.keys(LEVELS).find((k) => LEVELS[k] === this._level) ?? 'info'; }

    /** @returns {boolean} */
    get extended() { return this._extended; }

    /** @returns {string} */
    get format() { return this._format; }

    /**
     * @param {{level: string}} arg0
     * @returns {boolean}
     */
    isLevelEnabled({ level }) { return (LEVELS[level] ?? LEVELS.info) >= this._level; }

    /**
     * @param {{text: unknown, fg?: string, bg?: string, bold?: boolean, dim?: boolean, italic?: boolean, underline?: boolean, strike?: boolean}} arg0
     * @returns {string}
     */
    style({ text, fg, bg, bold, dim, italic, underline, strike }) {
        let out = String(text ?? '');
        if (!this._colors) return out;
        const codes = [];
        if (bold) codes.push(ANSI.bold);
        if (dim) codes.push(ANSI.dim);
        if (italic) codes.push(ANSI.italic);
        if (underline) codes.push(ANSI.underline);
        if (strike) codes.push(ANSI.strike);
        if (fg && ANSI[fg]) codes.push(ANSI[fg]);
        if (typeof bg === 'string' && ANSI['bg' + bg[0].toUpperCase() + bg.slice(1)]) codes.push(ANSI['bg' + bg[0].toUpperCase() + bg.slice(1)]);
        if (codes.length === 0) return out;
        return `${codes.join('')}${out}${ANSI.reset}`;
    }

    /** @param {{t: unknown}} arg0 */ black({ t }) { return this.style({ text: t, fg: 'black' }); }
    /** @param {{t: unknown}} arg0 */ red({ t }) { return this.style({ text: t, fg: 'red' }); }
    /** @param {{t: unknown}} arg0 */ green({ t }) { return this.style({ text: t, fg: 'green' }); }
    /** @param {{t: unknown}} arg0 */ yellow({ t }) { return this.style({ text: t, fg: 'yellow' }); }
    /** @param {{t: unknown}} arg0 */ blue({ t }) { return this.style({ text: t, fg: 'blue' }); }
    /** @param {{t: unknown}} arg0 */ magenta({ t }) { return this.style({ text: t, fg: 'magenta' }); }
    /** @param {{t: unknown}} arg0 */ cyan({ t }) { return this.style({ text: t, fg: 'cyan' }); }
    /** @param {{t: unknown}} arg0 */ gray({ t }) { return this.style({ text: t, fg: 'gray' }); }
    /** @param {{t: unknown}} arg0 */ white({ t }) { return this.style({ text: t, fg: 'white' }); }
    /** @param {{t: unknown}} arg0 */ bold({ t }) { return this.style({ text: t, bold: true }); }
    /** @param {{t: unknown}} arg0 */ dim({ t }) { return this.style({ text: t, dim: true }); }
    /** @param {{t: unknown}} arg0 */ italic({ t }) { return this.style({ text: t, italic: true }); }
    /** @param {{t: unknown}} arg0 */ underline({ t }) { return this.style({ text: t, underline: true }); }
    /** @param {{t: unknown}} arg0 */ strike({ t }) { return this.style({ text: t, strike: true }); }

    _ts() {
        if (!this._timestamps) return '';
        const d = new Date();
        /** @param {{n: number}} arg0 */
        const p = ({ n }) => String(n).padStart(2, '0');
        return this.gray({ t: `[${p({ n: d.getHours() })}:${p({ n: d.getMinutes() })}:${p({ n: d.getSeconds() })}] ` });
    }

    /**
     * @param {{kind: string, text: unknown, level?: string, fields?: unknown}} arg0
     */
    _out({ kind, text, level = 'info', fields }) {
        if (this._streamOpen) { this._sink.write('\n'); this._streamOpen = false; }
        const sink = this._sink[kind === 'error' ? 'error' : 'log'];
        if (this._format === 'json') {
            let body;
            try {
                body = JSON.stringify(this._record({ kind, text, level, fields: this._redactDeep({ value: fields }) }));
            } catch {
                body = JSON.stringify(this._record({ kind, text, level, fields: { fieldsDropped: 'not serializable' } }));
            }
            sink(body);
            return;
        }
        sink(scrubSecrets(this._ts() + String(text)));
    }

    /**
     * @param {{kind: string, text: unknown, level: string, fields?: unknown}} arg0
     * @returns {Record<string, unknown>}
     */
    _record({ kind, text, level, fields }) {
        /** @type {Record<string, any>} */
        const record = { ts: new Date().toISOString(), level, kind, text: scrubSecrets(stripAnsi({ text: String(text) })) };
        if (Object.keys(this._fields).length) record.context = this._fields;
        if (fields && typeof fields === 'object') Object.assign(record, fields);
        return record;
    }

    /**
     * @param {{value: unknown, seen?: Set<unknown>}} arg0
     * @returns {unknown}
     */
    _redactDeep({ value, seen = new Set() }) {
        if (value === null || typeof value !== 'object') return value;
        if (seen.has(value)) return '[CIRCULAR]';
        seen.add(value);
        if (Array.isArray(value)) return value.map((item) => this._redactDeep({ value: item, seen }));
        /** @type {Record<string, any>} */
        const out = {};
        for (const [key, item] of Object.entries(/** @type {Record<string, any>} */ (value))) {
            const redacted = this._redactPair({ k: key, v: item });
            out[key] = redacted === '[REDACTED]' ? redacted : this._redactDeep({ value: redacted, seen });
        }
        seen.delete(value);
        return out;
    }

    /**
     * @param {{k: string, v: unknown}} arg0
     * @returns {unknown}
     */
    _redactPair({ k, v }) {
        if (k && Array.isArray(this._redact) && this._redact.length) {
            const norm = String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
            if (norm && this._redact.some((r) => {
                const t = String(r).toLowerCase().replace(/[^a-z0-9]/g, '');
                return t !== '' && (norm === t || norm.endsWith(t));
            })) return '[REDACTED]';
        }
        return typeof v === 'string' ? scrubSecrets(v) : v;
    }

    /**
     * @param {{kind: string, label: unknown, msg: unknown, fg?: string, weight?: string, italic?: boolean, level?: string}} arg0
     */
    _line({ kind, label, msg, fg = 'gray', weight, level = 'info' }) {
        const body = Array.isArray(msg) ? msg.map((m) => this._str({ v: m })).join(' ') : this._str({ v: msg });
        const styled = label
            ? `${this.style({ text: label, fg, bold: weight === 'bold' })} ${body}`
            : body;
        this._out({ kind, text: styled, level });
    }

    /** @param {{v: unknown}} arg0 @returns {string} */
    _str({ v }) {
        if (v === null || v === undefined) return String(v ?? '');
        if (typeof v === 'string') return scrubSecrets(v);
        if (v instanceof Error) return v.stack || `${v.name || 'Error'}: ${v.message || ''}`;
        if (typeof v === 'object') return this.dump({ label: '', value: v, inline: true }) ?? String(v);
        return String(v);
    }

    /**
     * @param {{text: unknown, n?: number}} arg0
     * @returns {string}
     */
    truncate({ text, n = LIMITS.log_truncate_chars }) {
        const str = String(text ?? '');
        if (str.length <= n) return str;
        return str.slice(0, n) + this.dim({ t: '…' });
    }

    /** @param {{t: unknown}} arg0 */
    header({ t }) {
        this._out({ kind: 'log', text: `\n${this.style({ text: `  === ${String(t).toUpperCase()} ===`, fg: 'cyan', bold: true })}\n` });
    }

    /** @param {{t: unknown}} arg0 */
    section({ t }) {
        this._out({ kind: 'log', text: `\n${this.style({ text: `  ── ${t} ──`, fg: 'cyan', bold: true })}` });
    }

    /** @param {{n: unknown, d: unknown}} arg0 */
    step({ n, d }) {
        this._out({ kind: 'log', text: this.style({ text: `[STEP ${n}] ${d}`, fg: 'blue', bold: true }) });
    }

    /** @param {{t: unknown, sub?: unknown}} arg0 */
    phase({ t, sub }) {
        const s = sub ? ` ${this.gray({ t: `(${sub})` })}` : '';
        this._out({ kind: 'log', text: this.style({ text: `▶ ${t}`, fg: 'blue', bold: true }) + s });
    }

    /** @param {{char?: string, n?: number}} [arg0] */
    divider({ char = '─', n = LIMITS.log_divider_width } = {}) {
        this._out({ kind: 'log', text: this.gray({ t: char.repeat(Math.max(1, n)) }) });
    }

    /** Prints a blank line. */
    spacer() { this._out({ kind: 'log', text: '' }); }

    /** @param {{text: unknown, n?: number}} arg0 @returns {string} */
    indent({ text, n = LIMITS.log_indent_width }) {
        const pad = ' '.repeat(n);
        return String(text ?? '').split('\n').map((l) => pad + l).join('\n');
    }

    /** @param {{m: unknown}} arg0 */
    info({ m }) { if (this._level > LEVELS.info) return; this._line({ kind: 'log', label: this.style({ text: '[INFO]', fg: 'gray' }), msg: [m], fg: 'gray', level: 'info' }); }

    /** @param {{m: unknown}} arg0 */
    success({ m }) { if (this._level > LEVELS.info) return; this._out({ kind: 'log', text: this.green({ t: m }), level: 'info' }); }

    /** @param {{m: unknown}} arg0 */
    debug({ m }) { if (this._level > LEVELS.debug) return; this._line({ kind: 'log', label: this.style({ text: '[DEBUG]', fg: 'brightBlue' }), msg: [m], fg: 'brightBlue', level: 'debug' }); }

    /** @param {{m: unknown}} arg0 */
    trace({ m }) { if (this._level > LEVELS.trace) return; this._line({ kind: 'log', label: this.style({ text: '[TRACE]', fg: 'gray', italic: true }), msg: [m], fg: 'gray', italic: true, level: 'trace' }); }

    /** @param {{m: unknown}} arg0 */
    warn({ m }) { this._line({ kind: 'log', label: this.style({ text: '[WARNING]', fg: 'yellow', bold: true }), msg: [m], fg: 'yellow', level: 'warn' }); }

    /** @param {{m: string, d?: unknown}} arg0 */
    error({ m, d }) {
        this._out({ kind: 'error', text: this.style({ text: `[ERROR] ${m}`, fg: 'red', bold: true }), level: 'error' });
        if (d !== undefined && d !== null) this._out({ kind: 'error', text: this.red({ t: this._str({ v: d }) }), level: 'error' });
    }

    /** @param {{m: string, d?: unknown}} arg0 */
    fatal({ m, d }) {
        this._out({ kind: 'error', text: this.style({ text: `[FATAL] ${m}`, fg: 'red', bold: true, underline: true }), level: 'fatal' });
        if (d !== undefined && d !== null) this._out({ kind: 'error', text: this.red({ t: this._str({ v: d }) }), level: 'fatal' });
    }

    /** @param {{t: unknown}} arg0 */
    thinking({ t }) { this._out({ kind: 'log', text: this.style({ text: t, dim: true, italic: true }) }); }

    /** @param {{m: unknown, isStreaming?: boolean}} arg0 */
    assistant({ m, isStreaming }) {
        if (isStreaming) { this._sink.write(this.cyan({ t: 'Assistant > ' })); this._streamOpen = true; return; }
        this._out({ kind: 'log', text: `${this.cyan({ t: 'Assistant > ' })}${m}` });
    }

    /** Whether a streamed assistant line is currently open. @returns {boolean} */
    isStreamOpen() { return this._streamOpen; }

    /** Called by a turn display after it writes its own newline. */
    markStreamClosed() { this._streamOpen = false; }

    /** @param {{m: unknown, returnOnly?: boolean}} arg0 @returns {string|undefined} */
    user({ m, returnOnly }) {
        const t = `${this.yellow({ t: 'User > ' })}${m}`;
        if (returnOnly) return t;
        this._out({ kind: 'log', text: t });
    }

    /** @param {{n: unknown, a: unknown}} arg0 */
    toolCall({ n, a }) {
        this._out({ kind: 'log', text: `${this.style({ text: n, fg: 'blue', bold: true })} ${this.gray({ t: this._toolArg({ a }) })}` });
    }

    /** @param {{n: unknown, r: unknown, full?: boolean}} arg0 */
    toolResult({ n, r, full = false }) {
        const body = this._toolArg({ a: r });
        const shown = (full || this._level <= LEVELS.debug) ? body : this.truncate({ text: body, n: LIMITS.log_tool_result_chars });
        this._out({ kind: 'log', text: `${this.green({ t: n })} ${this.gray({ t: shown })}` });
    }

    /** @param {{a: unknown}} arg0 */
    _toolArg({ a }) {
        let text;
        if (typeof a === 'string') {
            text = a;
        } else {
            try { text = JSON.stringify(a, (k, v) => this._redactPair({ k, v })); } catch { text = String(a); }
        }
        return scrubSecrets(text);
    }

    /** @param {{from: string, to: string, what?: unknown, why?: string}} arg0 */
    flow({ from, to, what, why }) {
        let line = `${this.blue({ t: from })} ${this.cyan({ t: '→' })} ${this.blue({ t: to })}`;
        if (what) line += `: ${this.white({ t: what })}`;
        if (why) line += ` ${this.dim({ t: this.italic({ t: `(${why})` }) })}`;
        this._out({ kind: 'log', text: `${this.style({ text: '[FLOW]', fg: 'cyan', bold: true })} ${line}` });
    }

    /**
     * @param {{kind: string, meta: Record<string, any>, full?: boolean}} arg0
     */
    wire({ kind, meta, full = false }) {
        const m = meta ?? {};
        const showFull = full || this._level <= LEVELS.trace;
        if (kind === 'request') {
            const parts = [];
            if (m.method) parts.push(this.bold({ t: m.method }));
            if (m.url) parts.push(this.gray({ t: m.url }));
            if (m.model) parts.push(this.cyan({ t: m.model }));
            if (Array.isArray(m.messages)) parts.push(this.gray({ t: `msgs=${m.messages.length}` }));
            if (Array.isArray(m.contents)) parts.push(this.gray({ t: `contents=${m.contents.length}` }));
            if (m.params && typeof m.params === 'object') { const k = Object.keys(m.params); parts.push(this.gray({ t: `params=${k.length ? k.join(',') : '—'}` })); }
            if (m.config && typeof m.config === 'object') { const k = Object.keys(m.config); parts.push(this.gray({ t: `config=${k.length ? k.join(',') : '—'}` })); }
            if (typeof m.body === 'string') parts.push(this.gray({ t: `body=${m.body.length}b` }));
            if (m.stream) parts.push(this.gray({ t: 'stream' }));
            this._out({ kind: 'log', text: `${this.style({ text: '→', fg: 'blue', bold: true })} ${parts.join(' ')}` });
            if (showFull) {
                if (Array.isArray(m.messages) && m.messages.length) this.dump({ label: 'request.messages', value: m.messages });
                if (Array.isArray(m.contents) && m.contents.length) this.dump({ label: 'request.contents', value: m.contents });
                if (m.params && typeof m.params === 'object') this.dump({ label: 'request.params', value: m.params });
                if (m.config && typeof m.config === 'object') this.dump({ label: 'request.config', value: m.config });
                if (typeof m.body === 'string') {
                    let parsed; try { parsed = JSON.parse(m.body); } catch { parsed = m.body; }
                    this.dump({ label: 'request.body', value: parsed });
                }
            }
        } else if (kind === 'response') {
            const ms = m.latencyMs ?? m.durationMs;
            const parts = [this.style({ text: String(m.status ?? '?'), ...(m.ok === false ? { fg: 'red', bold: true } : { fg: 'green', bold: true }) })];
            if (m.url) parts.push(this.gray({ t: m.url }));
            if (ms !== undefined) parts.push(this.dim({ t: `(${this._ms({ ms })})` }));
            if (m.stream) parts.push(this.dim({ t: 'stream' }));
            this._out({ kind: 'log', text: `${this.style({ text: '←', fg: 'green', bold: true })} ${parts.join(' ')}` });
        } else if (kind === 'retry') {
            const parts = [this.style({ text: `attempt=${m.attempt}`, fg: 'yellow', bold: true })];
            const delay = m.nextDelayMs ?? m.delayMs;
            if (delay !== undefined) parts.push(this.dim({ t: `in ${delay}ms` }));
            if (m.error?.message) parts.push(this.gray({ t: m.error.message }));
            this._out({ kind: 'log', text: `${this.style({ text: '↻', fg: 'yellow', bold: true })} ${parts.join(' ')}` });
        }
    }

    /** @param {{u: Record<string, any>|null}} arg0 */
    usage({ u }) {
        if (!u) return;
        const parts = [];
        if (u.prompt_tokens != null) parts.push(`prompt=${u.prompt_tokens}`);
        if (u.completion_tokens != null) parts.push(`completion=${u.completion_tokens}`);
        if (u.total_tokens != null) parts.push(this.bold({ t: `total=${u.total_tokens}` }));
        if (u.cache_creation_input_tokens != null) parts.push(`cache_write=${u.cache_creation_input_tokens}`);
        if (u.cache_read_input_tokens != null) parts.push(`cache_read=${u.cache_read_input_tokens}`);
        if (parts.length === 0) return;
        this._out({ kind: 'log', text: `${this.style({ text: '[TOKENS]', fg: 'brightMagenta' })} ${this.gray({ t: parts.join(' · ') })}` });
    }

    /** @param {{u: Record<string, any>|null}} arg0 */
    credits({ u }) {
        if (!u) return;
        const parts = [];
        if (u.spent?.amount != null) parts.push(`spent=${u.spent.amount}`);
        if (u.updated?.current?.amount != null) parts.push(`current=${u.updated.current.amount}`);
        if (u.updated?.maximum?.amount != null) parts.push(`maximum=${u.updated.maximum.amount}`);
        if (u.updated?.license) parts.push(`license=${u.updated.license}`);
        if (parts.length === 0) return;
        this._out({ kind: 'log', text: `${this.style({ text: '[CREDITS]', fg: 'brightCyan' })} ${this.gray({ t: parts.join(' · ') })}` });
    }

    /** @param {{ms?: number, label?: string}} arg0 @returns {string} */
    latency({ ms, label = 'took' }) {
        return this.dim({ t: `(${label} ${this._ms({ ms })})` });
    }

    /** @param {{ms?: number}} arg0 */
    _ms({ ms }) {
        if (ms == null) return '?';
        return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
    }

    /** @param {{name: string, value: unknown, source?: string}} arg0 */
    option({ name, value, source }) {
        const v = this.yellow({ t: String(value) });
        const src = source ? ` ${this.dim({ t: `(${source})` })}` : '';
        this._out({ kind: 'log', text: `${this.style({ text: '[OPTION]', fg: 'cyan', bold: true })} ${name}=${v}${src}` });
    }

    /** @param {{label: string, branch: unknown, why?: string}} arg0 */
    condition({ label, branch, why }) {
        const w = why ? ` ${this.dim({ t: this.italic({ t: `— ${why}` }) })}` : '';
        this._out({ kind: 'log', text: `${this.style({ text: '[COND]', fg: 'magenta', bold: true })} ${label} ${this.cyan({ t: '→' })} ${this.white({ t: branch })}${w}` });
    }

    /** @param {{type: unknown, payload?: unknown, detail?: unknown, fields?: Record<string, unknown>}} arg0 */
    event({ type, payload, detail, fields }) {
        let line = `${this.style({ text: String(type), fg: 'brightBlue', bold: true })}`;
        if (payload) line += ` ${this.gray({ t: this._toolArg({ a: payload }) })}`;
        if (detail) line += ` ${this.dim({ t: this._toolArg({ a: detail }) })}`;
        this._out({ kind: 'log', text: `${this.style({ text: '•', fg: 'brightBlue' })} ${line}`, fields });
    }

    /** @param {{label: string, value: unknown, inline?: boolean}} arg0 @returns {string|undefined} */
    dump({ label, value, inline = false }) {
        let body;
        try {
            body = JSON.stringify(value, (k, v) => {
                const redacted = this._redactPair({ k, v });
                if (redacted instanceof Error) {
                    return {
                        ...(/** @type {Record<string, any>} */ (redacted)),
                        name: redacted.name,
                        message: redacted.message,
                        ...(redacted.stack ? { stack: redacted.stack } : {}),
                    };
                }
                return redacted;
            }, 2);
        } catch {
            body = undefined;
        }
        if (body === undefined) body = String(value ?? '');
        if (inline) return body;
        const title = label ? ` ${label} ` : ' ';
        const width = Math.min(LIMITS.log_box_width, Math.max(title.length + 2, LIMITS.log_box_min_width));
        const out = [];
        out.push(this.gray({ t: `┌─${title.padEnd(width, '─')}─┐` }));
        for (const l of body.split('\n')) out.push(this.gray({ t: `│ ${l}` }));
        out.push(this.gray({ t: `└${'─'.repeat(width + 3)}┘` }));
        this._out({ kind: 'log', text: out.join('\n') });
    }

    /** @param {{title: string, items: unknown, bullet?: string, color?: string}} arg0 */
    list({ title, items, bullet = '•', color = 'cyan' }) {
        const arr = Array.isArray(items) ? items : (items == null ? [] : [items]);
        this._out({ kind: 'log', text: `${this.style({ text: '[LIST]', fg: color, bold: true })} ${title} ${this.gray({ t: `(${arr.length})` })}` });
        for (const it of arr) {
            this._out({ kind: 'log', text: `${this.dim({ t: '  ' })}${this.style({ text: bullet, fg: color })} ${this.gray({ t: this._str({ v: it }) })}` });
        }
    }

    /** @param {{name: string, passed: boolean, detail?: string}} arg0 */
    check({ name, passed, detail }) {
        if (passed) this._out({ kind: 'log', text: `${this.green({ t: '✓' })} ${this.bold({ t: name })}${detail ? ` ${this.gray({ t: '— ' + detail })}` : ''}` });
        else this._out({ kind: 'log', text: `${this.red({ t: '✗' })} ${this.bold({ t: name })}${detail ? ` ${this.red({ t: '— ' + detail })}` : ''}` });
    }

    /** @param {{entries: Record<string, unknown>, label?: string}} arg0 */
    totals({ entries, label = 'TOTALS' }) {
        const pairs = Object.entries(entries ?? {});
        if (pairs.length === 0) return;
        const width = Math.max(...pairs.map(([k]) => k.length));
        this._out({ kind: 'log', text: this.style({ text: `  ${label}`, fg: 'cyan', bold: true }) });
        for (const [k, v] of pairs) {
            this._out({ kind: 'log', text: `  ${this.gray({ t: k.padEnd(width) })} ${this.bold({ t: String(v) })}` });
        }
    }

    /**
     * Starts a labeled timer; `done()` logs the elapsed time and returns the ms.
     * @param {{label?: string}} [arg0]
     * @returns {{done: (arg0?: {level?: string, fields?: Object}) => number}}
     */
    timer({ label = 'timer' } = {}) {
        const start = Date.now();
        return {
            done: ({ level = 'info', fields } = {}) => {
                const durationMs = Date.now() - start;
                this._out({ kind: 'log', level, text: `${this.style({ text: '[TIMER]', fg: 'gray' })} ${label} ${this.dim({ t: this._ms({ ms: durationMs }) })}`, fields: { label, durationMs, ...(fields ?? {}) } });
                return durationMs;
            },
        };
    }

    /**
     * Returns a scoped logger sharing this one's config.
     * @param {Record<string, unknown>} arg0
     * @returns {Logger}
     */
    child({ ...fields } = {}) {
        const c = new Logger();
        c._level = this._level; c._extended = this._extended; c._quiet = this._quiet;
        c._timestamps = this._timestamps; c._colors = this._colors; c._format = this._format;
        c._redact = this._redact; c._sink = this._sink;
        c._fields = /** @type {Record<string, any>} */ (this._redactDeep({ value: { ...this._fields, ...fields } }));
        return c;
    }
}

/** The shared logger singleton. */
export const log = new Logger();
