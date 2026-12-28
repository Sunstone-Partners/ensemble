# GitHub Spec Kit vs Ensemble, 2026-12-28

Supersedes the Spec Kit section of `docs/comparison-other-frameworks.md` (written against Ensemble v5.0.0, 2026-09-02). Ensemble is now 10.7.3.

| Repo | Branch | Commit | Commit date |
|---|---|---|---|
| github/spec-kit | main | `571736d35db0f0611f2faf90bc0703f2eb632670` | 2026-12-22 |
| Ensemble (this checkout) | origin/dev | see `git log origin/dev -1` at cycle time | 2026-12-28 |

Spec Kit moves an idea to code through `constitution -> specify -> clarify -> plan -> tasks -> analyze -> implement`, plus `checklist` and `converge` (`templates/commands/*.md`), extended by catalogued extensions and presets.

## Feature map

| Mechanism | Spec Kit | Ensemble | Status |
|---|---|---|---|
| Cross-artifact consistency pass | `templates/commands/analyze.md:125-140` | `packages/development/lib/trd-checks.js:369` (`analyzeTrd`), skill `ensemble-analyze-requirements/SKILL.md:12-33` adds a PRD/TRD contradiction scan | have |
| Unresolved-ambiguity markers | `templates/spec-template.md:98-99` (`[NEEDS CLARIFICATION]`) | written by `ensemble-create-prd/SKILL.md:51`; **never checked afterwards**: the warnings at `trd-checks.js:399-405` ignore them | partial -> bead |
| Vague-adjective detection | `analyze.md:134` | none deterministic | decline (see below) |
| Requirements-quality checklist ("unit tests for English") | `templates/commands/checklist.md:10-30` | adversarial PRD review in create-prd; `validateTrd` structure checks `trd-checks.js:195` | have (equivalent intent) |
| Assess built code against spec, append remaining tasks | `templates/commands/converge.md:2` | `ensemble-verify-requirements/SKILL.md:12`, `completion-verification` skill | have |
| Phase hooks (`before_plan`, `after_implement` ...) | `extensions/git/extension.yml:56-111` | `.ensemble/hooks.yaml` `command.start`/`command.end`, `packages/lifecycle-claude/CHANGELOG.md:16` | have (coarser, covers the same points) |
| Extension and preset catalogs | `extensions/README.md`, `presets/` | plugin marketplace plus toolchain adapters (`packages/development/lib/toolchain/adapters.js`) | have |
| Constitution | `templates/constitution-template.md` | `docs/standards/constitution.md`, PRD records constitution compliance (`evals/tests/pilot-evals.test.js:110`) | have |

## Recommendations

- File one bead: carry unresolved `[NEEDS CLARIFICATION]`/TBD markers into the `analyze` and `validate` gates, so a PRD with open questions cannot read READY.

## Declined

- **Vague-adjective lint as deterministic code.** Spec Kit does it through an LLM prompt. A regex over "fast/robust/secure" fires on legitimate prose and trains reviewers to ignore the gate. Ensemble's analyze skill already runs an LLM contradiction scan; a prompt line there is cheaper than a lint. Revisit only if a measured escape shows up.
