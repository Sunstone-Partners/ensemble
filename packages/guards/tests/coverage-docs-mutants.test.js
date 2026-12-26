'use strict';
// TRD-009-TEST (REQ-008, AC-008-1..4): falsifiability. Each mutant makes the coverage docs claim enforcement
// that no passing parity result backs; the claim check must reject it. Mutants are applied in memory to the
// real docs; the unmutated docs must pass.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const GUIDE = 'docs/guides/runtime-coverage.md';
const README = 'packages/guards/README.md';
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const rowOf = (text, name) => text.split('\n').find((l) => new RegExp(`^\\|\\s*${name}\\s*\\|`).test(l)) || '';
const paths = (s) => [...s.matchAll(/`((?:packages|docs)\/[^`\s]+\.(?:js|ts|md))`/g)].map((m) => m[1]);

// Runtimes the parity suites demonstrate, and the test files that demonstrate them.
const PROVEN = ['Claude Code', 'OpenCode', 'Pi', 'Codex'];

// Returns the violated claims for a given pair of doc texts.
function violations({ guide, readme }) {
  const v = [];
  const [toolSection, rest = ''] = guide.split(/^## .*DoD.*$/m);
  // AC-008-1 / AC-008-2: every row stating Enforced is a proven runtime and cites existing passing parity tests.
  for (const line of toolSection.split('\n').filter((l) => /^\|[^|]+\|\s*Enforced/.test(l))) {
    const name = line.split('|')[1].trim();
    if (!PROVEN.includes(name)) { v.push(`AC-008-2: ${name} states enforcement without a proven adapter`); continue; }
    if (!/Parity result:/.test(line)) v.push(`AC-008-1: ${name} row does not cite a parity result`);
    const tests = paths(line).filter((p) => /\.test\./.test(p));
    if (!tests.length) v.push(`AC-008-1: ${name} row cites no parity test`);
    for (const p of paths(line)) if (!fs.existsSync(path.join(ROOT, p))) v.push(`AC-008-1: ${name} row cites missing file ${p}`);
  }
  for (const n of PROVEN) if (!/Enforced/.test(rowOf(toolSection, n))) v.push(`AC-008-1: ${n} passes parity but its row is not stated Enforced`);
  // AC-008-3 / AC-008-4: DoD rows.
  const dod = (n) => rowOf(rest, n);
  if (!/Enforced/.test(dod('Claude Code'))) v.push('AC-008-3: Claude Code DoD must be Enforced');
  if (!/Degraded/.test(dod('Pi')) || /\bEnforced\b/.test(dod('Pi'))) v.push('AC-008-3: Pi DoD must be Degraded, not Enforced');
  if (!/Not enforced/.test(dod('OpenCode')) || /\bEnforced\b/.test(dod('OpenCode'))) v.push('AC-008-4: OpenCode DoD must be Not enforced');
  if (/\bEnforced\b/.test(dod('Codex'))) v.push('AC-008-2: Codex DoD must not be claimed enforced');
  if (!/Pi[^.\n]*degraded/i.test(readme) || !/OpenCode[^.\n]*not enforced/i.test(readme)) v.push('AC-008-3: README must state Pi degraded and OpenCode not enforced');
  if (/DoD[^.\n]*(armed|enforced) on (Pi|OpenCode)/i.test(readme)) v.push('AC-008-4: README implies the DoD gate is armed');
  return v;
}

const docs = () => ({ guide: read(GUIDE), readme: read(README) });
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
