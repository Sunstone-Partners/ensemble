'use strict';
// TRD-009 (REQ-008, AC-008-1..4): the coverage documentation follows the demonstrated parity result.
const fs = require('fs');
const path = require('path');
const { dodReport } = require('../lib/dod-status');
const claims = require('./helpers/coverage-docs-claims');

const ROOT = path.join(__dirname, '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SURFACES = ['docs/guides/runtime-coverage.md', 'packages/guards/README.md', 'README.md',
  'packages/pi/README.md', 'packages/codex/README.md', 'docs/HOOKS_GUIDE.md'];
const row = (text, name) => text.split('\n').find((l) => new RegExp(`^\\|\\s*${name}\\s*\\|`).test(l)) || '';

test('the claim check (the one the mutant tests run) finds no violation in the real docs', () => {
  expect(claims.violations(claims.docs())).toEqual([]);
});

// br-kxc0h.1: the gate fails when a cited parity test fails, not only when it is missing. Runs every test file the guide
// cites on an Enforced row, each under the jest config that compiles it.
test('every parity test the coverage guide cites passes', () => {
  const cited = claims.citedParityTests(claims.docs().guide);
  expect(cited.length).toBeGreaterThanOrEqual(8);
  expect(claims.failingParityTests(claims.docs().guide)).toEqual([]);
}, claims.PARITY_TEST_TIMEOUT_MS * 20); // a ceiling, not a count: each cited file may take up to PARITY_TEST_TIMEOUT_MS plus one agent-core build, so 20 budgets; the guide cites 8 today and the assertion above only requires at least 8

describe('AC-008-1: a runtime the parity suites show enforcing is stated active, with mechanism and result', () => {
  const guide = read('docs/guides/runtime-coverage.md');
  test.each([
    ['Claude Code', /pre-bash\.js/],
    ['OpenCode', /bridge\.js/],
    ['Pi', /tool_call/],
    ['Codex', /ensemble-codex-guard/],
  ])('%s row states enforcement active, names its mechanism and cites the parity result', (rt, mech) => {
    const r = row(guide, rt);
    expect(r).toMatch(/Enforced/);
    expect(r).toMatch(mech);
    expect(r).toMatch(/Parity result:/);
    expect(r).toMatch(/\.test\./);
  });
});

describe('AC-008-2: no blanket Claude-Code-only or unproven enforcement claim survives', () => {
  test.each(SURFACES)('%s no longer says guards are unsupported on Pi/Codex/OpenCode', (f) => {
    const t = read(f);
    expect(t).not.toMatch(/guards[^.\n]*(run|work)[^.\n]*Claude Code only/i);
    expect(t).not.toMatch(/Guards[^.\n]*not supported on (Pi|Codex|OpenCode)/);
    expect(t).not.toMatch(/Runtime support \(Claude Code only\)/);
  });
  test('the guide states that a runtime is enforced only where the parity suites show it', () => {
    expect(read('docs/guides/runtime-coverage.md')).toMatch(/only where .*parity/is);
  });
});

describe('AC-008-3 / AC-008-4: DoD rows follow the DoD status report', () => {
  const guide = read('docs/guides/runtime-coverage.md');
  test('Claude Code DoD enforced, Pi and OpenCode not enforced, Codex not claimed', () => {
    const rep = dodReport();
    expect(rep.pi.level).toBe('not-enforced');
    expect(rep.opencode.level).toBe('not-enforced');
    const dodRow = (n) => row(guide.split(/^## .*DoD.*$/m)[1] || '', n);
    expect(dodRow('Claude Code')).toMatch(/Enforced/);
    expect(dodRow('Pi')).toMatch(/Not enforced/);
    expect(dodRow('Pi')).not.toMatch(/\bEnforced\b/);
    expect(dodRow('OpenCode')).toMatch(/Not enforced/);
    expect(dodRow('Codex')).toMatch(/Not claimed|Not evaluated/i);
    expect(dodRow('Codex')).not.toMatch(/\bEnforced\b/);
  });
  test('the guards README does not imply the DoD gate is armed on Pi or OpenCode', () => {
    const t = read('packages/guards/README.md');
    expect(t).toMatch(/\bPi is not enforced/i);
    expect(t).toMatch(/OpenCode[^.\n]*not enforced/i);
  });
});
