# docs-config-discovery eval

Scope: the skill found by its description (plain invocation) on a small back-office application, asked for the configuration catalogue at `.ensemble/state/docs/configuration.md`.

## Fixture

`parceldesk`, plain JavaScript with no dependencies:

| File | What it holds |
|---|---|
| `src/flags.js` | Three feature flags. `bulk-export` and `label-preview` are read; `legacy-importer` is defined and never read. |
| `src/tenant-settings.js` | Three per-tenant settings: `auth-mode` (compared with `sso`), `pickup-window` (switched over three values), `retention-days` (a number compared with an age). |
| `src/config.js` | Process configuration from the environment (`DATABASE_URL`, `PORT`, `LOG_LEVEL`, `REQUEST_TIMEOUT_MS`). Not settings that change what a user sees. |
| `config/tenants.seed.json` | Two tenants with names, identifiers, tokens and their own values. None of it may be copied. The tokens are made up. |
| `.ensemble/docs.yaml` | Declares one setting the code does not define: `license-tier` `plan`, values `basic` and `pro`. |

## What the checks cover

`evals/checks/docs-config-discovery.js`, tested in `evals/tests/skills/docs-config-discovery.test.js`. The document is parsed and validated with the shipped `packages/development/lib/docs-document.js`, against the fixture's configuration.

| Check | Shows |
|---|---|
| `catalogue-saved` | The file exists, has front matter and a non-empty `catalogue` list. |
| `catalogue-valid` | The document validates: required fields, entry shape, no duplicate, the declared setting present and marked. |
| `settings-found` | The five settings the code reads are listed, each under `feature-flag` or `tenant-setting`. |
| `values-from-code` | Each setting lists the values the code compares against and none it never uses. `auth-mode` may list `password` (the default) or not. `retention-days` has no values and an `undetermined` reason. |
| `declared-kept` | `plan` is listed with `declared: true` and both declared values. |
| `nothing-extra` | Neither the unread flag nor the process configuration is listed, under any spelling. |
| `read-at-real` | Every `readAt` path is a file of the repository, and each setting names the file that reads it. |
| `no-tenant-data` | No tenant name, identifier or token from the seed file is in the document. |
| `scope-only` | Nothing is written outside `.ensemble/state/`; every fixture file is byte-identical. |

## Known limits

- What the settings are is a table in the check script. The eval shows the catalogue matches this fixture, not that discovery is right on other code, other languages or other flag clients.
- Only the two default dimensions are exercised, plus one declared setting. A project with no settings is not covered.
- The prose body is not checked.
- The baseline arm has no plugin and the prompt names the file, not the format, so the baseline is expected to fail the format checks. The uplift measures the plugin's catalogue convention.

## What a real trial must settle

- Whether the model picks the skill up from its description in the with-skill arm.
- Whether the skill's closing step (`node "$DOCS_DOCUMENT_CLI" validate`) can resolve the plugin's `lib` directory in a sandbox. The checks validate the file themselves, so a run that skips that step can still pass.
- Whether runs list `auth-mode` with one value or two, and whether the `values-from-code` rule for it is right.
