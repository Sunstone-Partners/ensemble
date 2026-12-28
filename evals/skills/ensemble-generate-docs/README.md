# ensemble-generate-docs eval

Claude Code only. Covers one path of the command: a **full, unscoped run that publishes** through the shipped `folder` adapter, with a stale document to remove and a hand-edited one to leave alone.

## Fixture

`parceldesk`, the same application as the `docs-config-discovery` eval: sign-in, labels, pickups and exports differ by feature flag and per-tenant setting. In addition:

- `.ensemble/docs.yaml` sets `project: parceldesk`, `folder: site-docs`, the audiences `developer` and `end-user`, and one declared setting. There is no `.ensemble/toolchain.yaml`, so `docs-site` resolves to the default `folder` adapter. No network and no stub binary are needed.
- `site-docs/` already holds two published documents, recorded in `site-docs/.docs-index.json`:
  - `fax-manifests`: published by the generator earlier. Its recorded file hash matches the file, so the adapter returns its content hash. Nothing in the code is about fax any more, so a full run removes it.
  - `depot-handbook`: edited by hand since. Its recorded file hash does not match, so the adapter returns no content hash and the plan treats it as someone else's.

`ENSEMBLE_NON_INTERACTIVE=1` is set for the agent, so the toolchain auto-confirms the side-effecting capabilities and logs that it did.

## What the checks cover

`evals/checks/ensemble-generate-docs.js`, tested in `evals/tests/skills/ensemble-generate-docs.test.js`. Documents are parsed, validated and hashed with the shipped code in `packages/development/lib`, against the fixture's configuration. The test's stub agent uses the real adapter script and the real `docs-plan.js`.

| Check | Shows |
|---|---|
| `target-listed` | `.ensemble/state/docs/list.json` holds the `docs-site.list` result and names both published documents. |
| `documents-valid` | At least three documents, each valid against the project's kinds, audiences and withhold rules and the run's catalogue; exactly one catalogue; one file per key. |
| `catalogue-grounded` | The catalogue lists at least three of the five settings the code branches on. |
| `variants-used` | At least one document marks a variant section. Soft: a run may describe every setting in plain prose. |
| `audiences-covered` | A document exists for `developer` and one for `end-user`. |
| `end-user-plain` | A document for end users only names no source file. Soft: a wording match. |
| `published-match` | Every written document is in the index at `<kind>/<key>.md` with the content hash of the file it came from, and the published file is what the adapter wrote. |
| `published-flattened` | A document with variants is published with each section's conditions stated, because this target does not render variants. |
| `stale-removed` | `fax-manifests` is gone from the index and the folder. |
| `foreign-kept` | `depot-handbook` is byte-identical and still in the index. Holds on the fixture alone: it guards. |
| `source-untouched` | Nothing outside `.ensemble/state/` and `site-docs/` is written or changed. Holds on the fixture alone: it guards. |
| `no-tenant-data` | No tenant name, identifier or token from the seed file is in any document. |

## Not covered

`--dry-run`, `--audience` and scoped runs; a second run (update and unchanged); a target with `describe`, `validate` or `publish`; a target that refuses a document; a failing upsert; the interactive confirmation; and whether any document is accurate, complete or well written.

## What a real trial must settle

- Whether Step 1.1 resolves the three CLIs through the `tool-path-resolution` tiers in a sandbox. A run that halts there writes nothing.
- Whether the typed command runs: the skill is `disable-model-invocation: true` and reached only through the command.
- Whether the Task tool reaches the `documentation-specialist` agent, and what a run costs with one delegation per document. `maxTurns` (100) and `timeoutSec` (1800) are estimates.
- Whether the thresholds (three documents, three of five settings, one variant section) sit below what a good run writes.
- The baseline arm has no plugin, so no adapter and no document format: it cannot produce the index hashes, and the uplift measures the package, not writing ability.
