'use strict';
// The coverage-docs claim check (TRD-009, REQ-008, AC-008-1..4), shared by the gate (coverage-docs.test.js, which
// runs it on the real docs) and by its falsifiability test (coverage-docs-mutants.test.js, which runs it on mutated
// docs), so a mutant is judged by the same check that guards the real docs.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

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
  if (!/Not enforced/.test(dod('Pi')) || /\bEnforced\b/.test(dod('Pi'))) v.push('AC-008-3: Pi DoD must be Not enforced, not Enforced');
  if (!/Not enforced/.test(dod('OpenCode')) || /\bEnforced\b/.test(dod('OpenCode'))) v.push('AC-008-4: OpenCode DoD must be Not enforced');
  if (/\bEnforced\b/.test(dod('Codex'))) v.push('AC-008-2: Codex DoD must not be claimed enforced');
  if (!/\bPi is not enforced/i.test(readme) || !/OpenCode[^.\n]*not enforced/i.test(readme)) v.push('AC-008-3: README must state Pi not enforced and OpenCode not enforced');
  if (/DoD[^.\n]*(armed|enforced) on (Pi|OpenCode)/i.test(readme)) v.push('AC-008-4: README implies the DoD gate is armed');
  return v;
}


const docs = () => ({ guide: read(GUIDE), readme: read(README) });

// The parity tests the guide cites on its Enforced tool-guard rows (the same rows `violations` checks for existence).
function citedParityTests(guide) {
  const [toolSection] = guide.split(/^## .*DoD.*$/m);
  const cited = [];
  for (const line of toolSection.split('\n').filter((l) => /^\|[^|]+\|\s*Enforced/.test(l))) {
    for (const p of paths(line).filter((f) => /\.test\./.test(f))) if (!cited.includes(p)) cited.push(p);
  }
  return cited;
}

// br-kxc0h.1: a cited parity test has to PASS, not only exist. Runs one test file under the jest config that can compile
// it: the Pi extension's TypeScript suites run from their own package, the rest from the root. Returns {status, output}.
const PI_DIR = 'packages/pi-extension/';
// Each cited file is run one after another, so the gate's own jest timeout has to cover all of them (coverage-docs.test.js).
const PARITY_TEST_TIMEOUT_MS = 120000;
function runParityTest(file) {
  const jest = path.join(ROOT, 'node_modules', 'jest', 'bin', 'jest.js');
  const inPi = file.startsWith(PI_DIR);
  if (inPi && !fs.existsSync(path.join(ROOT, 'packages/agent-core/dist/index.js'))) {
    const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
    const built = spawnSync(process.execPath, [tsc, '-p', 'packages/agent-core'], { cwd: ROOT, encoding: 'utf8', timeout: PARITY_TEST_TIMEOUT_MS });
    // A build killed by a signal or the timeout has no exit status (null): that is a failed build, not a passing one.
    if (built.status !== 0) return { status: built.status === null ? 1 : built.status, output: `agent-core build failed: ${built.stdout}${built.stderr}` };
  }
  const run = spawnSync(process.execPath, [jest, '--ci', '--runTestsByPath', inPi ? file.slice(PI_DIR.length) : file], {
    cwd: inPi ? path.join(ROOT, PI_DIR) : ROOT,
    encoding: 'utf8',
    timeout: PARITY_TEST_TIMEOUT_MS,
  });
  return { status: run.status === null ? 1 : run.status, output: `${run.stdout || ''}${run.stderr || ''}` };
}

// Returns one violation per cited parity test that fails. `run` is injectable so the falsifiability test can make a
// cited test fail without touching the real suites.
function failingParityTests(guide, run = runParityTest) {
  const v = [];
  for (const file of citedParityTests(guide)) {
    if (!fs.existsSync(path.join(ROOT, file))) continue; // a missing file is reported by `violations`
    const result = run(file);
    if (result.status !== 0) {
      const tail = String(result.output || '').trim().split('\n').slice(-12).join('\n');
      v.push(`AC-008-1: cited parity test ${file} does not pass (exit ${result.status})${tail ? `\n${tail}` : ''}`);
    }
  }
  return v;
}

module.exports = { PARITY_TEST_TIMEOUT_MS, violations, docs, citedParityTests, failingParityTests, runParityTest, rowOf, paths, ROOT, GUIDE, README, read, PROVEN };
