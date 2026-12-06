#!/usr/bin/env node
// @ts-check
/**
 * Example 01 — Account discovery: who am I, which models, which jurisdictions.
 *
 * The zero-credit foundation example: no chat, no turn, no documents. It shows
 * how a host learns what the account can actually do before it spends a credit:
 *
 *   1. initialize the client and verify the account (`GET /me`);
 *   2. resolve the default model and the jurisdictions the account offers;
 *   3. read the model configuration (reasoning effort, data residency, …);
 *   4. list the server-side tools, feature flags and VM state;
 *   5. persist the whole catalog under `examples/.out/01_me/`.
 *
 * This is the example to run first on a new key, in CI, or before a production
 * release: it never creates a chat and never spends Codexis credits.
 *
 * Run: node examples/01_me.mjs
 *      node examples/01_me.mjs -v
 * Needs: CODEXISAI_API_KEY in `secret.env` (or the environment).
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
    createAudit,
    configureLogging,
    connectCodexis,
    wireCodexisClient,
    createOutputDir,
    writeJson,
    log,
} from './_shared/example-utils.mjs';

const audit = createAudit({
    metaUrl: import.meta.url,
    title: 'Example 01 — Account and catalog discovery',
    env: { credits: 'none' },
});

async function main() {
    const flags = configureLogging();
    const setup = await connectCodexis({ audit, flags, jurisdictions: ['CZ', 'EU'] });
    const { client, account } = setup;
    wireCodexisClient({ client });

    audit.scenario({
        id: 'account-catalog',
        title: 'Read the account, model, jurisdiction, tool, feature and VM catalogs',
        goal: 'Show the host what the account can do before it spends a credit.',
        expect: 'A verified account, a default model, at least one jurisdiction, a VM status, and persisted catalogs.',
        fails: [
            { code: 'BAD_KEY', symptom: 'GET /me returns 401/403', hint: 'check CODEXISAI_API_KEY and its environment' },
            { code: 'NO_MODEL', symptom: 'the model catalog is empty', hint: 'the account may not have a model assigned' },
            { code: 'NO_ARTIFACT', symptom: 'the catalog files are missing', hint: 'check examples/.out permissions' },
        ],
        input: { jurisdictions: ['CZ', 'EU'] },
    });

    const outDir = createOutputDir({ exampleId: audit.id, slug: 'catalog' });
    log.option({ name: 'output dir', value: outDir, source: 'examples/.out' });

    const [models, jurisdictions, tools, features, vm] = await Promise.all([
        client.models.list({ limit: 50 }),
        client.jurisdictions.list({ limit: 20 }),
        client.tools.list({ limit: 50 }),
        client.features.get(),
        client.vm.status(),
    ]);

    log.list({ title: 'jurisdictions', items: (jurisdictions.items ?? []).map((j) => `${j.id} — ${j.label}`) });
    log.list({ title: 'server-side tools', items: (tools.items ?? []).map((t) => `${t.toolName}${t.kind ? ` · ${t.kind}` : ''}`) });
    log.option({ name: 'features', value: Object.keys(features ?? {}).join(', ') || '(none)', source: 'GET /me/features' });
    log.option({ name: 'vm', value: /** @type {any} */ (vm)?.status ?? '(unknown)', source: 'GET /api/v1/vm' });
    const modelFields = Array.isArray(setup.modelConfig.fields) ? setup.modelConfig.fields : [];
    log.list({
        title: `model ${setup.model} fields`,
        items: modelFields.map((field) => `${field.key}=${field.value}${field.disabled ? ' (disabled)' : ''}`),
    });

    writeJson(join(outDir, 'account.json'), account);
    writeJson(join(outDir, 'catalog.json'), {
        account,
        model: setup.model,
        modelConfig: setup.modelConfig,
        models,
        jurisdictions,
        tools,
        features,
        vm,
    });

    audit.observe({ name: 'account.id', value: account.id });
    audit.observe({ name: 'models', value: (models.items ?? []).length });
    audit.observe({ name: 'jurisdictions', value: (jurisdictions.items ?? []).length });
    audit.observe({ name: 'tools', value: (tools.items ?? []).length });
    audit.observe({ name: 'vm.status', value: /** @type {any} */ (vm)?.status ?? null });

    audit.check({
        name: 'the account is verified',
        ok: Boolean(account.id && account.email),
        detail: `${account.id ?? 'no id'} · ${account.email ?? 'no email'}`,
    });
    audit.check({
        name: 'a model is resolved from the catalog',
        ok: Boolean(setup.model) && (models.items ?? []).some((m) => m.id === setup.model),
        detail: setup.model,
    });
    audit.check({
        name: 'the account offers at least one jurisdiction',
        ok: (jurisdictions.items ?? []).length > 0,
        detail: (jurisdictions.items ?? []).map((j) => j.id).join(', ') || 'none',
    });
    audit.check({
        name: 'the VM reports a status',
        ok: Boolean(/** @type {any} */ (vm)?.status),
        detail: String(/** @type {any} */ (vm)?.status ?? 'missing'),
    });
    audit.check({
        name: 'the catalogs are persisted',
        ok: existsSync(join(outDir, 'account.json')) && existsSync(join(outDir, 'catalog.json')),
        detail: outDir,
    });

    audit.end();
    log.totals({
        entries: {
            account: account.email,
            model: setup.model,
            jurisdictions: (jurisdictions.items ?? []).length,
            tools: (tools.items ?? []).length,
            artifacts: outDir,
            credits: 'none',
        },
    });
    log.success({ m: 'Catalog discovery complete; no chat was created and no credits were spent.' });
}

audit.run(main);
