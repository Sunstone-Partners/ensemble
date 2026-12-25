'use strict';
// TRD-003-TEST: accept flow through the real entry points (stop hook -> printed accept command -> trust-cli.js).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const acc = require('../lib/acceptance');
const cli = require('../lib/trust-cli');

const STOP = path.join(__dirname, '..', 'hooks', 'stop-gate.js');
const CLI = path.join(__dirname, '..', 'lib', 'trust-cli.js');
let proj;
let home;
const store = () => path.join(home, '.ensemble', 'trusted-hooks.json');
const marker = () => path.join(proj, 'ran-marker');

function env() {
  const e = { ...process.env, HOME: home, USERPROFILE: home };
  delete e.ENSEMBLE_GUARDS;
  delete e.CLAUDE_PROJECT_DIR;
  return e;
}
function stopHook() {
  const f = path.join(home, 'stdin.json');
  fs.writeFileSync(f, JSON.stringify({ hook_event_name: 'Stop', cwd: proj, stop_hook_active: false }));
  const fd = fs.openSync(f, 'r');
  try { return spawnSync('node', [STOP], { cwd: proj, env: env(), encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'], timeout: 30000 }); }
  finally { fs.closeSync(fd); }
}
function nodeCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: proj, env: env(), encoding: 'utf8', input: '' });
}
function configure(command) {
  fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify({ dod: { command } }));
}

beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tae-proj-')));
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tae-home-')));
  spawnSync('git', ['-C', proj, 'init', '-q', '-b', 'main']);
});
afterEach(() => {
  fs.rmSync(proj, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

describe('AC-008-3: folder already trusted by the runtime, no Ensemble acceptance', () => {
  test('the command does not run and the user is told the exact command to accept it', () => {
    configure(`touch ${marker()}; exit 1`);
    // the runtime trusting the folder is not an Ensemble acceptance
    fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ hasTrustDialogAccepted: true }));
    const r = stopHook();
    expect(r.status).toBe(0);
    expect(fs.existsSync(marker())).toBe(false);
    const msg = JSON.parse(r.stdout).systemMessage;
    expect(msg).toMatch(/not run/i);
    expect(msg).toContain(`node "${path.dirname(__dirname)}/lib/trust-cli.js" accept`);
    expect(msg).toContain('--id dod');
  });

  test('following the printed command with the printed digest makes the command run', () => {
    configure(`touch ${marker()}; exit 1`);
    expect(stopHook().status).toBe(0);
    const command = `touch ${marker()}; exit 1`;
    const digest = nodeCli(['digest', '--project', proj, '--id', 'dod']).stdout.trim();
    expect(digest).toBe(acc.computeDigest(command, proj));
    const accepted = nodeCli(['accept', '--project', proj, '--id', 'dod', '--digest', digest]);
    expect(accepted.status).toBe(0);
    const r = stopHook();
    expect(fs.existsSync(marker())).toBe(true);
    expect(r.status).toBe(2);
  });
});

describe('AC-008-7: accepting states what is not covered', () => {
  test('the prompt says files the command calls or reads are not covered', () => {
    configure('npm test');
    let out = '';
    const code = cli.main(['accept', '--project', proj, '--store', store(), '--id', 'dod'], {
      stdin: { isTTY: true }, stdout: { write: s => { out += s; return true; } }, stderr: { write() { return true; } },
      stdoutIsTTY: true, readAnswer: () => 'no', cwd: proj,
    });
    expect(code).not.toBe(0);
    expect(out).toMatch(/not covered/i);
    expect(out).toMatch(/call or read/i);
  });
});

describe('AC-008-8: non-interactive accept, recorded outside the repository only', () => {
  test('an exact digest without a terminal records in the home store, not the repository', () => {
    configure('npm test');
    const d = acc.computeDigest('npm test', proj);
    const r = nodeCli(['accept', '--project', proj, '--id', 'dod', '--digest', d]);
    expect(r.status).toBe(0);
    expect(fs.existsSync(store())).toBe(true);
    expect(acc.isAccepted(proj, 'dod', 'npm test', { storePath: store() })).toBe(true);
    expect(fs.existsSync(path.join(proj, '.ensemble', 'trusted-hooks.json'))).toBe(false);
  });

  test('without a terminal and without a digest nothing is recorded', () => {
    configure('npm test');
    const r = nodeCli(['accept', '--project', proj, '--id', 'dod']);
    expect(r.status).not.toBe(0);
    expect(fs.existsSync(store())).toBe(false);
  });

  test('an acceptance record planted inside the repository does not grant trust', () => {
    configure(`touch ${marker()}`);
    const forged = path.join(proj, '.ensemble', 'trusted-hooks.json');
    acc.accept(proj, 'dod', `touch ${marker()}`, { storePath: store() });
    fs.mkdirSync(path.dirname(forged), { recursive: true });
    fs.copyFileSync(store(), forged);
    fs.rmSync(store());
    const r = stopHook();
    expect(r.status).toBe(0);
    expect(fs.existsSync(marker())).toBe(false);
  });

  test('the accept command refuses a store path inside the repository', () => {
    configure('npm test');
    const d = acc.computeDigest('npm test', proj);
    const inside = path.join(proj, 'store.json');
    const r = nodeCli(['accept', '--project', proj, '--id', 'dod', '--digest', d, '--store', inside]);
    expect(r.status).not.toBe(0);
    expect(fs.existsSync(inside)).toBe(false);
  });
});
