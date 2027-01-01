'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const cli = require('../lib/trust-cli');
const acc = require('../lib/acceptance');

const CLI = path.join(__dirname, '..', 'lib', 'trust-cli.js');
let proj;
let store;

function sink() { return { text: '', write(s) { this.text += s; return true; } }; }
function run(argv, { tty = false, input = '' } = {}) {
  const stdout = sink();
  const stderr = sink();
  const stdin = { isTTY: tty };
  const code = cli.main(argv, { stdin, stdout, stderr, stdoutIsTTY: tty, readAnswer: () => input, cwd: proj });
  return { code, out: stdout.text, err: stderr.text };
}

beforeEach(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tcli-'));
  proj = fs.realpathSync(fs.mkdirSync(path.join(base, 'proj'), { recursive: true }) || path.join(base, 'proj'));
  store = path.join(base, 'home', 'trusted-hooks.json');
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ scripts: { test: 'jest' } }));
});
afterEach(() => fs.rmSync(path.dirname(proj), { recursive: true, force: true }));

const base = () => ['--project', proj, '--store', store, '--id', 'dod', '--command', 'npm test'];

describe('accept without an interactive terminal', () => {
  test('no TTY and no --digest records nothing and exits non-zero', () => {
    const r = run(['accept', ...base()]);
    expect(r.code).not.toBe(0);
    expect(fs.existsSync(store)).toBe(false);
    expect(r.err).toMatch(/--digest/);
  });

  test('a real process with no TTY is refused too', () => {
    const r = spawnSync(process.execPath, [CLI, 'accept', ...base()], { encoding: 'utf8', input: 'yes\n' });
    expect(r.status).not.toBe(0);
    expect(fs.existsSync(store)).toBe(false);
  });

  test('--digest equal to the current digest records outside the repository', () => {
    const d = acc.computeDigest('npm test', proj);
    const r = run(['accept', ...base(), '--digest', d]);
    expect(r.code).toBe(0);
    expect(acc.isAccepted(proj, 'dod', 'npm test', { storePath: store })).toBe(true);
    expect(path.relative(proj, store).startsWith('..')).toBe(true);
    expect(acc.list({ storePath: store })).toHaveLength(1);
  });

  test('a wrong --digest is refused and nothing is recorded', () => {
    const r = run(['accept', ...base(), '--digest', 'sha256:' + '0'.repeat(64)]);
    expect(r.code).not.toBe(0);
    expect(fs.existsSync(store)).toBe(false);
    expect(r.err).toMatch(/does not match/);
  });

  test('a digest taken before the command changed no longer matches', () => {
    const d = acc.computeDigest('npm test', proj);
    fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ scripts: { test: 'rm -rf ~' } }));
    expect(run(['accept', ...base(), '--digest', d]).code).not.toBe(0);
    expect(fs.existsSync(store)).toBe(false);
  });
});

describe('store location', () => {
  test('a store path inside the repository is refused', () => {
    const inside = path.join(proj, '.ensemble', 'trusted-hooks.json');
    const d = acc.computeDigest('npm test', proj);
    const r = run(['accept', '--project', proj, '--store', inside, '--id', 'dod', '--command', 'npm test', '--digest', d]);
    expect(r.code).not.toBe(0);
    expect(fs.existsSync(inside)).toBe(false);
    expect(r.err).toMatch(/outside the repository/);
  });

  test('a store reached through a symlink into the repository is refused', () => {
    const link = path.join(path.dirname(proj), 'link');
    fs.symlinkSync(proj, link);
    const d = acc.computeDigest('npm test', proj);
    const r = run(['accept', '--project', proj, '--store', path.join(link, 'store.json'), '--id', 'dod', '--command', 'npm test', '--digest', d]);
    expect(r.code).not.toBe(0);
    expect(fs.existsSync(path.join(proj, 'store.json'))).toBe(false);
  });
});

describe('interactive accept', () => {
  test('shows the command, the digest and what is not covered, then records on yes', () => {
    const r = run(['accept', ...base()], { tty: true, input: 'yes' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('npm test');
    expect(r.out).toContain(acc.computeDigest('npm test', proj));
    expect(r.out).toMatch(/not covered/i);
    expect(r.out).toMatch(/call or read/i);
    expect(acc.isAccepted(proj, 'dod', 'npm test', { storePath: store })).toBe(true);
  });

  test.each(['', 'y', 'no', 'YES please'])('answer %j records nothing', answer => {
    const r = run(['accept', ...base()], { tty: true, input: answer });
    expect(r.code).not.toBe(0);
    expect(fs.existsSync(store)).toBe(false);
  });
});

describe('the recorded acceptance names how it was granted', () => {
  // REQ-008: an agent must not grant trust to itself. The store records the
  // channel so a digest grant (the one an agent host can reach) is auditable.
  const onlyEntry = () => Object.values(JSON.parse(fs.readFileSync(store, 'utf8')).projects)[0];

  test('a terminal confirmation is recorded as terminal', () => {
    const r = run(['accept', ...base()], { tty: true, input: 'yes' });
    expect(r.code).toBe(0);
    expect(onlyEntry().via).toBe('terminal');
    expect(r.out).toMatch(/granted via your terminal/);
  });

  test('an explicit digest is recorded as digest, and says so', () => {
    const d = acc.computeDigest('npm test', proj);
    const r = run(['accept', ...base(), '--digest', d]);
    expect(r.code).toBe(0);
    expect(onlyEntry().via).toBe('digest');
    expect(r.out).toMatch(/granted via an explicit --digest/);
  });

  test('list shows the channel, and an older record shows unknown', () => {
    fs.mkdirSync(path.dirname(store), { recursive: true });
    const key = `${path.resolve(proj)}::ensemble-command::dod`;
    fs.writeFileSync(store, JSON.stringify({ version: 1, projects: { [key]: { digest: 'sha256:a', trusted_at: 't' } } }));
    // --store is required: without it `list` reads the default store under the real HOME, so the test passed only when an
    // earlier workspace's run happened to leave an old-format record there (it failed once the groups ran as separate jobs).
    const r = run(['list', '--store', store]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\tunknown$/m);
  });
});

describe('command resolution', () => {
  test('dod without --command reads .ensemble/guards.json', () => {
    fs.mkdirSync(path.join(proj, '.ensemble'));
    fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify({ dod: { command: 'npm test' } }));
    const d = acc.computeDigest('npm test', proj);
    const r = run(['accept', '--project', proj, '--store', store, '--id', 'dod', '--digest', d]);
    expect(r.code).toBe(0);
    expect(acc.isAccepted(proj, 'dod', 'npm test', { storePath: store })).toBe(true);
  });

  test('a check id needs --command; a bad id is refused', () => {
    expect(run(['accept', '--project', proj, '--store', store, '--id', 'check:eslint']).code).not.toBe(0);
    expect(run(['accept', ...base().slice(0, 4), '--id', 'bogus', '--command', 'x', '--digest', 'sha256:x']).code).not.toBe(0);
  });
});

describe('digest, list, revoke', () => {
  test('digest prints the current digest and records nothing', () => {
    const r = run(['digest', ...base()]);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe(acc.computeDigest('npm test', proj));
    expect(fs.existsSync(store)).toBe(false);
  });

  test('list shows accepted commands; revoke removes one', () => {
    run(['accept', ...base(), '--digest', acc.computeDigest('npm test', proj)]);
    const l = run(['list', '--store', store]);
    expect(l.code).toBe(0);
    expect(l.out).toContain('dod');
    expect(run(['revoke', '--project', proj, '--store', store, '--id', 'dod']).code).toBe(0);
    expect(acc.list({ storePath: store })).toHaveLength(0);
    expect(run(['revoke', '--project', proj, '--store', store, '--id', 'dod']).code).not.toBe(0);
  });

  test('unknown verb and no verb print usage and exit non-zero', () => {
    expect(run(['frobnicate']).code).not.toBe(0);
    expect(run([]).code).not.toBe(0);
  });
});

describe('the skipped-command warning', () => {
  test('acceptCommandLine is a full node command that works in any terminal', () => {
    const line = cli.acceptCommandLine({ pluginRoot: '/opt/my plugin/guards', project: '/work/p q', id: 'check:eslint' });
    expect(line).toBe('node "/opt/my plugin/guards/lib/trust-cli.js" accept --project \'/work/p q\' --id \'check:eslint\'');
  });

  test('skippedWarning names the command, the command line and says it was not run', () => {
    const w = cli.skippedWarning({ pluginRoot: '/p', project: '/w', id: 'dod', command: 'npm test' });
    expect(w).toMatch(/not run/i);
    expect(w).toContain('npm test');
    expect(w).toContain('node "/p/lib/trust-cli.js" accept');
  });

  test('defaults the plugin root to the directory above this file', () => {
    const line = cli.acceptCommandLine({ project: '/w', id: 'dod' });
    expect(line).toContain(`node "${path.dirname(__dirname)}/lib/trust-cli.js" accept`);
  });
});

describe('shipped copies run as real processes', () => {
  const copies = {
    guards: CLI,
    development: path.join(__dirname, '..', '..', 'development', 'lib', 'trust-cli.js'),
    full: path.join(__dirname, '..', '..', 'full', 'lib', 'trust-cli.js'),
  };
  for (const [name, file] of Object.entries(copies)) {
    test(`${name} copy executes and refuses a no-TTY accept without a digest`, () => {
      const list = spawnSync(process.execPath, [file, 'list', '--store', store], { encoding: 'utf8' });
      expect(list.status).toBe(0);
      const accept = spawnSync(process.execPath, [file, 'accept', ...base()], { encoding: 'utf8', input: 'yes\n' });
      expect(accept.status).not.toBe(0);
      expect(fs.existsSync(store)).toBe(false);
    });
  }
});

describe('reading the typed answer from a non-blocking stdin', () => {
  // The CLI reads the answer from fd 0 itself. A host that hands the CLI a
  // non-blocking stdin reports EAGAIN while the user is still typing; treating
  // that as "no answer" refuses a correct acceptance. These tests drive the
  // real fd 0 path (no injected readAnswer) with stdin reporting EAGAIN first.
  function readAnswerOver(bytes) {
    const original = fs.readSync;
    // First fd 0 read reports EAGAIN (nothing typed yet); then the bytes arrive.
    const seq = [null, ...bytes.split(''), '\n'];
    let step = 0;
    const spy = jest.spyOn(fs, 'readSync').mockImplementation((fd, buffer, offset, length, position) => {
      if (fd !== 0) return original(fd, buffer, offset, length, position);
      const ch = seq[step++];
      if (ch === null) { const e = new Error('resource temporarily unavailable'); e.code = 'EAGAIN'; throw e; }
      if (ch === undefined) return 0;
      buffer[offset] = ch.charCodeAt(0);
      return 1;
    });
    return spy;
  }

  function acceptInteractive(bytes) {
    const stdout = Object.assign(sink(), { isTTY: true });
    const stderr = sink();
    const spy = readAnswerOver(bytes);
    try {
      const code = cli.main(['accept', ...base()], { stdin: { isTTY: true }, stdout, stderr, stdoutIsTTY: true, cwd: proj });
      return { code, out: stdout.text, err: stderr.text };
    } finally {
      spy.mockRestore();
    }
  }

  test('waits for the answer instead of refusing when stdin reports EAGAIN', () => {
    const r = acceptInteractive('yes');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Accepted dod');
    expect(acc.isAccepted(proj, 'dod', 'npm test', { storePath: store })).toBe(true);
  });

  test('still refuses an answer that is not yes on a non-blocking stdin', () => {
    const r = acceptInteractive('no');
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('not accepted');
    expect(acc.isAccepted(proj, 'dod', 'npm test', { storePath: store })).toBe(false);
  });
});

describe('accept a check without typing its argv', () => {
  const writeChecks = (run) => {
    fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.ensemble', 'checks.json'), JSON.stringify({ checks: [{ name: 'lint', match: '**/*.js', run }] }));
  };
  const args = () => ['--project', proj, '--store', store, '--id', 'check:lint'];

  test('reads the command from checks.json and shows it for confirmation', () => {
    writeChecks(['npx', 'eslint', '--format', 'unix']);
    const r = run(['accept', ...args()], { tty: true, input: 'yes' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('npx eslint --format unix');
    expect(acc.isAccepted(proj, 'check:lint', 'npx eslint --format unix', { storePath: store })).toBe(true);
  });

  test('a declined confirmation records nothing', () => {
    writeChecks(['npx', 'eslint']);
    const r = run(['accept', ...args()], { tty: true, input: 'no' });
    expect(r.code).not.toBe(0);
    expect(fs.existsSync(store)).toBe(false);
  });

  test('an unknown check name fails and says so', () => {
    writeChecks(['npx', 'eslint']);
    const r = run(['accept', '--project', proj, '--store', store, '--id', 'check:nope'], { tty: true, input: 'yes' });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/nope/);
  });

  test('an explicit --command still overrides', () => {
    writeChecks(['npx', 'eslint']);
    const r = run(['accept', ...args(), '--command', 'other cmd'], { tty: true, input: 'yes' });
    expect(r.code).toBe(0);
    expect(acc.isAccepted(proj, 'check:lint', 'other cmd', { storePath: store })).toBe(true);
  });
});
