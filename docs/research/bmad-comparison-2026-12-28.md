# BMAD Method vs Ensemble, 2026-12-28

Supersedes `docs/comparison-bmad.md` and the BMAD row of `docs/research/competitive-analysis-2026-03-28.md`.

| Repo | Branch | Commit | Commit date |
|---|---|---|---|
| bmad-code-org/BMAD-METHOD | main | `2047f07bc848a1f92fa28790237092cf3d260427` | 2026-12-22 |

Depth of reading: README-level structure plus `tools/validate_file_refs.py`, `evals/` and `skills/` listings. Persona and workflow content was not read this cycle.

| Mechanism | BMAD | Ensemble | Status |
|---|---|---|---|
| Skill-relative file-reference validator | `tools/validate_file_refs.py:1-30` | `scripts/validate-skills.js:3` runs the agentskills reference validator over frontmatter. I scanned every source SKILL.md for backticked `references/`, `scripts/`, `assets/`, `templates/` paths: 5 hits, all resolve elsewhere (e.g. `packages/git/skills/act-local-ci/scripts/run-act.js`), none broken | decline: no demonstrated defect |
| Skill evals | `evals/{method,core-tools,...}` | `evals/README.md` (headless harness, with-skill vs baseline arms, `evals:coverage`, `evals:compare`) | have |
| Generated-help freshness checks | `tools/check_help_freshness.py` | `npm run generate:validate`, CI drift job | have |
| Persona agents with scale-adaptive depth | `skills/method/*` | 38 YAML agents plus orchestrators; scale detection in `ensemble-create-prd/SKILL.md:62` | have |

## Declined

- **File-reference validator.** Re-open only if a real broken reference ships; the scan above found none.
- **Named personas.** Already weighed in `docs/comparison-bmad.md`; Ensemble's specialist agents cover the role split.
