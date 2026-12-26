'use strict';
// TRD-009-TEST (REQ-008, AC-008-1..4): falsifiability. Each mutant makes the coverage docs claim enforcement
// that no passing parity result backs; the claim check must reject it. Mutants are applied in memory to the
// real docs; the unmutated docs must pass. The check is the one the gate runs (helpers/coverage-docs-claims.js).
const { violations, docs } = require('./helpers/coverage-docs-claims');

const sub = (key, from, to) => (d) => {
  const next = { ...d, [key]: d[key].replace(from, to) };
  return next;
};
const MUTANTS = [
  ['DoD: Pi claimed Enforced', sub('guide', /\| Pi \| Degraded \|/, '| Pi | Enforced |'), /Pi DoD must be Degraded/],
  ['DoD: OpenCode claimed Enforced', sub('guide', /\| OpenCode \| Not enforced \|/, '| OpenCode | Enforced |'), /OpenCode DoD must be Not enforced/],
  ['DoD: OpenCode claimed Degraded', sub('guide', /\| OpenCode \| Not enforced \|/, '| OpenCode | Degraded |'), /OpenCode DoD must be Not enforced/],
  ['DoD: Codex claimed Enforced', sub('guide', /\| Codex \| Not claimed \|/, '| Codex | Enforced |'), /Codex DoD must not be claimed/],
  ['tool guards: unproven runtime claimed Enforced', sub('guide', /(\| Claude Code \| Enforced \|)/, '| Gemini | Enforced | none | none |\n$1'), /Gemini states enforcement without a proven adapter/],
  ['tool guards: parity citation dropped', sub('guide', /(\| Pi \| Enforced \|[^\n]*?)Parity result:/, '$1Result:'), /Pi row does not cite a parity result/],
  ['tool guards: cited parity test does not exist', sub('guide', 'guard-tool-call.test.ts', 'no-such-parity.test.ts'), /missing file .*no-such-parity/],
  ['tool guards: proven runtime not stated Enforced', sub('guide', /\| Codex \| Enforced once installed \|/, '| Codex | Not enforced |'), /Codex passes parity but its row is not stated Enforced/],
  ['README: Pi degraded wording removed', sub('readme', /Pi is degraded/, 'Pi is enforced'), /README must state Pi degraded/],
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
