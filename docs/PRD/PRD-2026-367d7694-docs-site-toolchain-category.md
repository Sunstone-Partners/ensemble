---
document_id: PRD-2026-367d7694
label: prd-docs-site
version: 1.3.1
status: Locked
date: 2026-12-26
scale_depth: STANDARD
total_requirements: 23
readiness_score: 4.0
design_readiness_score: null
Source-Issue: #703
---

# PRD-2026-367d7694: Documentation Generation With a Pluggable Docs Site

## PRD Health Summary

- **Requirements:** 23 (19 Must, 4 Should, 0 Could, 0 Won't)
- **Acceptance criteria:** 87; every requirement has at least two (100% coverage)
- **Complexity:** 3 High (REQ-007, REQ-010, REQ-013), 10 Medium, 10 Low
- **Risk flags:** 14: REQ-001, REQ-004, REQ-006, REQ-007, REQ-008, REQ-010, REQ-012, REQ-013, REQ-014, REQ-015, REQ-016, REQ-017, REQ-022, REQ-023
- **Dependencies:** 45 cross-requirement dependencies (see Dependency Map)
- **Unresolved clarification markers:** 0
- **Constitution compliance:** passed (`docs/standards/constitution.md`, Non-Negotiable Rules 1-9). Rules 3, 6 and 7 are carried by the Exit criteria and REQ-020; rule 8 by REQ-012; rule 4 by the Out of scope list.

## Product Summary

**Problem:** Ensemble can write documentation, but only into three fixed files. The `documentation-specialist` agent is limited by `packages/development/lib/doc-maintenance.js` to `README.md`, `AGENTS.md` and `docs/UserGuide.md`. A team that publishes documentation somewhere else (a static site, a hosted documentation product, or a site the company built itself) has no way to tell Ensemble where documentation goes, and Ensemble has no way to ask what is already published there. There is also no model for documentation that differs by configuration: an application whose behavior changes by feature flag or by per-tenant setting is documented as if it had one behavior.

**Who feels it:** Teams whose documentation lives outside the repository's README, and teams that ship one application to many tenants with different settings.

**Solution:** Three parts.

- **A `docs-site` toolchain category.** It is the fifteenth category, with a versioned capability contract like the other fourteen. A project selects its documentation target in `.ensemble/toolchain.yaml`, and a company can supply its own adapter under `.ensemble/adapters/` without changing Ensemble.
- **A neutral document model.** A document is one Markdown file with front matter. It carries its identity, kind, audience, the source it was generated from, and section-level variants keyed to configuration conditions. Adapters receive that file. They never receive a target-specific payload from Ensemble.
- **A `generate-docs` command.** It discovers the application's configuration dimensions, plans which documents to create, update or remove by comparing against what the target already holds, delegates the writing to `documentation-specialist`, and publishes through the resolved adapter.

**Success:** A project with no documentation configuration gets generated documents written to a folder in the repository. A project that selects another adapter gets the same documents published to that target with no change to any command, agent or skill. A document describing behavior that differs by feature flag or tenant setting carries one variant block per differing behavior, and a target that cannot render variants still receives every block, labelled.

**Decisions already made by the maintainer of this proposal:**

- The documentation target is a toolchain category, not a new configuration mechanism.
- Variants are per section, not per page.
- Configuration dimensions are discovered from the code. Feature flags and per-tenant settings are the two dimensions assumed.
- Both technical and end-user documentation are in scope from the first release.
- No adapter for a specific company's site ships in Ensemble. The shipped default writes Markdown files to a folder.
- The contract asks as little of a target as possible. No field, vocabulary or rule exists because one particular site has it (REQ-022).

**Out of scope (Won't, this release):**

- Adapters for named hosted documentation products or static site generators. The contract makes them possible; this release ships only the default.
- Resolving which tenant has which setting value. Ensemble documents behavior per setting value. Mapping tenants to values is the target's concern.
- Rendering. Ensemble produces Markdown and metadata. How a target displays variants, navigation or search is the target's concern.
- Translating documents into other languages.
- Scheduled or unattended regeneration (Constitution rule 4: Foreman owns scheduling).
- Changing what `doc-maintenance.js` does for `README.md`, `AGENTS.md` and `docs/UserGuide.md`.

## User Analysis

**Roles:**

- **Team lead:** selects the documentation target and decides which audiences are generated.
- **Developer:** runs `generate-docs` during or after feature work and reviews the result.
- **Adapter author:** connects a documentation target to the contract.
- **Reader:** an engineer, an operator or an end user who reads the published result. The reader never touches Ensemble.

**Pain points:** documentation is written by hand after the fact or not at all; the published site drifts from the code because nothing compares them; configuration-dependent behavior is described once, for one configuration; each team that wants generated documentation on its own site would have to fork a command to name its tool.

**Success metrics:**

- A second run of `generate-docs` with no code change publishes nothing.
- Every feature flag and tenant setting read by the code under documentation appears in the configuration catalogue, or is listed as undetermined with the reason.
- Swapping the selected adapter requires an edit to `.ensemble/toolchain.yaml` only.

## Approvals and Decision Ownership

- **Approver:** The Ensemble repository owner (maintainer).
- **Acceptance criteria the approver judges against:** REQ-001 through REQ-023, and in particular that adding the category changes nothing for a project that never uses it, and that no command, agent or skill outside an `adapter-*` directory names a documentation tool.

## Entry and Exit Criteria

**Entry:**

- The maintainer agrees that a fifteenth category is the right seam (Open Question 1). Met: agreed on issue #703.
- The three open questions below are answered or explicitly deferred. Met: all three answered on issue #703.

**Exit:**

- `toolchain-cli validate` accepts the shipped default adapter and rejects an adapter that omits a required `docs-site` capability.
- `generate-docs` run against a fixture project produces the expected documents through the default adapter, and produces nothing on an unchanged second run.
- Tests cover every acceptance criterion below, and the checks can fail: breaking a guard makes a check fail (Constitution rule 7).
- Generated command artifacts match their sources, and `npm run validate` and `npm run generate:validate` pass.

## Requirements

### Category and Contract

### REQ-001: `docs-site` is a toolchain category (Must) [RISK: a fifteenth category touches every place that enumerates the fourteen]

**Complexity:** Medium

- AC-001-1: Given the category contract, adapter manifest and toolchain config schemas, when each is read, then `docs-site` is an accepted category name in all three.
- AC-001-2: Given `packages/development/toolchain/categories/docs-site.yaml`, when it is validated, then it conforms to the category contract schema at version `1.0`.
- AC-001-3: Given `npm run generate`, when it completes, then `docs/toolchain/contracts/docs-site.md` exists and the contracts index lists the category.
- AC-001-4: Given a project that never sets `docs-site` and never runs `generate-docs`, when any existing command runs, then its behavior and output are unchanged.
- AC-001-5: Given the tests and scripts that enumerate categories, when they run, then each counts fifteen and none hardcodes fourteen.

### REQ-002: The contract's required capabilities are `list` and `upsert` (Must)

**Complexity:** Low

- AC-002-1: Given `docs-site.list`, when it succeeds, then it returns one entry per published document carrying `key` and `contentHash`, and carrying `kind`, `title`, `status` and `updatedAt` only where the target has them. The `project` input identifies one project on a target that hosts several; an adapter for a target that holds a single project ignores it.
- AC-002-2: Given `docs-site.upsert` with inputs `project`, `file`, `key`, `kind` and `contentHash`, when it succeeds, then it returns `status`, `key`, `action` (`created`, `updated` or `unchanged`) and, where the target has one, `url`.
- AC-002-3: Given `docs-site.list` is declared `sideEffect: false` and `docs-site.upsert` is declared `sideEffect: true`, when preflight runs, then health checks run before the first `upsert` and are not required before `list`.
- AC-002-4: Given an adapter that omits either capability, when `toolchain-cli validate` runs against it, then validation fails naming the missing capability.
- AC-002-5: Given the `contentHash` passed to `upsert`, when `list` later reports that document, then it returns the same value verbatim. The target stores it and never computes, interprets or replaces it. An adapter whose target cannot store it returns an empty `contentHash`.

### REQ-003: Optional capabilities have documented fallbacks (Should)

**Complexity:** Low

The optional capabilities are `docs-site.describe`, `docs-site.get`, `docs-site.remove`, `docs-site.validate` and `docs-site.publish`.

- AC-003-1: Given an adapter without `describe`, when `generate-docs` runs, then it assumes every kind and audience is accepted and variants are not rendered, and it flattens variants (REQ-009).
- AC-003-2: Given an adapter without `remove`, when the plan contains a document to remove, then the document is reported as stale and left in place, and the run does not fail.
- AC-003-3: Given an adapter without `validate`, when `generate-docs` runs, then Ensemble's own document validation (REQ-006) is the only check before `upsert`.
- AC-003-4: Given an adapter without `publish`, when `generate-docs` finishes its upserts, then the run ends there with no error.
- AC-003-5: Given an adapter without `get`, when a document's published content is needed, then `contentHash` from `list` is used and the body is not fetched.

### REQ-004: The shipped default writes Markdown to a folder (Must) [RISK: the adapter writes files at paths built from caller-supplied names]

**Complexity:** Medium

- AC-004-1: Given no configuration, detection signal or user setting selects a `docs-site` adapter, when the category is resolved, then the shipped default from `toolchain.default.yaml` is used.
- AC-004-2: Given the default adapter and a document with key `k` and kind `c`, when it is upserted, then one Markdown file is written under the configured folder at a path derived only from `c` and `k`.
- AC-004-3: Given the default adapter, when `upsert` runs, then it records the `contentHash` it was given in an index file in the folder, and `list` returns it from there. When a document's file no longer holds the bytes that were written, `list` returns an empty `contentHash` for it, so a document edited by hand is published again.
- AC-004-4: Given a key containing `..`, an absolute path or a path separator, when it reaches the default adapter, then the write is refused (Constitution rule 2).
- AC-004-5: Given the default adapter, when it runs on Windows and on Linux, then the paths it reports use `/` on both.

### Document Model

### REQ-005: A document is one Markdown file with front matter (Must)

**Complexity:** Low

- AC-005-1: Given a document file, when it is read, then its front matter carries `schemaVersion`, `key`, `kind`, `audience` and `title`, and may carry `project`, `summary` and `status`.
- AC-005-2: Given `kind`, when it is validated, then it is one of the kinds in the project's documentation configuration. With none configured, the shipped defaults apply: `reference`, `architecture`, `feature`, `how-to`, `user-guide` and `configuration`.
- AC-005-3: Given `audience`, when it is validated, then it is a non-empty list drawn from the audiences in the project's documentation configuration. With none configured, the shipped defaults apply: `developer`, `architect`, `operator` and `end-user`.
- AC-005-4: Given `status`, when it is present, then it is one of `draft`, `published` or `deprecated`. When it is absent the document is treated as published, and a target with no notion of status is never sent one it must honor.
- AC-005-5: Given a document, when it is read, then it may carry `sources`: a list of repository-relative paths and the commit they were read at.
- AC-005-6: Given a kind or audience name, when it must be translated into a target's own vocabulary, then the translation is in that target's adapter and nowhere in Ensemble.

### REQ-006: Ensemble validates a document before any adapter sees it (Must) [RISK: an invalid document reaching a target that does not validate]

**Complexity:** Medium

- AC-006-1: Given a document file missing a required field or carrying a value outside REQ-005's sets, when it is validated, then validation fails naming the field and the file.
- AC-006-2: Given a document whose front matter or body contains a secret-shaped literal as defined by the existing adapter credential scan, when it is validated, then validation fails and the value is not echoed (Constitution rule 1).
- AC-006-3: Given a document that fails validation, when `generate-docs` runs, then no `upsert` is attempted for it and the remaining documents still proceed.
- AC-006-4: Given the validator, when it is run from the command line against a file, then it exits non-zero on failure, so an adapter author can use it without running the whole command.

### REQ-007: Ensemble owns the content hash, and it makes publishing idempotent (Must) [RISK: any change to the hash rule makes every published document look changed]

**Complexity:** High

The hash is computed by Ensemble over the neutral document and is opaque to every target. A target may keep a hash of its own for its own purposes; Ensemble never sees or compares it.

- AC-007-1: Given a document, when its content hash is computed, then it is the lowercase hexadecimal SHA-256 of the UTF-8 bytes of the canonical front matter, one line feed, and the normalized body.
- AC-007-2: Given the canonical front matter, when it is built, then it is JSON with no insignificant whitespace and object keys sorted by code point at every level; fields that are absent, null or an empty list are omitted; `sources` is omitted; `audience` is sorted because it is a set; every other list keeps its written order.
- AC-007-3: Given the normalized body, when it is built, then line endings are line feeds, text is in Unicode NFC, and trailing whitespace at the end of the file is reduced to one line feed. Strings in the front matter are in NFC too.
- AC-007-4: Given the same document on Windows and on Linux, when the hash is computed, then the two hashes are equal, and a test pins the hash of a fixed document.
- AC-007-5: Given a document whose hash equals the `contentHash` the target reports for its key, when the plan is built, then the document is marked unchanged and is not upserted.
- AC-007-6: Given a target that reports an empty `contentHash` for a key, when the plan is built, then the document is classified update and is upserted.
- AC-007-7: Given a document with variants, when the hash is computed, then it is computed before flattening (REQ-009), so the same document hashes the same whichever target is selected.

### Variants and Configuration

### REQ-008: Variants are declared per section (Must) [RISK: marker-like text inside a code block, list or quote read as a variant]

**Complexity:** Medium

- AC-008-1: Given a document with variants, when it is read, then front matter `variants` lists each variant's `id` and its `when` conditions, and the body marks each variant's extent with an opening `<!-- variant:ID -->` and a closing `<!-- /variant:ID -->` carrying the same `id`.
- AC-008-2: Given a `when` condition, when it is validated, then it names a `dimension`, a `key` and one or more `values`. A dimension is any name the configuration catalogue lists (REQ-010); `feature-flag` and `tenant-setting` are the two the shipped discovery skill looks for, and a project may declare others.
- AC-008-3: Given a variant `id` declared in front matter with no marker in the body, or a marker with no declaration, when the document is validated, then validation fails naming the `id`.
- AC-008-4: Given a body rendered by a Markdown renderer that knows nothing about variants, when it is displayed, then every variant's content is visible and no marker text is.
- AC-008-5: Given nested or overlapping variant markers, when the document is validated, then validation fails.
- AC-008-6: Given a marker, when it is recognized, then it starts its line and nothing else is on that line, it is outside any list, block quote and code block, and its `id` matches `[a-z0-9][a-z0-9-]*`. One `id` may mark more than one section, and each section has its own opening and closing marker.

### REQ-009: Variants are flattened for targets that cannot render them (Must)

**Complexity:** Low

- AC-009-1: Given a target that does not declare variant support, when a document with variants is upserted, then each variant block is preceded by a visible label stating its conditions in words.
- AC-009-2: Given a target that declares variant support through `describe`, when a document with variants is upserted, then the document is passed unflattened.
- AC-009-3: Given flattening, when it runs twice on the same input, then the output is identical.

### REQ-010: A configuration catalogue is discovered from the code (Must) [RISK: invented values, or tenant data copied into the catalogue]

**Complexity:** High

- AC-010-1: Given a project, when discovery runs, then it produces a catalogue listing each feature flag and tenant setting found, with `dimension`, `key`, the values observed, the default where one can be determined, and the paths where it is read.
- AC-010-2: Given a setting whose values cannot be determined from the code, when it is catalogued, then it is listed as undetermined with the reason, and is not given invented values.
- AC-010-3: Given the catalogue, when documents are generated, then it is published as one document whose front matter carries a `catalogue` list and whose body describes the same settings in prose. Its kind is `configuration` unless the project configures another.
- AC-010-4: Given the catalogue, when it is written, then it contains setting names and values only, and no tenant names, tenant identifiers or credential values.
- AC-010-5: Given a project that declares settings in the `settings` list of `.ensemble/docs.yaml`, when the catalogue is validated, then it must list each declared setting, marked `declared: true`, with every declared value.
- AC-010-6: Given a `catalogue` entry, when it is validated, then it carries `dimension`, `key` and `values`, and may carry `default`, `description`, `readAt` (repository-relative paths), `declared` and `undetermined` with its reason. A document without a `catalogue` field is never treated as the catalogue, whatever its kind.
- AC-010-7: Given the `catalogue` list, when the content hash is computed, then it is part of the canonical front matter, with entries ordered by `dimension` then `key`, so a changed setting republishes the catalogue and a reordering does not.

### REQ-011: Variant conditions refer only to catalogued settings (Should)

**Complexity:** Low

- AC-011-1: Given a variant whose `when` names a `key` absent from the catalogue, when the document is validated during `generate-docs`, then validation fails naming the key.
- AC-011-2: Given a variant whose `when` names a value not listed for its key, when the document is validated, then a warning names the value and the run continues.

### REQ-012: How configuration is discovered is a skill, not code (Must) [RISK: hardcoding one team's flag library into Ensemble]

**Complexity:** Medium

- AC-012-1: Given the discovery instructions, when they are located, then they are in the `docs-config-discovery` skill, a project can name a replacement in `discoverySkill` of `.ensemble/docs.yaml`, and no JavaScript in Ensemble names a feature-flag library or a tenancy framework (Constitution rule 8).
- AC-012-2: Given the catalogue's structure, when it is validated, then that validation is code, because the structure is a guarantee the validator and the adapters depend on.

### Command

### REQ-013: `generate-docs` plans before it writes (Must) [RISK: a wrong classification removes a published page]

**Complexity:** High

- AC-013-1: Given `generate-docs`, when it runs, then it calls `docs-site.list` once and builds a plan classifying every document as create, update, unchanged or remove.
- AC-013-2: Given the plan, when it is built, then it is shown before any `upsert` or `remove` is attempted.
- AC-013-3: Given a dry-run argument, when the command runs, then the plan is shown and no side-effecting capability is called.
- AC-013-4: Given a published document whose key no source produces any longer, when the plan is built, then it is classified as remove only if `list` returned a content hash for it. Only `upsert` records one, so the hash marks a document Ensemble published; a document without one is reported and left in place. A document whose regeneration failed validation is never classified as remove, and a run limited to part of the project removes nothing.

### REQ-014: Writing is delegated to `documentation-specialist` (Must) [RISK: accepting the writing agent's own statement that a document is valid]

**Complexity:** Medium

- AC-014-1: Given a document classified create or update, when it is written, then the `documentation-specialist` agent writes it and no second writing agent is introduced.
- AC-014-2: Given the delegation, when the agent returns a document, then the document is validated (REQ-006) before it is accepted, and the agent's own statement that it is valid is not used (Constitution rule 5).
- AC-014-3: Given the agent's existing limit to three paths, when `generate-docs` delegates to it, then the agent writes only to the command's working folder for document files, and the three-path limit still holds for every other use.

### REQ-015: Audience selects what is generated (Must) [RISK: technical detail published to end users]

**Complexity:** Medium

- AC-015-1: Given the project's documentation configuration lists audiences, when `generate-docs` runs, then only documents for those audiences are generated.
- AC-015-2: Given the project's documentation configuration states which kinds an audience may receive, when a document outside that rule is validated, then it is rejected. The shipped default withholds `reference` and `architecture` from `end-user`, and a project can change or remove that rule.
- AC-015-3: Given a target that reports through `describe` that it does not accept an audience, when the plan is built, then documents for that audience are omitted and reported.

### REQ-016: A failed publish is visible and does not stop the rest (Must) [RISK: a failed publish hidden by the successes after it]

**Complexity:** Medium

- AC-016-1: Given one `upsert` fails, when the run continues, then the remaining documents are still attempted and the command ends with a failure listing each failed key and the adapter's error.
- AC-016-2: Given a health check fails in preflight, when the command runs, then no `upsert` is attempted and the failing adapter and check are named.
- AC-016-3: Given a run that ends with failures, when it is run again, then documents already published are classified unchanged and only the failed ones are retried.

### REQ-017: The command stays inside its prompt budget (Must) [RISK: `npm run validate` fails on budget]

**Complexity:** Low

- AC-017-1: Given the new command and skill, when `npm run validate` runs, then both are within their entries in `scripts/prompt-budget-baseline.json` and no existing entry was raised to make room.
- AC-017-2: Given the skill's reference files, when its word count is computed, then they are counted with its `SKILL.md`, so moving text into a reference does not escape the budget.

### Quality and Guidance

### REQ-018: No command, agent or skill names a documentation tool (Must)

**Complexity:** Low

- AC-018-1: Given `scripts/lint-provider-refs.js`, when it runs, then no file outside an `adapter-*` directory names a documentation product, static site generator or documentation host.
- AC-018-2: Given the new command, skills and libraries, when they are searched, then the only binary named in a shell-command position is `node` running an Ensemble script, and every documentation target is reached through a `docs-site` capability.

### REQ-019: New agents, skills and libraries are registered (Must)

**Complexity:** Low

- AC-019-1: Given any new `packages/development/lib/*.js`, when `npm run validate` runs, then its symlink exists in `packages/full/lib/`.
- AC-019-2: Given the new command and skills, when `npm run generate`, `generate:pi` and `generate:codex` run, then the generated outputs match their sources.

### REQ-020: Tests cover the contract on Windows and Linux (Must)

**Complexity:** Low

- AC-020-1: Given the document validator, the content hash, variant flattening and the default adapter, when their tests run, then each has tests in its own new file.
- AC-020-2: Given path handling in the default adapter and in any new script, when it is tested, then a test asserts `/`-separated output for an input built with `path.sep`.

### REQ-021: An adapter author has a guide (Should)

**Complexity:** Low

- AC-021-1: Given the adapter authoring guide, when it is read, then it has a section on `docs-site` covering the document file, the content hash, variant support and how to wrap an HTTP API in a binary the runner can call.
- AC-021-2: Given the guide's worked example, when it is validated with `toolchain-cli validate`, then it passes.

### REQ-022: The contract is neutral toward targets (Must) [RISK: a rule copied from one site into the model]

**Complexity:** Medium

- AC-022-1: Given a fixture adapter for a minimal target that implements only `list` and `upsert`, reports keys with an empty `contentHash`, and has no notion of project, status, audience, kind or variants, when it is validated and `generate-docs` runs against it, then validation passes and every document is published.
- AC-022-2: Given a project that configures its own kinds and audiences, when `generate-docs` runs, then it uses them and no shipped default name is required to be present.
- AC-022-3: Given the contract, the document model and the validator, when they are reviewed, then each required field and each rule is needed by the generator itself (to identify, plan or write a document), and none is present only because a particular target stores or enforces it.
- AC-022-4: Given a target with stricter rules than the model, when a document breaks them, then the target rejects it through `validate` or `upsert` and the error is reported (REQ-016); the rule is not added to Ensemble.

### REQ-023: The model-driven steps have evals (Should) [RISK: discovery and writing are the half no unit test reaches]

**Complexity:** Medium

- AC-023-1: Given `ensemble-generate-docs` and `docs-config-discovery`, when `npm run evals:coverage` runs before the command is merged, then each has an eval or an exemption whose reason a reviewer accepted, and neither is listed as missing.
- AC-023-2: Given a fixture project with a known set of feature flags and tenant settings, when the discovery eval runs, then the catalogue it wrote passes validation, lists each known setting, and contains no setting the fixture does not read.
- AC-023-3: Given the same fixture, when the command eval runs with the dry-run argument against the default adapter, then every document written passes validation, the plan lists each as create, and nothing is published.

## Goals and Non-Goals

**Goals:**

- One seam between Ensemble and any documentation target.
- Documentation that states how behavior differs by configuration.
- Publishing that is safe to repeat.

**Non-Goals:**

- Becoming a documentation site, a renderer or a search index.
- Shipping adapters for specific products in this release.
- Knowing which tenant has which settings.

## Open Questions

None open. The three questions below were put to the maintainers in issue #703, and the repository owner confirmed each answer there on 2026-12-27.

1. **Is a fifteenth category the right seam?** Confirmed: yes. The alternative, a separate configuration file read only by `generate-docs`, would duplicate adapter resolution, trust, the allowlist and health checks.
2. **Where does the generator's own configuration live?** Confirmed: `.ensemble/docs.yaml`: the optional `project`, the kinds and audiences in use and which to generate, any rule on which kinds an audience may receive, the default adapter's `folder` and any declared configuration keys. Settings specific to one adapter, such as a site's base URL, stay with that adapter and its environment, because the `adapters:` block of `toolchain.yaml` allows only status mappings.
3. **Which package owns the command?** Confirmed: `packages/development`, beside `documentation-specialist` and the toolchain.

## Dependency Map

- REQ-002, REQ-003 and REQ-004 depend on REQ-001.
- REQ-006 depends on REQ-005 and REQ-008.
- REQ-007 depends on REQ-005.
- REQ-009 depends on REQ-008 and REQ-003 (`describe`).
- REQ-011 depends on REQ-008 and REQ-010.
- REQ-013 depends on REQ-002 and REQ-007.
- REQ-014, REQ-015 and REQ-016 depend on REQ-013 and REQ-006.
- REQ-021 depends on REQ-002 through REQ-009.
- REQ-010 depends on REQ-005.
- REQ-012 depends on REQ-010.
- REQ-017, REQ-018 and REQ-019 depend on REQ-012 and REQ-013.
- REQ-020 depends on REQ-004 through REQ-009.
- REQ-022 depends on REQ-002, REQ-005 and REQ-013.
- REQ-023 depends on REQ-012 and REQ-013.

**Suggested delivery, each within the hand-written diff guideline:**

1. The category, its contract, the schema changes, the generated contract docs and the default adapter, which the category needs before `npm run validate` passes (REQ-001 to REQ-004).
2. The document model: validator, content hash and variant flattening (REQ-005 to REQ-009).
3. A fixture adapter for a minimal target (REQ-022).
4. The configuration catalogue and its discovery skill (REQ-010 to REQ-012).
5. The `generate-docs` command and its evals (REQ-013 to REQ-017, REQ-023).
6. The guide (REQ-021).

## Implementation Readiness Gate

| Dimension | Score | Note |
| --- | --- | --- |
| Completeness | 4 | Contract, document model, variants, catalogue, command, guide and evals are all covered. How a target renders variants is deliberately left to the target. |
| Testability | 4 | Every requirement has at least two verifiable criteria. The discovery and writing steps can only be verified by eval (REQ-023), not by unit test. |
| Clarity | 4 | The hash rule, marker syntax and removal rule are stated exactly. Which documents a run chooses to write is left to the command's judgement. |
| Feasibility | 4 | The contract, document model, catalogue validation and publishing plan are built and tested against two adapters. The command has not yet been run against a real project. |

**Overall: 4.0 (PASS).** First score; there is no earlier one to compare with. Delivery is issue-driven from #703, one pull request per step of the suggested delivery.

## Changelog

- 1.0.0 (2026-12-26): Initial draft.
- 1.0.1 (2026-12-26): The content hash is Ensemble's own and opaque to targets (REQ-002, REQ-004, REQ-007). Literal variant marker syntax (REQ-008).
- 1.1.0 (2026-12-26): Neutrality toward targets (REQ-022). Kinds, audiences and the audience rule are project-configurable defaults; `project`, `summary` and `status` are optional; variant dimensions are open; only `key` and `contentHash` are required from `list`.
- 1.1.1 (2026-12-26): The configuration catalogue is structured front matter, not body-only (REQ-010).
- 1.2.0 (2026-12-26): Linked to issue #703 and the open questions answered as proposed there. `upsert` takes `key` and `kind`. The default adapter keeps the content hash in an index file. Variant markers start their line at the top level, and one id may mark several sections. Delivery steps 1 and 3 reordered.
- 1.3.0 (2026-12-26): Brought in line with the implementation. Removal is decided by the stored content hash (AC-013-4). Declared settings live in the `settings` list and are enforced by catalogue validation (AC-010-5). The discovery skill is named and replaceable through `discoverySkill` (AC-012-1).
- 1.3.1 (2026-12-27): Refinement pass. Open questions recorded as confirmed by the repository owner on #703. Health summary recalculated. Complexity on every requirement and risk notes on REQ-004, REQ-007, REQ-008, REQ-010, REQ-013, REQ-014, REQ-016 and REQ-022. Added AC-017-2 and AC-018-2. Added REQ-023 (evals for the command and the discovery skill). Acceptance criteria under REQ-008 and REQ-010 put in number order. Dependency map completed. First readiness score: 4.0. Status set to Locked.
