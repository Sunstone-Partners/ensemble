'use strict';

/**
 * Owner policy for dev merges: a person approves only a change to security or permission behaviour, to Ensemble's public
 * surface, or one that raises Ensemble's token usage. An ordinary product change (a test-only PR such as #829, a bug fix, a
 * refactor) needs zero humans once required CI is green and the automated review is clean.
 *
 * The rule lives in the policy (`mediumRequiresHuman: false` in REVIEW.md), not in code: the library default stays one human,
 * so a repository (or an unreadable policy) that does not opt in keeps the strict behaviour. These tests run the real chain
 * (paths, tier, approvals, gate) on the policy this repository ships, and on the same chain without the key.
 */

const fs = require('fs');
const path = require('path');

const { HANDLERS } = require('../lib/pr-review-cli');

const BASE = 'e'.repeat(40);
const HEAD = 'a'.repeat(40);
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const NO_PEER = { needsAnotherPerson: false, reason: 'reviewed', evidencePaths: [] };
const DESCRIPTION = ['## Summary', '', 'Change.', '', '## Testing', '', 'Ran the suite.', '', '## Risk', '', 'Low.', '', '## How to revert', '', 'Revert the commit.', ''].join('\n');

const POLICY_TEXT = fs.readFileSync(path.join(REPO_ROOT, 'REVIEW.md'), 'utf8');
const SHIPPED = HANDLERS.policy({ text: POLICY_TEXT, baseSha: BASE, sourceSha: BASE }).policy;
// The same policy with the opt-in removed: what a repository that has not chosen the rule gets.
const STRICT = { ...SHIPPED, mediumRequiresHuman: true };

/** Paths, tier, approvals and gate for a PR changing `changedPaths`, with the given reviews, on the real handlers. */
function chain(changedPaths, { policy = SHIPPED, reviews = [], author = 'agent-bot', policyToGate = true } = {}) {
  const paths = HANDLERS.paths({ changedPaths, declaration: { sourceSha: BASE, sensitive: policy.sensitivePaths, high: policy.highPaths }, baseSha: BASE });
  const tier = HANDLERS.tier({ kinds: [{ kind: 'product', paths: changedPaths }], paths, policy, author, secondAssessment: NO_PEER });
  const approvals = HANDLERS.approvals({ reviews, headSha: HEAD, tier, policy, author });
  const gate = HANDLERS.gate({
    ledger: [],
    approvals,
    tier,
    ...(policyToGate ? { policy } : {}),
    description: HANDLERS.description({ body: DESCRIPTION, agentAuthored: false }),
    security: { status: 'clean', findings: [] },
    coverage: { status: 'complete', gaps: [] },
    headSha: HEAD,
  });
  return { tier, approvals, gate };
}

describe('the shipped policy opts into zero humans for an ordinary product change', () => {
  test('REVIEW.md carries mediumRequiresHuman: false and the loader reads it, not as an unknown key', () => {
    expect(SHIPPED.mediumRequiresHuman).toBe(false);
    const loaded = HANDLERS.policy({ text: POLICY_TEXT, baseSha: BASE, sourceSha: BASE });
    expect((loaded.rejected || []).map((entry) => entry.key)).not.toContain('mediumRequiresHuman');
  });

  test('a non-boolean value is rejected and the strict default stands', () => {
    const block = ['```ensemble-review-policy', JSON.stringify({ sourceSha: BASE, mediumRequiresHuman: 'no' }), '```'].join('\n');
    const loaded = HANDLERS.policy({ text: block, baseSha: BASE, sourceSha: BASE });
    expect(loaded.policy.mediumRequiresHuman).toBe(true);
    expect(loaded.rejected.map((entry) => entry.key)).toContain('mediumRequiresHuman');
  });

  test('a #829-shaped test-only change reaches humansRequired 0 and a mergeable gate with no approval', () => {
    const { tier, approvals, gate } = chain(['scripts/tests/generate-skills-in-drift-chain.test.js']);
    expect(tier).toMatchObject({ ok: true, tier: 'medium', effectiveTier: 'medium', humansRequired: 0 });
    expect(approvals).toMatchObject({ satisfied: true, humansRequired: 0 });
    expect(gate).toMatchObject({ mergeable: true, blockers: [] });
  });

  test('an ordinary library fix and a skill text edit also need no human', () => {
    for (const changed of [['packages/development/lib/trd-parser.js'], ['packages/development/skills/ensemble-fix-issue/references/phase-3-execution.md'], ['docs/guides/x.md']]) {
      const { tier, approvals, gate } = chain(changed);
      expect(tier.humansRequired).toBe(0);
      expect(approvals.satisfied).toBe(true);
      expect(gate.mergeable).toBe(true);
    }
  });

  test('a gate handed only the tier record, with no policy of its own, fails closed: the policy is the only thing that lowers Medium', () => {
    const { gate } = chain(['scripts/tests/x.test.js'], { policyToGate: false });
    expect(gate.mergeable).toBe(false);
  });

  test('the same PR on a policy without the opt-in keeps one human: the library default is strict', () => {
    const { tier, approvals, gate } = chain(['scripts/tests/x.test.js'], { policy: STRICT });
    expect(tier).toMatchObject({ effectiveTier: 'medium', humansRequired: 1 });
    expect(approvals.satisfied).toBe(false);
    expect(gate.mergeable).toBe(false);
  });

  test('a tier record forged to say medium needs zero, without the opt-in, does not lower the floor', () => {
    const { tier } = chain(['scripts/tests/x.test.js'], { policy: STRICT });
    const forged = { ...tier, humansRequired: 0 };
    const approvals = HANDLERS.approvals({ reviews: [], headSha: HEAD, tier: forged, policy: STRICT, author: 'agent-bot' });
    expect(approvals).toMatchObject({ satisfied: false, humansRequired: 1 });
  });
});

describe('the policy, not the tier record, decides that Medium needs no human (review finding on PR #814)', () => {
  const { humansFloor } = require('../lib/pr-review-tier');
  const OPEN = { mediumRequiresHuman: false };
  test('a record that says false cannot lower the floor when the policy is strict, absent or unreadable', () => {
    expect(humansFloor('medium', STRICT, OPEN)).toBe(1);
    expect(humansFloor('medium', { mediumRequiresHuman: true }, OPEN)).toBe(1);
    expect(humansFloor('medium', null, OPEN)).toBe(1);
    expect(humansFloor('medium', 'nonsense', OPEN)).toBe(1);
  });
  test('a policy that opts in lowers it only when the record agrees or there is none; a stale or strict record keeps one human', () => {
    expect(humansFloor('medium', OPEN)).toBe(0);
    expect(humansFloor('medium', OPEN, OPEN)).toBe(0);
    expect(humansFloor('medium', OPEN, { mediumRequiresHuman: true })).toBe(1);
    expect(humansFloor('medium', OPEN, {})).toBe(1);
    expect(humansFloor('medium', OPEN, 'x')).toBe(1);
  });
  test('other tiers are untouched by either source', () => {
    expect(humansFloor('high', OPEN, OPEN)).toBe(2);
    expect(humansFloor('low', OPEN, OPEN)).toBe(0);
  });
  test('end to end: a forged record that says false is refused by the approvals evaluator under a strict policy', () => {
    const { tier } = chain(['scripts/tests/x.test.js'], { policy: STRICT });
    const forged = { ...tier, mediumRequiresHuman: false, humansRequired: 0 };
    expect(HANDLERS.approvals({ reviews: [], headSha: HEAD, tier: forged, policy: STRICT, author: 'agent-bot' })).toMatchObject({ satisfied: false, humansRequired: 1 });
  });
});

describe('the three human-gated categories, the sensitive floor and release stay gated under the shipped policy', () => {
  const gated = {
    'security and permission code (trust CLI)': ['packages/development/lib/trust-cli.js'],
    'security and permission code (trust runtime)': ['packages/development/lib/trust-runtime/guard.js'],
    'security and permission code (old guards)': ['packages/development/lib/old-guards.js'],
    'public surface (agent-core package)': ['packages/agent-core/src/index.ts'],
    'public surface (pi-extension package)': ['packages/pi-extension/src/index.ts'],
    'security and permission code (guard hooks)': ['packages/guards/hooks/pre-bash.js', 'packages/guards/hooks/stop-gate.js', 'packages/guards/hooks/user-prompt.js', 'packages/guards/hooks/hooks.json'],
    'security and permission code (permitter hook)': ['packages/full/hooks/permitter.js', 'packages/permitter/hooks/permitter.js', 'packages/permitter/hooks/hooks.json', 'packages/permitter/lib/matcher.js', 'packages/permitter/lib/allowlist-loader.js'],
    'security and permission code (full guard hook entry points)': ['packages/full/hooks/pre-bash.js', 'packages/full/hooks/stop-gate.js', 'packages/full/hooks/user-prompt.js', 'packages/full/hooks/old-guards-check.js', 'packages/full/hooks/hooks.json'],
    'security and permission code (development pre-bash hook)': ['packages/development/hooks/pre-bash.js', 'packages/development/hooks/hooks.json'],
    'token usage (the prompt word-count baseline)': ['scripts/prompt-budget-baseline.json'],
    'a CI workflow (review control plane)': ['.github/workflows/ci.yml'],
    'the review policy itself (review control plane)': ['REVIEW.md'],
    'the review gate code (review control plane)': ['packages/development/lib/pr-review-gate.js'],
    'a release script': ['scripts/release-prep.js'],
  };

  for (const [name, changed] of Object.entries(gated)) {
    test(`${name} is High and still needs a person`, () => {
      const { tier, approvals, gate } = chain(changed);
      expect(tier.effectiveTier).toBe('high');
      expect(tier.humansRequired).toBeGreaterThanOrEqual(1);
      expect(approvals.satisfied).toBe(false);
      expect(gate.mergeable).toBe(false);
    });
  }

  test('a gated PR is not rescued by a mixed change: one gated path among ordinary ones keeps the humans', () => {
    const { tier, gate } = chain(['scripts/tests/x.test.js', 'packages/development/lib/trust-cli.js']);
    expect(tier.effectiveTier).toBe('high');
    expect(gate.mergeable).toBe(false);
  });

  test('a sensitive path keeps two humans, whatever mediumRequiresHuman says', () => {
    const { tier } = chain(['.github/workflows/ci.yml']);
    expect(tier.humansRequired).toBe(2);
  });
});
