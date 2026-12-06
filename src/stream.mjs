// @ts-check
/**
 * @file Snapshot-to-delta tracker.
 * @version 0.1.0
 *
 * CODEXIS v2 sends a full snapshot on each SSE event, not token deltas. The
 * tracker keeps the last state per part and emits the same convenient
 * `text`/`reasoning` delta events a Merci consumer expects. A rewritten part
 * that is not a prefix of the previous text emits `text_replace` instead.
 */

/** @typedef {import('./types.mjs').CodexisMessageSnapshot} CodexisMessageSnapshot */
/** @typedef {import('./types.mjs').CodexisPart} CodexisPart */
/** @typedef {import('./types.mjs').CodexisStreamEvent} CodexisStreamEvent */

/**
 * @typedef {Object} PartState
 * @property {string} type
 * @property {string} text
 * @property {string} signature
 */

export class PartTracker {
    /** @type {Map<string, PartState>} */
    #parts = new Map();
    /** @type {Set<string>} */
    #citations = new Set();

    reset() {
        this.#parts.clear();
        this.#citations.clear();
    }

    /**
     * @param {CodexisMessageSnapshot} snapshot
     * @returns {CodexisStreamEvent[]}
     */
    apply(snapshot) {
        /** @type {CodexisStreamEvent[]} */
        const events = [];
        for (const part of snapshot.message?.parts ?? []) {
            if (!part || typeof part.partId !== 'string') continue;
            const type = String(part.type ?? 'unknown');
            if (type === 'text' || type === 'reasoning') {
                const next = String(part.text ?? (type === 'text' ? part.citedMarkdown : '') ?? '');
                const previous = this.#parts.get(part.partId);
                if (!previous || previous.type !== type) {
                    if (next) {
                        events.push(type === 'text'
                            ? { type: 'text', partId: part.partId, content: next, text: next, citedMarkdown: String(part.citedMarkdown ?? '') }
                            : { type: 'reasoning', partId: part.partId, content: next, text: next });
                    }
                    this.#parts.set(part.partId, { type, text: next, signature: next });
                } else if (next.startsWith(previous.text)) {
                    const delta = next.slice(previous.text.length);
                    if (delta) {
                        events.push(type === 'text'
                            ? { type: 'text', partId: part.partId, content: delta, text: next, citedMarkdown: String(part.citedMarkdown ?? '') }
                            : { type: 'reasoning', partId: part.partId, content: delta, text: next });
                    }
                    this.#parts.set(part.partId, { type, text: next, signature: next });
                } else {
                    events.push({ type: 'text_replace', partId: part.partId, text: next });
                    this.#parts.set(part.partId, { type, text: next, signature: next });
                }
                if (type === 'text') {
                    for (const citation of part.citations ?? []) {
                        if (!citation || this.#citations.has(citation.citationId)) continue;
                        this.#citations.add(citation.citationId);
                        events.push({ type: 'citation', citation });
                    }
                }
                continue;
            }

            const signature = partSignature(part);
            const previous = this.#parts.get(part.partId);
            if (previous && previous.signature === signature) continue;
            this.#parts.set(part.partId, { type, text: '', signature });
            if (type === 'tool') {
                events.push({
                    type: 'tool',
                    partId: part.partId,
                    part,
                    toolName: part.toolName,
                    toolCallId: part.toolCallId,
                    state: part.state,
                });
            } else if (type === 'file' || type === 'skill' || type === 'agent') {
                events.push({ type, partId: part.partId, part });
            } else {
                events.push({ type: 'part', partId: part.partId, part });
            }
        }
        return events;
    }
}

/**
 * A cheap change detector: text length + tool state + output size.
 * @param {CodexisPart} part
 * @returns {string}
 */
function partSignature(part) {
    if (part.type === 'tool') {
        return `${part.state ?? ''}:${Array.isArray(part.output) ? part.output.length : 0}`;
    }
    if (part.type === 'text' || part.type === 'reasoning') {
        return `${String(part.text ?? '').length}:${String(part.citedMarkdown ?? '').length}`;
    }
    try {
        return JSON.stringify(part).slice(0, 2048);
    } catch {
        return String(part.partId);
    }
}
