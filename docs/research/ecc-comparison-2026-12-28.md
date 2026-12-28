# everything-claude-code (ECC) vs Ensemble, 2026-12-28

The repository has moved: `affaan-m/everything-claude-code` now redirects to `affaan-m/ECC`.

| Repo | Branch | Commit | Commit date |
|---|---|---|---|
| affaan-m/ECC | main | `88e768f5966094ce7ee163d205ce61c0a566ae31` | 2026-12-23 |

Scale: 329 skills, 72 agents, 99 commands. Most skills are language/domain pattern packs outside Ensemble's SDLC remit. I read the process-bearing ones only.

| Mechanism | ECC | Ensemble | Status |
|---|---|---|---|
| Measure whether skills/rules are followed | `skills/skill-comply/SKILL.md:1-25` | `evals/README.md` (skill arm vs baseline, `evals:compare`) | have |
| Fact-forcing PreToolUse gate | `skills/gateguard/SKILL.md:1-6` | none | decline |
| Stop-hook delivery gate | `skills/delivery-gate/SKILL.md:1-20` | trust-runtime guards, `packages/guards` | decline (its checks are disk space and learning-log mtimes, not delivery facts) |
| Planned-vs-actual diff reconciliation | `skills/change-impact/SKILL.md:1-20` | `packages/development/lib/pr-review-ledger.js:602` (changed file outside declared scope is a violation) | have |
| ADR files | `skills/architecture-decision-records/SKILL.md` | architect agent captures 3-5 line rationale in the TRD (`packages/development/agents/architect.yaml:81-83`), no `docs/adr/` | partial, not filed (below) |
| Config garbage collection | `skills/config-gc/SKILL.md` | none | decline |
| Prompt/context budget | `skills/context-budget` | `scripts/prompt-budget-baseline.json`, fold-prompt | have |

## Declined

- **gateguard.** ECC's own pilot measured about 45% more turns for the gate and shipped nothing; Ensemble's guards block on facts (trust store, push to main), not on rhetoric. Do not re-propose.
- **delivery-gate.** Mtime and disk-space checks are not delivery evidence; Ensemble's gate is `local-ci-gate` plus review cycle.
- **config-gc.** Tidies a user's `~/.claude`, which is not Ensemble's repo or lifecycle.
- **ADR skill (not filed).** The TRD already holds the rationale per feature; a second durable store would duplicate it. Re-open if owners ask for cross-feature decision lookup.
