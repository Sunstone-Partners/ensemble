'use strict';
// The coverage-docs claim check (TRD-009, REQ-008, AC-008-1..4), shared by the gate (coverage-docs.test.js, which
// runs it on the real docs) and by its falsifiability test (coverage-docs-mutants.test.js, which runs it on mutated
// docs), so a mutant is judged by the same check that guards the real docs.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..', '..');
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

module.exports = { violations, docs, rowOf, paths, ROOT, GUIDE, README, read, PROVEN };
