'use strict';
// A rule with a `run` command fires only when the (mocked) acceptance check says it is accepted.
// The acceptance module is stubbed: nothing here touches any real trust store.
jest.mock('../lib/acceptance', () => ({ isAccepted: jest.fn() }));
const fs = require('fs');
const os = require('os');
const path = require('path');
const acceptance = require('../lib/acceptance');
const { checkProjectRules } = require('../lib/project-rules');

let proj;
beforeEach(() => { proj = fs.mkdtempSync(path.join(os.tmpdir(), 'prules-run-')); acceptance.isAccepted.mockReset(); });
afterEach(() => { fs.rmSync(proj, { recursive: true, force: true }); });

const cfg = (run) => ({ rules: [{ id: 'gate', match: { tool: 'Bash', command: '^git push' }, run, action: 'block', message: 'Gate failed.' }] });
const input = { tool_name: 'Bash', cwd: proj, tool_input: { command: 'git push' } };

test('unaccepted: command is not run and nothing blocks', () => {
  acceptance.isAccepted.mockReturnValue(false);
  const r = checkProjectRules('PreToolUse', input, cfg('touch ran'), proj);
  expect(r.block).toBeNull();
  expect(fs.existsSync(path.join(proj, 'ran'))).toBe(false);
  expect(r.warnings.join('\n')).toMatch(/not been accepted/);
});

test('accepted: a failing command blocks, a passing one does not', () => {
  acceptance.isAccepted.mockReturnValue(true);
  expect(checkProjectRules('PreToolUse', input, cfg('exit 1'), proj).block.rule).toBe('project-rule:gate');
  expect(checkProjectRules('PreToolUse', input, cfg('exit 0'), proj).block).toBeNull();
});

test('acceptance is asked with the rule id and the exact command text', () => {
  acceptance.isAccepted.mockReturnValue(true);
  checkProjectRules('PreToolUse', input, cfg('exit 0'), proj);
  expect(acceptance.isAccepted).toHaveBeenCalledWith(proj, 'check:guard-gate', 'exit 0');
});
