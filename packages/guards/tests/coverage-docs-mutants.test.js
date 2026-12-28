'use strict';
// TRD-009-TEST (REQ-008, AC-008-1..4): falsifiability. Each mutant makes the coverage docs claim enforcement
// that no passing parity result backs; the claim check must reject it. Mutants are applied in memory to the
// real docs; the unmutated docs must pass. The check is the one the gate runs (helpers/coverage-docs-claims.js).
const { violations, docs, citedParityTests, failingParityTests } = require('./helpers/coverage-docs-claims');

const sub = (key, from, to) => (d) => {
  const next = { ...d, [key]: d[key].replace(from, to) };
  return next;
};
const MUTANTS = [
  ['DoD: Pi claimed Enforced', sub('guide', /\| Pi \| Not enforced \|/, '| Pi | Enforced |'), /Pi DoD must be Not enforced/],
  ['DoD: Pi claimed Degraded', sub('guide', /\| Pi \| Not enforced \|/, '| Pi | Degraded |'), /Pi DoD must be Not enforced/],
  ['DoD: OpenCode claimed Enforced', sub('guide', /\| OpenCode \| Not enforced \|/, '| OpenCode | Enforced |'), /OpenCode DoD must be Not enforced/],
  ['DoD: OpenCode claimed Degraded', sub('guide', /\| OpenCode \| Not enforced \|/, '| OpenCode | Degraded |'), /OpenCode DoD must be Not enforced/],
  ['DoD: Codex claimed Enforced', sub('guide', /\| Codex \| Not claimed \|/, '| Codex | Enforced |'), /Codex DoD must not be claimed/],
  ['tool guards: unproven runtime claimed Enforced', sub('guide', /(\| Claude Code \| Enforced \|)/, '| Gemini | Enforced | none | none |\n$1'), /Gemini states enforcement without a proven adapter/],
  ['tool guards: parity citation dropped', sub('guide', /(\| Pi \| Enforced once installed \|[^\n]*?)Parity result:/, '$1Result:'), /Pi row does not cite a parity result/],
  ['tool guards: cited parity test does not exist', sub('guide', 'guard-tool-call.test.ts', 'no-such-parity.test.ts'), /missing file .*no-such-parity/],
  ['tool guards: proven runtime not stated Enforced', sub('guide', /\| Codex \| Enforced once installed \|/, '| Codex | Not enforced |'), /Codex passes parity but its row is not stated Enforced/],
  ['README: Pi not-enforced wording removed', sub('readme', /Pi is not enforced/, 'Pi is enforced'), /README must state Pi not enforced/],
  ['README: implies DoD armed on OpenCode', sub('readme', /OpenCode is not enforced/, 'DoD is armed on OpenCode; OpenCode is not enforced'), /implies the DoD gate is armed/],
];

test('the unmutated docs satisfy every coverage claim', () => {
  expect(violations(docs())).toEqual([]);
});

test.each(MUTANTS)('mutant "%s" is detected', (_n, mutate, expected) => {
  const before = docs();
  const after = mutate(before);
  expect(JSON.stringify(after)).not.toBe(JSON.stringify(before)); // the mutation really applied
  expect(violations(after).join('\n')).toMatch(expected);
});

// br-kxc0h.1: the gate judges that a cited parity test PASSES. A runner that reports one cited test failing must produce a
// violation naming that test, and a runner that passes every test must produce none.
describe('a cited parity test that fails is a violation', () => {
  const { guide } = docs();
  test('the guide cites the parity tests of all four runtimes', () => {
    const cited = citedParityTests(guide);
    for (const f of ['parity-probe.test.js', 'guard-hook.test.js', 'hook-bridge.test.js', 'guard-tool-call.test.ts']) {
      expect(cited.some((p) => p.endsWith(f))).toBe(true);
    }
  });
  test.each(citedParityTests(guide).map((f) => [f]))('%s failing is reported', (failing) => {
    const run = (file) => ({ status: file === failing ? 1 : 0, output: '' });
    const v = failingParityTests(guide, run);
    expect(v).toHaveLength(1);
    expect(v[0]).toContain(failing);
  });
  test('a failing cited test reports the tail of its output', () => {
    const run = (file) => (file.endsWith('guard-hook.test.js') ? { status: 1, output: 'line one\nthe assertion that failed' } : { status: 0, output: '' });
    expect(failingParityTests(guide, run).join('\n')).toMatch(/does not pass \(exit 1\)\nline one\nthe assertion that failed/);
  });
  test('every cited parity test passing yields no violation', () => {
    expect(failingParityTests(guide, () => ({ status: 0, output: '' }))).toEqual([]);
  });
  test('the violation names the failing test and its exit status', () => {
    const run = (file) => ({ status: file.endsWith('guard-hook.test.js') ? 1 : 0, output: '' });
    expect(failingParityTests(guide, run).join('\n')).toMatch(/guard-hook\.test\.js does not pass \(exit 1\)/);
  });
});
