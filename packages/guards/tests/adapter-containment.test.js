'use strict';
// TRD-007 (REQ-006, AC-006-1..3): with a crashing guard injected behind the Claude Code hook and the Codex
// hook target, no exception escapes; an ordinary command is allowed, a `git push` command is blocked.
// (OpenCode: packages/opencode/tests/bridge-containment.test.js; Pi: packages/pi-extension/tests/guard-tool-call.test.ts.)
const path = require('path');
const { spawnSync } = require('child_process');

const PRELOAD = path.join(__dirname, 'helpers', 'crash-guard-preload.js');
const PRE_BASH = path.resolve(__dirname, '../hooks/pre-bash.js');
const CODEX = path.resolve(__dirname, '../../codex/bin/ensemble-codex-guard.js');
const repo = path.resolve(__dirname, '../../..');

function run(script, command) {
  const event = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: repo });
  const env = { ...process.env };
  delete env.ENSEMBLE_GUARDS;
  return spawnSync(process.execPath, ['-r', PRELOAD, script], { input: event, encoding: 'utf8', env });
}

describe('crashing guard behind the Claude Code adapter', () => {
  test('ordinary command: allowed (exit 0), no uncaught exception', () => {
    const r = run(PRE_BASH, 'ls -la');
    expect(r.status).toBe(0);
    expect(r.stderr).not.toMatch(/injected guard crash|at .*\.js:\d+/);
  });
  test('git push: blocked (exit 2, fail closed)', () => {
    const r = run(PRE_BASH, 'git push origin main');
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/fail closed/);
  });
});

describe('crashing guard behind the Codex adapter', () => {
  test('ordinary command: allowed (exit 0, no deny output)', () => {
    const r = run(CODEX, 'ls -la');
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });
  test('git push: deny JSON on stdout, exit 0', () => {
    const r = run(CODEX, 'git push origin main');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(r.stdout).toMatch(/fail closed/);
  });
});
