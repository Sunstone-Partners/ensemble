---
name: ensemble-generate-docs
description: "Generate technical and user documentation from the code, including how behavior differs by configuration, and publish it through the docs-site toolchain category"
disable-model-invocation: true
model: "sonnet"
metadata:
  version: "1.0.0"
  category: implementation
---

Write documentation from the code as neutral document files, plan what changed against what is already published, and publish only that. Where the documents go is the project's `docs-site` adapter; this command never names or assumes a documentation tool.

## Constraints

- Document files are written only under WORK (`.ensemble/state/docs/`). Source code is never edited
- Publishing happens only through `docs-site` capabilities
- A document is valid when the plan says so, never because its writer says so
- Nothing is published or removed before the plan has been shown

## Capabilities

**Required:** docs-site.list, docs-site.upsert
**Optional:** docs-site.describe, docs-site.validate, docs-site.remove, docs-site.publish

## Workflow

### Phase 1: Prepare

#### Step 1.1: Resolve tools and preflight

- Resolve TOOLCHAIN_CLI (RELATIVE_PATH packages/development/lib/toolchain-cli.js), DOCS_PLAN_CLI (packages/development/lib/docs-plan.js) and DOCS_DOCUMENT_CLI (packages/development/lib/docs-document.js) with the tool-path-resolution skill (.codex/skills/tool-path-resolution/SKILL.md)
- Run: node "$TOOLCHAIN_CLI" preflight --require docs-site.list --require docs-site.upsert [add --non-interactive when FOREMAN_TASK_TITLE is set] --json. On a non-ok result name the adapter and the failing check and HALT; nothing is written or published. Otherwise RUN_ID is its `runId`

#### Step 1.2: Read the project's documentation configuration

- Read `.ensemble/docs.yaml` if it exists: `project`, `kinds`, `audiences`, `withhold`, `settings`, `discoverySkill`. A missing file or field means the defaults in references/document-format.md. `project` defaults to the repository's directory name
- `--audience <name>` narrows the audiences to that one. Any other argument limits the run to that path or subject. Either makes this a scoped run: it writes only part of the documentation, so it never removes a published document

#### Step 1.3: Ask the target what it holds

- Delete every `.md` file and the `.flattened` folder under WORK, then run: node "$TOOLCHAIN_CLI" run docs-site.list --run-id "$RUN_ID" --arg project=<project> --json > WORK/list.json. On a non-ok result print the error and HALT
- Run: node "$TOOLCHAIN_CLI" run docs-site.describe --run-id "$RUN_ID" --arg project=<project> --json > WORK/describe.json. On a non-ok result (the adapter has no describe) delete that file and continue without it

### Phase 2: Write

#### Step 2.1: Build the configuration catalogue

- Follow the docs-config-discovery skill (.codex/skills/docs-config-discovery/SKILL.md), or the skill named by `discoverySkill`, and write its document to WORK. Do this on every run, scoped or not: variants are checked against it

#### Step 2.2: Decide the documents

- Survey the code in scope and list the documents to write: key, kind, audience, title and the source paths each one is drawn from. Use only the project's kinds and audiences, and never give an audience a kind `withhold` lists for it
- When WORK/list.json already holds a document on the same subject, reuse its key so it is updated, not duplicated

#### Step 2.3: Delegate the writing

- For each document, delegate to the documentation-specialist agent via the Task tool; no other agent writes documents. Give it: the key, kind, audience, title and source paths; references/document-format.md; the catalogue file; and the instruction to write exactly one file, WORK/<key>.md, and nothing else
- Tell it to read the listed sources and state only what the code does, and to put text that applies only under certain settings in a variant section whose condition names a catalogued setting

### Phase 3: Plan

#### Step 3.1: Build the plan

- Run: node "$DOCS_PLAN_CLI" --dir WORK --published WORK/list.json [--describe WORK/describe.json when it exists] [--scoped on a scoped run]. It validates every document and prints the plan as JSON
- For each entry under `invalid`, send its errors back to the documentation-specialist once to correct that file, then build the plan again. A document still invalid is not published

#### Step 3.2: Show the plan

- Print one line per document: key and action (create, update, unchanged), then the `remove`, `outOfScope` (not covered by a scoped run, left alone), `foreign` (published by someone else, left alone), `omitted` (with the reason) and `invalid` (with errors) lists, and any warnings
- With `--dry-run`, stop here

### Phase 4: Publish

#### Step 4.1: Confirm

- Run: node "$TOOLCHAIN_CLI" confirm-status docs-site.upsert --run-id "$RUN_ID" [add --non-interactive when FOREMAN_TASK_TITLE is set] --json. If data.required is true and data.confirmed is false, ask via AskUserQuestion "Publish <N> document(s) through the <adapter> adapter? [yes/no]" and on yes run node "$TOOLCHAIN_CLI" confirm-record docs-site.upsert --run-id "$RUN_ID" --json. Non-interactive: never prompt; proceed only when already confirmed or not required

#### Step 4.2: Publish what changed

- For each document with action create or update, run: node "$TOOLCHAIN_CLI" run docs-site.validate --run-id "$RUN_ID" --arg project=<project> --arg file=<publishFile> --json. A non-ok result because the adapter has no validate is ignored; reported errors are a failure for that document
- Then run: node "$TOOLCHAIN_CLI" run docs-site.upsert --run-id "$RUN_ID" --arg project=<project> --arg file=<publishFile> --arg key=<key> --arg kind=<kind> --arg contentHash=<contentHash> --json, taking every value from the plan
- When one fails, record its key and the adapter's error and continue with the rest

#### Step 4.3: Remove and finish

- For each key under `remove` (always empty on a scoped run; never remove a key the plan does not list), run node "$TOOLCHAIN_CLI" run docs-site.remove --run-id "$RUN_ID" --arg project=<project> --arg key=<key> --json. When the adapter has no remove, report the key as stale and leave it
- If any document was published, run node "$TOOLCHAIN_CLI" run docs-site.publish --run-id "$RUN_ID" --arg project=<project> --json; an adapter without publish is not an error

## Expected Output

**Format:** the plan, then the result of publishing

**Structure:**

- **Plan**: every document with its action, plus removed, foreign, omitted and invalid documents
- **Published**: keys created and updated, with the URL when the adapter returned one
- **Failed**: each key that failed with the adapter's error. Any failed or invalid document makes the run a failure; running again retries only those, because published documents are then unchanged
