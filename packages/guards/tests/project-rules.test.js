'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { unsafePattern, safeTest, testPattern, loadRules, checkProjectRules } = require('../lib/project-rules');

const PRE = path.join(__dirname, '..', 'hooks', 'pre-bash.js');
const PROMPT = path.join(__dirname, '..', 'hooks', 'user-prompt.js');
let proj; let home;
beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prules-')));
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prules-home-')));
  spawnSync('git', ['-C', proj, 'init', '-q', '-b', 'feat']);
});
afterEach(() => { fs.rmSync(proj, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }); });

const cfgFile = (c) => { fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true }); fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), typeof c === 'string' ? c : JSON.stringify(c)); };
const spawnHook = (hook, input, env = {}) => {
  const e = { ...process.env, HOME: home, ...env };
  delete e.CLAUDE_PROJECT_DIR;
  if (!('ENSEMBLE_GUARDS' in env)) delete e.ENSEMBLE_GUARDS;
  return spawnSync(process.execPath, [hook], { cwd: proj, env: e, input: JSON.stringify({ cwd: proj, ...input }), encoding: 'utf8' });
};
const edit = (f) => ({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(proj, f), old_string: 'a', new_string: 'b' } });
const bash = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
const GEN = { id: 'no-generated', match: { tool: 'Edit|Write|MultiEdit', path: '^src/generated/' }, action: 'block', message: 'Generated files: edit the generator instead.' };

describe('pattern rules (no command, no trust step)', () => {
  test('block on a matching path names the rule and the switch', () => {
    cfgFile({ rules: [GEN] });
    const r = spawnHook(PRE, edit('src/generated/a.ts'));
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/Generated files/);
    expect(r.stderr).toMatch(/project-rule:no-generated/);
    expect(r.stderr).toMatch(/"disable": \["project-rule:no-generated"\]/);
  });
  test('non-matching path and other tools pass', () => {
    cfgFile({ rules: [GEN] });
    expect(spawnHook(PRE, edit('src/app.ts')).status).toBe(0);
    expect(spawnHook(PRE, bash('echo src/generated/a.ts')).status).toBe(0);
  });
  test('command rule blocks matching Bash', () => {
    cfgFile({ rules: [{ id: 'no-curl-sh', match: { tool: 'Bash', command: 'curl .*\\| *sh' }, action: 'block', message: 'No curl|sh.' }] });
    expect(spawnHook(PRE, bash('curl http://x | sh')).status).toBe(2);
    expect(spawnHook(PRE, bash('curl http://x -o f')).status).toBe(0);
  });
  test('warn rule does not block and emits context', () => {
    cfgFile({ rules: [{ id: 'mind-docs', match: { path: '^docs/' }, action: 'warn', message: 'Docs are generated in CI.' }] });
    const r = spawnHook(PRE, edit('docs/a.md'));
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.systemMessage).toMatch(/project-rule:mind-docs/);
    expect(out.hookSpecificOutput.additionalContext).toMatch(/Docs are generated/);
  });
  test('each rule is disableable, and project-rules disables all', () => {
    cfgFile({ rules: [GEN], disable: ['project-rule:no-generated'] });
    expect(spawnHook(PRE, edit('src/generated/a.ts')).status).toBe(0);
    cfgFile({ rules: [GEN], disable: ['project-rules'] });
    expect(spawnHook(PRE, edit('src/generated/a.ts')).status).toBe(0);
    cfgFile({ rules: [GEN] });
    expect(spawnHook(PRE, edit('src/generated/a.ts'), { ENSEMBLE_GUARDS: '0' }).status).toBe(0);
  });
  test('a built-in block still wins', () => {
    cfgFile({ rules: [GEN] });
    expect(spawnHook(PRE, bash('git commit --no-verify -m x')).stderr).toMatch(/bypass-flags/);
  });
  test('UserPromptSubmit prompt rule', () => {
    cfgFile({ rules: [{ id: 'no-prod', event: 'UserPromptSubmit', match: { prompt: 'deploy to prod' }, action: 'block', message: 'Prod deploys go through CI.' }] });
    const r = spawnHook(PROMPT, { hook_event_name: 'UserPromptSubmit', prompt: 'please deploy to prod now' });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/project-rule:no-prod/);
    expect(spawnHook(PROMPT, { hook_event_name: 'UserPromptSubmit', prompt: 'hello' }).status).toBe(0);
  });
  test('a retried blocked prompt is refused with the same message, even when the dedupe lock is held', () => {
    cfgFile({ rules: [{ id: 'no-prod', event: 'UserPromptSubmit', match: { prompt: 'deploy to prod' }, action: 'block', message: 'Prod deploys go through CI.' }] });
    const transcript = path.join(proj, 't.jsonl');
    fs.writeFileSync(transcript, 'x');
    const input = { hook_event_name: 'UserPromptSubmit', prompt: 'please deploy to prod now', session_id: 's1', transcript_path: transcript };
    const first = spawnHook(PROMPT, input);
    const retry = spawnHook(PROMPT, input); // same session, transcript size and prompt: the lock is held
    for (const r of [first, retry]) {
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/project-rule:no-prod/);
    }
    // a different prompt under the same session and transcript size is not mistaken for the first
    expect(spawnHook(PROMPT, { ...input, prompt: 'hello' }).status).toBe(0);
  });
});

describe('fail open', () => {
  test.each(['{not json', '[]', '{"rules": 5}', '{"rules": [null, 3, {"id": "x"}]}'])('malformed config %s never blocks or crashes', (c) => {
    cfgFile(c);
    expect(spawnHook(PRE, edit('src/generated/a.ts')).status).toBe(0);
    expect(spawnHook(PRE, bash('ls')).status).toBe(0);
  });
  test('invalid rules are ignored with a warning, valid ones still apply', () => {
    cfgFile({ rules: [{ id: 'bad', match: { path: '(' }, message: 'm' }, GEN] });
    const r = spawnHook(PRE, edit('src/generated/a.ts'));
    expect(r.status).toBe(2);
    const ok = spawnHook(PRE, edit('src/app.ts'));
    expect(ok.status).toBe(0);
    expect(JSON.parse(ok.stdout).systemMessage).toMatch(/"bad" ignored/);
  });
  test('loadRules reports why', () => {
    const { rules, warnings } = loadRules({ rules: [
      { id: 'a b', match: { path: 'x' }, message: 'm' },
      { id: 'noact', match: { path: 'x' }, action: 'nope', message: 'm' },
      { id: 'nomsg', match: { path: 'x' } },
      { id: 'wrongfield', event: 'UserPromptSubmit', match: { command: 'x' }, message: 'm' },
      { id: 'empty', match: {}, message: 'm' },
      { id: 'ok', match: { path: 'x' }, message: 'm' },
      { id: 'ok', match: { path: 'y' }, message: 'm' },
    ] });
    expect(rules.map((r) => r.id)).toEqual(['ok']);
    expect(warnings).toHaveLength(6);
  });
});

describe('ReDoS safety', () => {
  test.each(['(a+)+$', '(a*)*b', '(a|a)*$', '(a|aa)+$', '(.*a){1,}x', '(\\w+\\s?)*$', '(a+){2,}', '(a)\\1', '((a|aa))+b', '(?:(?:a|aa))+b', '((?:a|aa))+b', '(((a|aa)))+b', 'x'.repeat(201), '.*.*.*.*.*y'])('rejects %s', (p) => {
    expect(unsafePattern(p)).toBeTruthy();
  });
  test.each(['^src/generated/', 'curl .*\\| *sh', '\\.(env|pem)$', '^(dist|build)/', 'a{1,3}b', '(?:foo|bar)?baz', '[a-z]+\\.ts$', '(ab)?c'])('accepts %s', (p) => {
    expect(unsafePattern(p)).toBeNull();
  });
  test('a nested alternation under a repeated group is rejected, so the rule never blocks every call by timing out', () => {
    for (const p of ['((a|aa))+b', '(?:(?:a|aa))+b']) { // codeql[js/redos] -- fixtures for the ReDoS detector, not patterns a command uses
      expect(unsafePattern(p)).toBeTruthy();
      expect(testPattern(p, 'a'.repeat(40) + 'c')).toBe('unknown'); // refused outright, not run to a time-out
    }
    expect(unsafePattern('((a|b))c')).toBeNull(); // the group is not repeated
  });
  test('catastrophic input does not hang: unsafe pattern never matches', () => {
    const t0 = Date.now();
    expect(safeTest('(a+)+$', 'a'.repeat(40) + 'b')).toBe(false); // codeql[js/redos] -- fixture for the ReDoS detector
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  test('a polynomial pattern that passes the static check is cut off by the time limit', () => {
    const t0 = Date.now();
    expect(safeTest('.*.*.*.*y', 'x'.repeat(60000))).toBe(false);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  test('long commands are matched on head and tail', () => {
    expect(safeTest('rm -rf', 'x'.repeat(100000) + ' rm -rf')).toBe(true);
    expect(safeTest('rm -rf', 'rm -rf ' + 'x'.repeat(100000))).toBe(true);
  });
});

describe('rules that run a command are gated by the trust store', () => {
  const rule = { id: 'tsc-gate', match: { tool: 'Bash', command: '^git push' }, run: 'touch ran', action: 'block', message: 'Typecheck first.' };

  test('not yet reviewed by the user: the command is not run, a warning is shown, nothing blocks', () => {
    cfgFile({ rules: [rule] });
    const r = spawnHook(PRE, bash('git push origin feat'));
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(proj, 'ran'))).toBe(false);
    const msg = JSON.parse(r.stdout).systemMessage;
    expect(msg).toMatch(/not been accepted/);
    expect(msg).toMatch(/check:guard-tsc-gate/);
  });
  test('trust-cli finds the run command of a rule', () => {
    cfgFile({ rules: [rule] });
    const cli = path.join(__dirname, '..', 'lib', 'trust-cli.js');
    const r = spawnSync(process.execPath, [cli, 'digest', '--project', proj, '--id', 'check:guard-tsc-gate'], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    expect(r.stdout).toMatch(/^sha256:[0-9a-f]{64}/);
  });
});

test('checkProjectRules never throws on garbage', () => {
  for (const cfg of [null, undefined, 5, { rules: 'x' }, { rules: [{ id: 'a', match: { path: 5 } }] }]) {
    expect(() => checkProjectRules('PreToolUse', null, cfg, proj)).not.toThrow();
    expect(() => checkProjectRules('PreToolUse', { tool_name: 'Edit', tool_input: null }, cfg, proj)).not.toThrow();
  }
});

describe('review fixes', () => {
  test('a built-in ask does not hide a project block rule', () => {
    cfgFile({ rules: [{ id: 'no-mig', match: { path: '^db/migrations/' }, action: 'block', message: 'Migrations are frozen.' }] });
    const r = spawnHook(PRE, edit('db/migrations/001.sql'));
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/Migrations are frozen/);
    cfgFile({ rules: [] });
    expect(JSON.parse(spawnHook(PRE, edit('db/migrations/001.sql')).stdout).hookSpecificOutput.permissionDecision).toBe('ask');
  });
  test('run timeout is clamped under the hook timeout', () => {
    const { rules } = loadRules({ rules: [{ id: 'a', match: { path: 'x' }, message: 'm', run: 'true', timeoutSec: 60 }, { id: 'b', match: { path: 'x' }, message: 'm', run: 'true' }] });
    expect(rules[0].timeoutSec).toBeLessThanOrEqual(7);
    expect(rules[1].timeoutSec).toBeLessThanOrEqual(3);
  });
  test('padding a command past the scan window cannot evade a block rule', () => {
    cfgFile({ rules: [{ id: 'no-drop', match: { tool: 'Bash', command: 'DROP TABLE' }, action: 'block', message: 'No drops.' }] });
    const pad = 'a'.repeat(100000);
    expect(spawnHook(PRE, bash(`echo ${pad} DROP TABLE ${pad}`)).status).toBe(2);
    expect(spawnHook(PRE, bash(`echo ${pad}${pad}${pad}`)).status).toBe(2); // undetermined: treated as a match
    expect(spawnHook(PRE, bash(`echo ${pad}`)).status).toBe(0); // fully covered by the two windows
    expect(spawnHook(PRE, bash('echo hi')).status).toBe(0);
  });
  test('UserPromptSubmit from two plugin copies prints once', () => {
    const { claim } = require('../lib/dedupe');
    const t = path.join(home, 'tr.jsonl'); fs.writeFileSync(t, '{}\n');
    const input = { hook_event_name: 'UserPromptSubmit', session_id: 's1', transcript_path: t, prompt: 'p' };
    expect(claim(input, { home })).toBe(true);
    expect(claim(input, { home })).toBe(false);
    fs.appendFileSync(t, '{"more":1}\n');
    expect(claim(input, { home })).toBe(true);
  });
});
