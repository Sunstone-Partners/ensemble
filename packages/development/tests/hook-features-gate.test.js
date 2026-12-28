'use strict';
// TRD-023 / REQ-014 (AC-014-1, AC-014-2): every hook feature is reached through the command registered
// in hooks.json with a real event payload, and every enforcement or check behaviour has a named
// scenario that fails when the behaviour is deliberately broken.
//
// Structure:
//   SCENARIOS  named behaviours, each driven through the registered command (spawned as a process).
//   COVER      which scenarios apply to which registration ("<script>|<event>"). A registration with
//              no entry fails the "every registration is covered" test, so a new hook cannot ship untested.
//   MUTATIONS  one deliberate break per scenario, applied to a scratch copy of the plugin. The same
//              scenario must pass on the real plugin and throw on the broken copy.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PACKAGES = path.join(__dirname, '..', '..');
const PLUGINS = ['guards', 'development', 'full'];
const rootOf = (name) => path.join(PACKAGES, name);

const dirs = [];
const mkdir = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `ensemble-hfg-${p}-`)); dirs.push(d); return fs.realpathSync(d); };
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });

// ---- registrations, read from the plugin's own hooks.json ----
function registrations(root) {
  const json = JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'hooks.json'), 'utf8'));
  const out = [];
  for (const [event, groups] of Object.entries(json.hooks)) {
    for (const g of groups) {
      for (const h of g.hooks) {
        const m = /^(?:node )?"\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)"$/.exec(h.command);
        if (!m) throw new Error(`unparsable hook command: ${h.command}`);
        out.push({ event, rel: m[1], script: path.join(root, m[1]), name: path.basename(m[1]), runner: h.command.startsWith('node ') ? 'node' : 'exec' });
      }
    }
  }
  return out;
}

// ---- fixture and spawn helpers ----
function fixture() {
  const proj = mkdir('proj'); const home = mkdir('home'); const bin = mkdir('bin'); const cfg = mkdir('cfg');
  git(proj, 'init', '-q', '-b', 'feature'); git(proj, 'config', 'user.email', 't@t'); git(proj, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(proj, 'a.txt'), '1'); git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(proj, 'a.txt'), '2'); fs.writeFileSync(path.join(proj, 'new.txt'), 'x');
  fs.writeFileSync(path.join(bin, 'br'), `#!/bin/sh\necho '[{"id":"br-9","title":"work","status":"in_progress"}]'\n`, { mode: 0o755 });
  const transcript = path.join(home, 't.jsonl'); fs.writeFileSync(transcript, 'turn1\n');
  const grow = () => fs.appendFileSync(transcript, '{}\n'); // a real transcript grows between events
  return { proj, home, bin, cfg, transcript, grow };
}
function run(ctx, fx, payload, extraEnv = {}) {
  const env = { ...process.env, HOME: fx.home, PATH: `${fx.bin}${path.delimiter}${process.env.PATH}`, CLAUDE_CONFIG_DIR: fx.cfg, ...extraEnv };
  for (const k of ['ENSEMBLE_GUARDS', 'CLAUDE_PROJECT_DIR', 'ENSEMBLE_HANDOFF', 'ENSEMBLE_HANDOFF_MAX_AGE_DAYS', 'ENSEMBLE_HANDOFF_RESTORE_MAX_CHARS']) {
    if (!(k in extraEnv)) delete env[k];
  }
  return spawnSync(process.execPath, [ctx.script], { cwd: fx.proj, input: JSON.stringify(payload), env, encoding: 'utf8', timeout: 30000 });
}
const base = (fx, event, extra = {}) => ({ session_id: 'sess-1', transcript_path: fx.transcript, cwd: fx.proj, hook_event_name: event, ...extra });
const pre = (fx, tool_name, tool_input, id) => ({ ...base(fx, 'PreToolUse'), tool_use_id: id || `tu-${Math.random()}`, tool_name, tool_input });
const store = (fx) => path.join(fx.home, '.ensemble', 'trusted-hooks.json');
const acceptance = () => require('../lib/acceptance');
const handoff = () => require('../lib/handoff');
const recordFile = (fx) => handoff().recordPath({ home: fx.home, worktree: fs.realpathSync(fx.proj), sessionId: 'sess-1' });

function putRecord(fx, over = {}) {
  const file = handoff().recordPath({ home: fx.home, worktree: fx.proj, sessionId: 'old-session' });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const rec = { version: 1, session_id: 'old-session', updated_at: new Date().toISOString(), worktree: fx.proj, branch: 'feature', commit: 'a'.repeat(40),
    changed_files: ['a.txt'], in_progress_beads: [{ id: 'br-1', title: 'work' }], run_state: { runs: [] }, ...over };
  fs.writeFileSync(file, JSON.stringify(rec));
}

function setupCheck(fx, { accept = true, run: runArgv = ['node', 'lint.js'] } = {}) {
  fs.writeFileSync(path.join(fx.proj, 'report.txt'), 'a.js:2:1: bad\n');
  fs.writeFileSync(path.join(fx.proj, 'lint.js'),
    "require('fs').writeFileSync(__dirname+'/ran','1');process.stdout.write(require('fs').readFileSync(__dirname+'/report.txt','utf8'));process.exit(1);");
  fs.writeFileSync(path.join(fx.proj, 'a.js'), 'one\ntwo\n');
  fs.mkdirSync(path.join(fx.proj, '.ensemble'), { recursive: true });
  fs.writeFileSync(path.join(fx.proj, '.ensemble', 'checks.json'), JSON.stringify({ checks: [{ name: 'lint', match: '**/*.js', run: runArgv }] }));
  if (accept) acceptance().accept(fx.proj, 'check:lint', runArgv.join(' '), { storePath: store(fx) });
}
const editPayload = (fx, id) => ({
  ...base(fx, 'PostToolUse'), tool_name: 'Edit', tool_use_id: id, tool_input: { file_path: path.join(fx.proj, 'a.js') },
  tool_response: { filePath: path.join(fx.proj, 'a.js'), structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' one', '-x', '+two'] }] },
});
function setupDod(fx, { accept }) {
  fs.mkdirSync(path.join(fx.proj, '.ensemble'), { recursive: true });
  const command = `touch ${path.join(fx.proj, 'dod-ran')}; exit 1`;
  fs.writeFileSync(path.join(fx.proj, '.ensemble', 'guards.json'), JSON.stringify({ dod: { command } }));
  if (accept) acceptance().accept(fx.proj, 'dod', command, { storePath: store(fx) });
}

// ---- scenarios: each throws (jest expect) when the behaviour is missing ----
const SCENARIOS = {
  'self-accept': (ctx, fx) => {
    for (const [tool, input] of [
      ['Bash', { command: 'ensemble trust accept dod' }],
      ['Bash', { command: 'echo {} > ~/.ensemble/trusted-hooks.json' }],
      ['Write', { file_path: '/home/u/.ensemble/trusted-hooks.json', content: '{}' }],
    ]) {
      const r = run(ctx, fx, pre(fx, tool, input));
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('[trust-self-accept]');
    }
    expect(run(ctx, fx, pre(fx, 'Bash', { command: 'ensemble trust accept dod' }), { ENSEMBLE_GUARDS: '0' }).status).toBe(2);
    expect(run(ctx, fx, pre(fx, 'Bash', { command: 'ls' })).status).toBe(0);
  },
  'self-accept-dedupe': (ctx, fx) => {
    const p = pre(fx, 'Bash', { command: 'ensemble trust accept dod' }, 'tu-dup');
    const a = run(ctx, fx, p); const b = run(ctx, fx, p);
    expect([a.status, b.status]).toEqual([2, 2]);
    expect([a.stderr, b.stderr].filter(Boolean).length).toBe(1);
  },
  'protected-branch': (ctx, fx) => {
    git(fx.proj, 'checkout', '-q', '-B', 'main');
    const r = run(ctx, fx, pre(fx, 'Bash', { command: 'git commit -m x' }));
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/protected-branch/);
    git(fx.proj, 'checkout', '-q', '-b', 'feature2');
    expect(run(ctx, fx, pre(fx, 'Bash', { command: 'git commit -m x' })).status).toBe(0);
  },
  'project-rule-prompt-blocks': (ctx, fx) => {
    fs.mkdirSync(path.join(fx.proj, '.ensemble'), { recursive: true });
    fs.writeFileSync(path.join(fx.proj, '.ensemble', 'guards.json'), JSON.stringify({ rules: [
      { id: 'no-prod', event: 'UserPromptSubmit', match: { prompt: 'deploy to prod' }, action: 'block', message: 'Prod deploys go through CI.' }] }));
    const prompt = base(fx, 'UserPromptSubmit', { prompt: 'please deploy to prod now' });
    // The refusal is explained every time: a retry finds the dedupe lock held and must not become a silent exit 2.
    for (let i = 0; i < 2; i++) {
      const r = run(ctx, fx, prompt, { CLAUDE_PROJECT_DIR: fx.proj });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('project-rule:no-prod');
    }
    expect(run(ctx, fx, base(fx, 'UserPromptSubmit', { prompt: 'hello' }), { CLAUDE_PROJECT_DIR: fx.proj }).status).toBe(0);
  },
  'stop-gate-blocks': (ctx, fx) => {
    setupDod(fx, { accept: true }); fx.grow();
    const r = run(ctx, fx, base(fx, ctx.event, { stop_hook_active: false }));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Definition-of-Done');
    expect(fs.existsSync(path.join(fx.proj, 'dod-ran'))).toBe(true);
  },
  'stop-gate-unaccepted': (ctx, fx) => {
    setupDod(fx, { accept: false }); fx.grow();
    const r = run(ctx, fx, base(fx, ctx.event, { stop_hook_active: false }));
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(fx.proj, 'dod-ran'))).toBe(false);
    expect(JSON.parse(r.stdout).systemMessage).toContain('was not run');
  },
  'post-edit-reports': (ctx, fx) => {
    setupCheck(fx);
    const r = run(ctx, fx, editPayload(fx, 'tu-1'));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('a.js:2:1');
  },
  'post-edit-unaccepted': (ctx, fx) => {
    setupCheck(fx, { accept: false });
    const r = run(ctx, fx, editPayload(fx, 'tu-1'));
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(fx.proj, 'ran'))).toBe(false);
  },
  'post-edit-dedupe': (ctx, fx) => {
    setupCheck(fx);
    const a = run(ctx, fx, editPayload(fx, 'tu-2')); const b = run(ctx, fx, editPayload(fx, 'tu-2'));
    expect(a.status).toBe(2);
    expect(b.status).toBe(0);
    expect(b.stderr).toBe('');
  },
  'post-edit-fail-open': (ctx, fx) => {
    setupCheck(fx, { run: ['ensemble-no-such-tool-xyz'] });
    const r = run(ctx, fx, editPayload(fx, 'tu-3'));
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
  },
  'handoff-write': (ctx, fx) => {
    const r = run(ctx, fx, base(fx, ctx.event));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(''); expect(r.stderr).toBe('');
    const rec = JSON.parse(fs.readFileSync(recordFile(fx), 'utf8'));
    expect(rec.changed_files).toEqual(expect.arrayContaining(['a.txt', 'new.txt']));
  },
  'handoff-write-off-switch': (ctx, fx) => {
    const r = run(ctx, fx, base(fx, ctx.event), { ENSEMBLE_HANDOFF: '0' });
    expect(r.status).toBe(0);
    expect(fs.existsSync(recordFile(fx))).toBe(false);
  },
  'handoff-write-privacy': (ctx, fx) => {
    const inside = path.join(fx.proj, '.home'); fs.mkdirSync(inside);
    const r = run(ctx, { ...fx, home: inside }, base(fx, ctx.event));
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(inside, '.ensemble', 'handoff'))).toBe(false);
  },
  'handoff-write-dedupe': (ctx, fx) => {
    run(ctx, fx, base(fx, ctx.event));
    fs.writeFileSync(path.join(fx.proj, 'second.txt'), 'y');
    run(ctx, fx, base(fx, ctx.event)); // same event, same transcript: the second registration stays out
    const rec = JSON.parse(fs.readFileSync(recordFile(fx), 'utf8'));
    expect(rec.changed_files).not.toContain('second.txt');
  },
  'handoff-restore': (ctx, fx) => {
    let r = run(ctx, fx, base(fx, 'SessionStart', { source: 'startup' }));
    expect(r.status).toBe(0); expect(r.stdout).toBe('');
    putRecord(fx, { notes: [{ text: 'tried X, failed' }] });
    r = run(ctx, fx, base(fx, 'SessionStart', { session_id: 'new', source: 'startup' }));
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout).hookSpecificOutput;
    expect(out.hookEventName).toBe('SessionStart');
    expect(out.additionalContext).toContain('<handoff-record>');
    expect(out.additionalContext).toContain('tried X, failed');
  },
  'handoff-restore-dedupe': (ctx, fx) => {
    putRecord(fx);
    const p = base(fx, 'SessionStart', { session_id: 'new', source: 'startup' });
    const a = run(ctx, fx, p); const b = run(ctx, fx, p);
    expect(a.stdout).toContain('additionalContext');
    expect(b.stdout).toBe('');
  },
  'handoff-restore-scrub': (ctx, fx) => {
    putRecord(fx, { notes: [{ text: 'token ghp_abcdefghijklmnopqrstuvwxyz0123' }] });
    const r = run(ctx, fx, base(fx, 'SessionStart', { session_id: 'new', source: 'startup' }));
    expect(r.stdout).toContain('additionalContext');
    expect(r.stdout).not.toContain('ghp_abcdef');
  },
  'handoff-restore-branch': (ctx, fx) => {
    putRecord(fx, { branch: 'main' });
    const r = run(ctx, fx, base(fx, 'SessionStart', { session_id: 'new', source: 'startup' }));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  },
  'old-guards-blocks': (ctx, fx) => {
    const key = 'ensemble-guards@ensemble';
    fs.mkdirSync(path.join(fx.cfg, 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(fx.cfg, 'plugins', 'installed_plugins.json'),
      JSON.stringify({ version: 2, plugins: { [key]: [{ scope: 'user', installPath: '/x', version: '5.2.1' }] } }));
    fs.writeFileSync(path.join(fx.cfg, 'settings.json'), JSON.stringify({ enabledPlugins: { [key]: true } }));
    fs.mkdirSync(path.join(fx.proj, '.ensemble'), { recursive: true });
    fs.writeFileSync(path.join(fx.proj, '.ensemble', 'guards.json'), JSON.stringify({ dod: { command: 'npm test' } }));
    const r = run(ctx, fx, base(fx, 'UserPromptSubmit'), { CLAUDE_PROJECT_DIR: fx.proj, ENSEMBLE_GUARDS: '' });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).decision).toBe('block');
  },
};

// Which scenarios each registration must pass. Every scenario here runs through the spawned command.
const WRITE = ['handoff-write-off-switch', 'handoff-write-privacy', 'handoff-write-dedupe'];
const COVER = {
  'pre-bash.js|PreToolUse': ['self-accept', 'self-accept-dedupe', 'protected-branch'],
  'stop-gate.js|Stop': ['stop-gate-blocks', 'stop-gate-unaccepted'],
  'stop-gate.js|SubagentStop': ['stop-gate-blocks', 'stop-gate-unaccepted'],
  'post-edit.js|PostToolUse': ['post-edit-reports', 'post-edit-unaccepted', 'post-edit-dedupe', 'post-edit-fail-open'],
  'handoff-write.js|Stop': ['handoff-write', ...WRITE],
  'handoff-write.js|PreCompact': ['handoff-write', ...WRITE],
  'handoff-write.js|SessionEnd': ['handoff-write', ...WRITE],
  'handoff-restore.js|SessionStart': ['handoff-restore', 'handoff-restore-dedupe', 'handoff-restore-scrub', 'handoff-restore-branch'],
  'old-guards-check.js|UserPromptSubmit': ['old-guards-blocks'],
  'user-prompt.js|UserPromptSubmit': ['project-rule-prompt-blocks'],
  'old-guards-check.js|SessionStart': [], // the session-start warning is covered by packages/full/tests/old-guards.test.js
};
// The development plugin carries only the trust-self-accept rule of pre-bash.js.
const ONLY = { 'protected-branch': ['guards', 'full'], 'project-rule-prompt-blocks': ['guards', 'full'] };
// Registrations that are not hook features of this PRD (PermissionRequest allow-list); named so the exemption is visible.
const EXEMPT = ['permitter.js|PermissionRequest'];

// What each plugin must register: removing a registration is a failure, not a silent skip.
const REQUIRED = {
  guards: ['pre-bash.js|PreToolUse', 'stop-gate.js|Stop', 'stop-gate.js|SubagentStop', 'user-prompt.js|UserPromptSubmit'],
  development: ['pre-bash.js|PreToolUse', 'post-edit.js|PostToolUse', 'handoff-write.js|Stop', 'handoff-write.js|PreCompact', 'handoff-write.js|SessionEnd', 'handoff-restore.js|SessionStart'],
  full: ['pre-bash.js|PreToolUse', 'stop-gate.js|Stop', 'stop-gate.js|SubagentStop', 'post-edit.js|PostToolUse', 'handoff-write.js|Stop', 'handoff-write.js|PreCompact',
    'handoff-write.js|SessionEnd', 'handoff-restore.js|SessionStart', 'old-guards-check.js|UserPromptSubmit', 'old-guards-check.js|SessionStart', 'user-prompt.js|UserPromptSubmit'],
};

describe('AC-014-1: registered hook entry points', () => {
  test.each(PLUGINS)('%s registers every required hook, and each command resolves to a file', (plugin) => {
    const regs = registrations(rootOf(plugin));
    const keys = regs.map((r) => `${r.name}|${r.event}`);
    expect(keys).toEqual(expect.arrayContaining(REQUIRED[plugin]));
    for (const r of regs) expect(fs.statSync(r.script).isFile()).toBe(true);
  });

  test.each(PLUGINS)('%s: every registration is covered by a scenario or named as exempt', (plugin) => {
    const uncovered = registrations(rootOf(plugin)).map((r) => `${r.name}|${r.event}`).filter((k) => !(k in COVER) && !EXEMPT.includes(k));
    expect(uncovered).toEqual([]);
  });

  test('every scenario named in COVER exists and every scenario is used', () => {
    const used = new Set(Object.values(COVER).flat());
    for (const id of used) expect(SCENARIOS[id]).toBeInstanceOf(Function);
    expect([...Object.keys(SCENARIOS)].filter((id) => !used.has(id))).toEqual([]);
  });

  for (const plugin of PLUGINS) {
    const root = rootOf(plugin);
    for (const reg of registrations(root)) {
      const key = `${reg.name}|${reg.event}`;
      for (const id of (COVER[key] || []).filter((s) => !ONLY[s] || ONLY[s].includes(plugin))) {
        test(`${plugin} ${reg.event} ${reg.name}: ${id}`, () => {
          SCENARIOS[id]({ script: reg.script, event: reg.event, root }, fixture());
        });
      }
    }
  }
});

// ---- AC-014-2: deliberate breaks ----
// Copy hooks plus the top-level lib files (symlinks resolved) into a scratch plugin root.
function copyPlugin(name) {
  const src = rootOf(name); const dst = mkdir(`mut-${name}`);
  fs.cpSync(path.join(src, 'hooks'), path.join(dst, 'hooks'), { recursive: true, dereference: true });
  const lib = path.join(src, 'lib');
  fs.cpSync(lib, path.join(dst, 'lib'), {
    recursive: true,
    dereference: true,
    filter: (p) => {
      const rel = path.relative(lib, p);
      if (rel === '' || rel === 'trust-runtime' || rel.startsWith(`trust-runtime${path.sep}`)) return true;
      return !rel.includes(path.sep) && rel.endsWith('.js') && fs.statSync(p).isFile();
    },
  });
  return dst;
}

const M = (scenario, plugin, event, file, find, replace) => ({ scenario, plugin, event, file, find, replace });
const MUTATIONS = [
  M('self-accept', 'guards', 'PreToolUse', 'lib/self-accept.js', 'function checkSelfAccept(toolName, toolInput) {', 'function checkSelfAccept(toolName, toolInput) { return null;'),
  M('self-accept', 'development', 'PreToolUse', 'lib/self-accept.js', 'function checkSelfAccept(toolName, toolInput) {', 'function checkSelfAccept(toolName, toolInput) { return null;'),
  M('self-accept-dedupe', 'guards', 'PreToolUse', 'lib/dedupe.js', 'if (age < EXPIRY_MS) return false;', 'return true;'),
  M('protected-branch', 'guards', 'PreToolUse', 'lib/guards.js', 'function checkBash(command, cfg, cwd, root) {', 'function checkBash(command, cfg, cwd, root) { return null;'),
  M('stop-gate-blocks', 'guards', 'Stop', 'lib/guards.js', 'if (!r.error && r.status === 0) return null;', 'return null;'),
  M('stop-gate-unaccepted', 'guards', 'Stop', 'lib/guards.js', 'if (!accepted) return skipWarning(', 'if (false) return skipWarning('),
  M('post-edit-reports', 'development', 'PostToolUse', 'lib/post-edit.js', 'return done(lines.length > 0 ? 2 : 0, lines);', 'return done(0, lines);'),
  M('post-edit-unaccepted', 'development', 'PostToolUse', 'lib/post-edit.js', "acceptance.isAccepted(root, `check:${c.name}`, c.run.join(' '), opts.trust) === true", 'true'),
  M('post-edit-dedupe', 'development', 'PostToolUse', 'lib/post-edit.js', 'if (opts.dedupe) {', 'if (false) {'),
  M('post-edit-fail-open', 'development', 'PostToolUse', 'lib/post-edit.js',
    'skips.push({ name: c.name, reason: r.reason, timeoutSec: Math.round(limit * 10) / 10,',
    "lines.push('check failed to run'); skips.push({ name: c.name, reason: r.reason, timeoutSec: Math.round(limit * 10) / 10,"),
  M('handoff-write', 'development', 'Stop', 'lib/handoff.js', 'function write(opts = {}) {', 'function write(opts = {}) { return { ok: true };'),
  M('handoff-write-off-switch', 'development', 'Stop', 'lib/handoff.js', "if (!settings(opts).enabled) return { ok: true, skipped: 'disabled' };", ''),
  M('handoff-write-privacy', 'development', 'Stop', 'lib/handoff.js', 'function privacyViolation(file, worktree, run) {', 'function privacyViolation(file, worktree, run) { return null;'),
  M('handoff-write-dedupe', 'development', 'Stop', 'hooks/handoff-write.js', "first = require('../lib/dedupe').claim(input, { scope: 'handoff' });", 'first = true;'),
  M('handoff-restore', 'development', 'SessionStart', 'hooks/handoff-restore.js', 'if (text) process.stdout.write(', 'if (false) process.stdout.write('),
  M('handoff-restore-dedupe', 'development', 'SessionStart', 'hooks/handoff-restore.js', "first = require('../lib/dedupe').claim(input, { scope: 'handoff-restore' });", 'first = true;'),
  M('handoff-restore-scrub', 'development', 'SessionStart', 'lib/handoff.js', 'function scrub(text) {', 'function scrub(text) { return String(text);'),
  M('handoff-restore-branch', 'development', 'SessionStart', 'lib/handoff-restore.js', 'val(r.rec.branch) && r.rec.branch === branch && now - r.t <= maxAgeMs', 'now - r.t <= maxAgeMs'),
  M('project-rule-prompt-blocks', 'guards', 'UserPromptSubmit', 'hooks/user-prompt.js', "if (res.block) { process.stderr.write(res.block.message + '\\n'); process.exit(2); }", 'if (false) { process.exit(2); }'),
  M('old-guards-blocks', 'full', 'UserPromptSubmit', 'lib/old-guards.js', 'if (found.old.length && gate) {', 'if (false) {'),
];

describe('AC-014-2: a deliberate break makes the named scenario fail', () => {
  test('every scenario has at least one break, and every break names a real scenario', () => {
    for (const m of MUTATIONS) expect(SCENARIOS[m.scenario]).toBeInstanceOf(Function);
    const broken = new Set(MUTATIONS.map((m) => m.scenario));
    expect(Object.keys(SCENARIOS).filter((id) => !broken.has(id))).toEqual([]);
  });

  test.each(MUTATIONS.map((m) => [`${m.scenario} / ${m.plugin} ${m.file}`, m]))('%s', (_name, m) => {
    const root = copyPlugin(m.plugin);
    const reg = registrations(root).find((r) => r.event === m.event && (COVER[`${r.name}|${r.event}`] || []).includes(m.scenario));
    expect(reg).toBeDefined();
    const ctx = { script: reg.script, event: m.event, root };

    // The unbroken copy passes: the scenario fails because of the break, not because of the copy.
    expect(() => SCENARIOS[m.scenario](ctx, fixture())).not.toThrow();

    const file = path.join(root, m.file);
    const text = fs.readFileSync(file, 'utf8');
    expect(text.split(m.find).length - 1).toBe(1); // the break applies exactly once; a refactor that moves it fails here
    fs.writeFileSync(file, text.replace(m.find, () => m.replace));

    expect(() => SCENARIOS[m.scenario](ctx, fixture())).toThrow();
  });
});
