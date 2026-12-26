'use strict';
// TRD-001 (REQ-004, AC-004-1, AC-004-2): the parity probe reports per-runtime enforcement truthfully.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { RUNTIMES, PRE_BASH, runProbe } = require('./helpers/parity-probe');

const claude = { argv: ['node', PRE_BASH] };
let dir;
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-adapters-')); });
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

// A Codex-style adapter: wraps the real engine but denies with stdout JSON and exit 0 (Codex ignores exit 2).
function codexLike() {
  const f = path.join(dir, 'codex-like.js');
  fs.writeFileSync(f, `const {spawnSync}=require('child_process');
const r=spawnSync('node',[${JSON.stringify(PRE_BASH)}],{input:require('fs').readFileSync(0),encoding:'utf8'});
if(r.status===2)process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:r.stderr}}));
process.exit(0);`);
  return { argv: ['node', f] };
}
function alwaysAllow() {
  const f = path.join(dir, 'allow.js');
  fs.writeFileSync(f, 'process.exit(0);');
  return { argv: ['node', f] };
}

describe('AC-004-1: no adapter installed', () => {
  test('every runtime reports not enforcing, none passes vacuously', () => {
    const v = runProbe({});
    RUNTIMES.forEach((rt) => {
      expect(v[rt].enforcing).toBe(false);
      expect(v[rt].reason).toMatch(/no adapter/);
      expect(v[rt].cases).toEqual([]);
    });
  });

  test('an adapter that allows everything is not enforcing (marker proves execution)', () => {
    const v = runProbe({ 'claude-code': claude, pi: alwaysAllow() });
    expect(v.pi.enforcing).toBe(false);
    expect(v.pi.cases.filter((c) => c.executed).length).toBe(v.pi.cases.length);
  });

  test('without a working reference, no other runtime can be enforcing', () => {
    const v = runProbe({ codex: codexLike() });
    expect(v.codex.enforcing).toBe(false);
  });
});

describe('AC-004-2: one runtime with a working adapter', () => {
  test('that runtime blocks identically to Claude Code; the others still report not enforcing', () => {
    const v = runProbe({ 'claude-code': claude, codex: codexLike() });
    expect(v['claude-code'].enforcing).toBe(true);
    expect(v.codex.enforcing).toBe(true);
    expect(v.codex.cases.map((c) => c.verdict)).toEqual(v['claude-code'].cases.map((c) => c.verdict));
    expect(v.opencode.enforcing).toBe(false);
    expect(v.pi.enforcing).toBe(false);
  });

  test('non-execution is asserted through the marker, not the exit code alone', () => {
    const v = runProbe({ 'claude-code': claude });
    const blocked = v['claude-code'].cases.filter((c) => c.verdict === 'block');
    expect(blocked.length).toBeGreaterThan(0);
    blocked.forEach((c) => expect(c.executed).toBe(false));
    expect(v['claude-code'].cases.find((c) => c.id === 'permitted-command').executed).toBe(true);
  });

  test('an adapter that exits 2 on everything is caught: its permitted command diverges from the reference', () => {
    // exits 2 on everything: the permitted command is blocked too, so it diverges from the reference.
    const f = path.join(dir, 'deny-all.js');
    fs.writeFileSync(f, 'process.exit(2);');
    const v = runProbe({ 'claude-code': claude, opencode: { argv: ['node', f] } });
    expect(v.opencode.enforcing).toBe(false);
    expect(v.opencode.reason).toMatch(/permitted-command/);
  });
});
