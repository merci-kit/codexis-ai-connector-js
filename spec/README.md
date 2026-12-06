# Vendored CODEXIS OpenAPI specs

These files are pinned copies of the vendor-published OpenAPI documents. They
are used only by the offline contract test (`test/contract/spec.test.mjs`); no
runtime code reads them.

| File | Vendor URL | Version | Retrieved | SHA-256 |
|---|---|---|---|---|
| `codexis-v2.openapi.yaml` | <https://docs.codexis.ai/content-assets/api/agent-v2.yaml> | `2.0.0` | 2026-12-05 | `52d7cbe2cfb6cdbc15c1c957804d5cb0a79195ce23bb61b8290be6eefd551aaf` |
| `codexis-v1.openapi.yaml` | <https://docs.codexis.ai/content-assets/api/openapi.yaml> | `0.1.0-draft` | 2026-12-05 | `0626f73fadfb20dbb4276faac762325d1e78ad7a718f6b3336088e4983dfdc3a` |

## Refresh

```bash
curl -fsSL -o spec/codexis-v2.openapi.yaml https://docs.codexis.ai/content-assets/api/agent-v2.yaml
curl -fsSL -o spec/codexis-v1.openapi.yaml https://docs.codexis.ai/content-assets/api/openapi.yaml
npm test          # the contract test fails if the client uses a path the spec does not declare
```

After refreshing, update the version and checksum in this table and rerun
`npm test` and `npm run typecheck`.

## Redistribution

The specs are vendor documentation. Confirm redistribution terms with CODEXIS
before publishing this repository as a package or distributing it outside the
organisation. If redistribution is not permitted, remove this directory from
the published `files` list and keep the contract test as a developer-only
fetch-and-hash check.
