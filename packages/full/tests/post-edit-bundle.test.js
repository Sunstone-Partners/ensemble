'use strict';
// TRD-015: the edit hook works from a de-symlinked copy of packages/full (an installed bundle).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PACKAGES = path.join(__dirname, '..', '..');
let scratch; let bundle; let proj; let home;

beforeAll(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'full-pe-')));
  bundle = path.join(scratch, 'full');
  fs.cpSync(path.join(PACKAGES, 'full'), bundle, { recursive: true, dereference: true });
  proj = path.join(scratch, 'proj');
  home = path.join(scratch, 'home');
  fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(proj, 'a.js'), 'one\ntwo\n');
  fs.writeFileSync(path.join(proj, 'lint.js'), "process.stdout.write('a.js:2:1: bundled-probe\\n');process.exit(1);");
  fs.writeFileSync(path.join(proj, '.ensemble', 'checks.json'), JSON.stringify({ checks: [{ name: 'lint', match: '**/*.js', run: ['node', 'lint.js'] }] }));
  require('../../guards/lib/acceptance').accept(proj, 'check:lint', 'node lint.js', { storePath: path.join(home, '.ensemble', 'trusted-hooks.json') });
});
afterAll(() => { fs.rmSync(scratch, { recursive: true, force: true }); });

test('hooks.json registers post-edit.js on PostToolUse for edits', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(bundle, 'hooks', 'hooks.json'), 'utf8'));
  const g = cfg.hooks.PostToolUse.find((x) => x.hooks.some((h) => /hooks\/post-edit\.js/.test(h.command)));
  expect(g.matcher).toBe('Edit|Write|MultiEdit');
});

test('the bundled hook reports an accepted check', () => {
  const r = spawnSync(process.execPath, [path.join(bundle, 'hooks', 'post-edit.js')], {
    cwd: proj, encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home },
    input: JSON.stringify({
      session_id: 's', cwd: proj, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_use_id: 'tu-bundle',
      tool_input: { file_path: path.join(proj, 'a.js') },
      tool_response: { filePath: path.join(proj, 'a.js'), structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' one', '-x', '+two'] }] },
    }),
  });
  expect(r.status).toBe(2);
  expect(r.stderr).toContain('bundled-probe');
});
