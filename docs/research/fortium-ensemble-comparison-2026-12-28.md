# Fortium's parent fork vs this Ensemble, 2026-12-28

| Repo | Branch (newest by commit date) | Commit | Commit date |
|---|---|---|---|
| FortiumPartners/ensemble (`fortium` remote) | `fix/trd-staleness-drift-commit-time` | `98c55da63dc77b39248e8c28fcd863cbc98a6de2` | 2026-12-26 |

The parent is at 10.1.21 against this repo's 10.7.3: 304 commits behind `origin/dev`, 14 ahead. The 14 are fork-local fixes. One is worth porting.

| Mechanism | Fortium | Ensemble dev | Status |
|---|---|---|---|
| Measure TRD staleness from git commit time, not file mtime (`61b640ee`, `98c55da6`) | `packages/development/lib/engine/verbs/implement-resume.js` (one `git log` walk, dirty paths fall back to mtime, shallow clones refuse) | `implement-resume.js:282-289` uses `fs.statSync().mtimeMs`; `staleness-gate/SKILL.md:194-206` documents that a fresh clone marks every file newer than the TRD and accepts it as a non-goal | missing -> bead |
| Record the issue a PRD/TRD answers (`c3f32004`) | Source line | `packages/core/skills/source-issue-reference` | have |

## Recommendation

Port the commit-time clock. The limitation was accepted under PRD-2026-022 when no workable alternative existed; Fortium now has one with tests.
