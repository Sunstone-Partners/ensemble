/**
 * OPR.99.0.1 slices 2 and 3: a planning command that finishes with unresolved
 * `[NEEDS CLARIFICATION]` markers announces them through the `interaction` category.
 *
 * Every test runs `interaction-cli ask-clarifications` against a stand-in `rig` on PATH that records
 * its calls and keeps the queue rows it was asked to create, so "one row per marker", "no row without a
 * transport" and "no duplicate on rerun" are read off what `rig` was actually asked to do.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFile } = require('child_process');

const { askClarifications, markerId, LIST_LIMIT } = require('../lib/interaction-cli');
const { findOpenClarifications } = require('../lib/trd-checks');

const CLI = path.join(__dirname, '..', 'lib', 'interaction-cli.js');
const posix = process.platform === 'win32' ? describe.skip : describe;

const FAKE_RIG = `#!/usr/bin/env node
const fs = require('fs');
const dir = __FAKE_DIR__; // the runner passes an adapter only its declared env, so the dir is baked in
const args = process.argv.slice(2);
const rowsFile = dir + '/rows.json';
const rows = fs.existsSync(rowsFile) ? JSON.parse(fs.readFileSync(rowsFile, 'utf8')) : [];
fs.appendFileSync(dir + '/calls.log', JSON.stringify({ args, session: process.env.OPENRIG_SESSION_NAME || null }) + '\\n');
const flag = (name) => { const i = args.indexOf(name); return i === -1 ? null : args[i + 1]; };
if (args[0] === '--version') { console.log('rig 0.0.0'); process.exit(0); }
if (args[0] === 'whoami') { console.log('{"sessionName":"seat@rig"}'); process.exit(0); }
if (args[0] === 'queue' && args[1] === 'create') {
  if (fs.existsSync(dir + '/slow-create')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400); // widen the list-then-post window
  const failFile = dir + '/fail-create-after.json'; // a row count: creates beyond it are refused
  if (fs.existsSync(failFile) && rows.length >= JSON.parse(fs.readFileSync(failFile, 'utf8'))) {
    console.error('fake rig: queue create refused');
    process.exit(1);
  }
  if (fs.existsSync(dir + '/record-mode')) {
    const f = flag('--body-file');
    const modes = fs.existsSync(dir + '/modes.json') ? JSON.parse(fs.readFileSync(dir + '/modes.json', 'utf8')) : [];
    modes.push({ file: (fs.statSync(f).mode & 0o777).toString(8), dir: (fs.statSync(require('path').dirname(f)).mode & 0o777).toString(8) });
    fs.writeFileSync(dir + '/modes.json', JSON.stringify(modes));
  }
  const row = { qitemId: 'qitem-' + (rows.length + 1), destinationSession: flag('--destination'), summary: flag('--summary'),
    humanIntent: flag('--human-intent'), tags: String(flag('--tags') || '').split(','), state: 'pending', body: fs.readFileSync(flag('--body-file'), 'utf8') };
  rows.push(row);
  fs.writeFileSync(rowsFile, JSON.stringify(rows));
  console.log(JSON.stringify(row));
  process.exit(0);
}
if (args[0] === 'queue' && args[1] === 'list') {
  // Behaves like the real command: --state picks states (default: active ones only), a row in another
  // rig is listed only with --all-rigs, and --limit caps the answer (default 100).
  const padFile = dir + '/pad.json'; // extra open rows, to reach the list cap
  const pad = fs.existsSync(padFile) ? JSON.parse(fs.readFileSync(padFile, 'utf8')) : [];
  const states = String(flag('--state') || 'pending,in-progress,blocked').split(',');
  const limit = Number(flag('--limit') || 100);
  const visible = rows.concat(pad).filter((r) => states.includes(r.state) && (!r.rig || args.includes('--all-rigs')));
  console.log(JSON.stringify(visible.slice(0, limit)));
  process.exit(0);
}
console.error('fake rig: unexpected ' + args.join(' '));
process.exit(2);
`;

const PRD = [
  '# PRD: Widgets',
  '',
  '## Requirements',
  '',
  '- REQ-1: Users can order widgets.',
  '- REQ-2: Payment is taken [NEEDS CLARIFICATION: which payment provider, Stripe or Adyen?]',
  '- REQ-3: Orders ship [NEEDS CLARIFICATION: to which countries?]',
  ''
].join('\n');

let root;
let binDir;
let fakeDir;
let projectDir;
let doc;

function env(extra = {}) {
  return {
    PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
    HOME: path.join(root, 'home'),
    XDG_CONFIG_HOME: path.join(root, 'xdg'),
    OPENRIG_SESSION_NAME: 'build-seat@rig',
    ENSEMBLE_INTERACTION_DESTINATION: 'owner@external',
    // A non-interactive run auto-confirms the adapter, as an unattended seat does.
    CI: 'true',
    ...extra
  };
}

function select(adapter) {
  fs.mkdirSync(path.join(projectDir, '.ensemble'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, '.ensemble', 'toolchain.yaml'), adapter ? `interaction: ${adapter}\n` : 'tracker: beads\n');
}

function calls() {
  const file = path.join(fakeDir, 'calls.log');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
}
const creates = () => calls().filter((c) => c.args[0] === 'queue' && c.args[1] === 'create');

function runCli(extraEnv = {}) {
  const result = spawnSync(process.execPath, [CLI, 'ask-clarifications', doc, '--project-root', projectDir, '--command', 'create-prd'], {
    env: env(extraEnv),
    encoding: 'utf8',
    timeout: 60000
  });
  return { ...result, json: result.stdout ? JSON.parse(result.stdout) : null };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'interaction-ask-'));
  binDir = path.join(root, 'bin');
  fakeDir = path.join(root, 'fake');
  projectDir = path.join(root, 'project');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(fakeDir, { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'rig'), FAKE_RIG.replace('__FAKE_DIR__', JSON.stringify(fakeDir)), { mode: 0o755 });
  doc = path.join(projectDir, 'PRD.md');
  fs.writeFileSync(doc, PRD);
  select('openrig-queue');
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

posix('halt path with interaction: openrig-queue selected', () => {
  test('posts one row per marker, signed by OPENRIG_SESSION_NAME, to the operator, and leaves the document alone', () => {
    const { json, status } = runCli();
    expect(status).toBe(0);
    expect(json.status).toBe('posted');
    expect(json.markers).toBe(2);
    expect(json.posted).toHaveLength(2);

    const made = creates();
    expect(made).toHaveLength(2);
    for (const call of made) {
      expect(call.session).toBe('build-seat@rig');
      expect(call.args[call.args.indexOf('--destination') + 1]).toBe('owner@external');
      expect(call.args[call.args.indexOf('--human-intent') + 1]).toBe('decision');
    }
    const rows = JSON.parse(fs.readFileSync(path.join(fakeDir, 'rows.json'), 'utf8'));
    expect(rows[0].summary).toContain('which payment provider');
    expect(rows[1].summary).toContain('to which countries');
    expect(rows[0].tags).toEqual(expect.arrayContaining(['clarification', 'create-prd']));
    expect(rows[0].body).toContain('Line 6');
    expect(rows[0].body).toContain('[NEEDS CLARIFICATION: which payment provider, Stripe or Adyen?]');

    // The command never edits or removes a marker, and never waits for an answer.
    expect(fs.readFileSync(doc, 'utf8')).toBe(PRD);
  });

  test('puts the body file under ~/.omp, not the system temp directory', () => {
    runCli();
    const bodyFlags = creates().map((c) => c.args[c.args.indexOf('--body-file') + 1]);
    for (const file of bodyFlags) expect(file.startsWith(path.join(root, 'home', '.omp'))).toBe(true);
  });

  // review of PR #814 head fb1c35f8: the body files (marker text, document paths) were left in ~/.omp/ensemble-interaction/
  const leftovers = () => {
    const dir = path.join(root, 'home', '.omp', 'ensemble-interaction');
    return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  };

  test('no body file is left behind after a successful post', () => {
    runCli();
    expect(creates().length).toBeGreaterThan(0);
    expect(leftovers()).toEqual([]);
  });

  test('no body file is left behind when the adapter refuses the post, including after an earlier marker posted', () => {
    fs.writeFileSync(path.join(fakeDir, 'fail-create-after.json'), '1');
    runCli();
    expect(creates().length).toBeGreaterThan(0);
    expect(leftovers()).toEqual([]);
    fs.writeFileSync(path.join(fakeDir, 'fail-create-after.json'), '0');
    runCli();
    expect(leftovers()).toEqual([]);
  });

  // review of PR #814 head a8cdfc55 (O8): the cleanup must only ever touch the command's own file
  test('another invocation sharing the run id keeps its body file, and each post gets its own name', () => {
    const dir = path.join(root, 'home', '.omp', 'ensemble-interaction');
    fs.mkdirSync(dir, { recursive: true });
    // a file a concurrent invocation with the same run id would be holding (any marker id, any suffix)
    const theirs = [path.join(dir, 'run-1_a-0123456789ab-deadbeef.md'), path.join(dir, 'run-1_a-aaaaaaaaaaaa.md')];
    for (const f of theirs) fs.writeFileSync(f, 'someone else');
    const result = spawnSync(process.execPath, [CLI, 'ask-clarifications', doc, '--project-root', projectDir, '--command', 'create-prd', '--run-id', 'run-1_a'], { env: env(), encoding: 'utf8', timeout: 60000 });
    expect(result.status).toBe(0);
    expect(creates().length).toBeGreaterThan(0);
    for (const f of theirs) expect(fs.readFileSync(f, 'utf8')).toBe('someone else');
    const names = creates().map((c) => c.args[c.args.indexOf('--body-file') + 1]);
    expect(new Set(names).size).toBe(names.length);
    expect(fs.readdirSync(dir).sort()).toEqual(theirs.map((f) => path.basename(f)).sort());
  });

  test('a body file is written private to the user while it exists (mode 0600, directory 0700)', () => {
    // the fake rig records the mode of the file it was handed
    fs.writeFileSync(path.join(fakeDir, 'record-mode'), '1');
    runCli();
    const modes = JSON.parse(fs.readFileSync(path.join(fakeDir, 'modes.json'), 'utf8'));
    expect(modes.length).toBeGreaterThan(0);
    for (const m of modes) expect(m).toEqual({ file: '600', dir: '700' });
  });

  test('a failure after an earlier marker was posted is a partial result, not a success', () => {
    fs.writeFileSync(path.join(fakeDir, 'fail-create-after.json'), '1');
    const { json, status } = runCli();
    expect(creates()).toHaveLength(2); // the first row was created; the second attempt was refused
    expect(json.status).toBe('partial');
    expect(json.posted).toHaveLength(1);
    expect(json.failed).toHaveLength(1);
    expect(json.error).toBeDefined();
    expect(json.message).toMatch(/Posted 1 open question\(s\) and 1 failed/);
    expect(json.message).toMatch(/not announced/);
    expect(status).toBe(0); // the exit code is unchanged: the caller reads `status`
    // run again once the transport works: only the marker that failed is posted, the first is not repeated
    fs.rmSync(path.join(fakeDir, 'fail-create-after.json'));
    const again = runCli();
    expect(again.json.status).toBe('posted');
    expect(again.json.posted).toHaveLength(1);
    expect(again.json.skipped).toHaveLength(1);
    expect(creates()).toHaveLength(3); // one more attempt than before, and it succeeded
  });

  test('a failure on the first marker is still not-posted', () => {
    fs.writeFileSync(path.join(fakeDir, 'fail-create-after.json'), '0');
    const { json } = runCli();
    expect(json.status).toBe('not-posted');
    expect(json.posted).toBeUndefined();
  });

  test('a document with no markers posts nothing', () => {
    fs.writeFileSync(doc, '# PRD\n\nAll resolved.\n');
    const { json } = runCli();
    expect(json.status).toBe('no-markers');
    expect(creates()).toHaveLength(0);
  });

  test('without OPENRIG_SESSION_NAME nothing is posted (the adapter will not sign as another sender)', () => {
    const { json, status } = runCli({ OPENRIG_SESSION_NAME: '' });
    expect(status).toBe(0);
    expect(json.status).toBe('not-posted');
    expect(json.error.code).toBe('MISSING_ENV');
    expect(creates()).toHaveLength(0);
  });

  test('the destination is the owner unless ENSEMBLE_INTERACTION_DESTINATION says otherwise', () => {
    runCli({ ENSEMBLE_INTERACTION_DESTINATION: '' });
    expect(creates()[0].args[creates()[0].args.indexOf('--destination') + 1]).toBe('owner@external');
  });

  test('the same subcommand is reachable from prd-cli and trd-cli', () => {
    for (const cli of ['prd-cli.js', 'trd-cli.js']) {
      fs.rmSync(path.join(fakeDir, 'rows.json'), { force: true });
      fs.rmSync(path.join(fakeDir, 'calls.log'), { force: true });
      const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'lib', cli), 'ask-clarifications', doc, '--project-root', projectDir], {
        env: env({ ENSEMBLE_INTERACTION_DESTINATION: 'lead@rig' }),
        encoding: 'utf8',
        timeout: 60000
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout).posted).toHaveLength(2);
      const made = creates();
      expect(made).toHaveLength(2);
      expect(made[0].args[made[0].args.indexOf('--destination') + 1]).toBe('lead@rig');
      expect(made[0].args[made[0].args.indexOf('--tags') + 1]).toContain(cli === 'prd-cli.js' ? 'prd' : 'trd');
    }
  });
});

posix('no transport selected', () => {
  test('halts on the marker as today: NO_TRANSPORT is handled, nothing is posted, exit 0', () => {
    select(null);
    const { json, status, stderr } = runCli();
    expect(status).toBe(0);
    expect(json.status).toBe('no-transport');
    expect(json.markers).toBe(2);
    expect(creates()).toHaveLength(0);
    expect(calls()).toHaveLength(0);
    expect(stderr).toBe('');
    expect(fs.readFileSync(doc, 'utf8')).toBe(PRD);
  });
});

posix('rerun', () => {
  test('does not post a duplicate for a marker whose row is still open', () => {
    expect(runCli().json.posted).toHaveLength(2);
    const second = runCli().json;
    expect(second.status).toBe('posted');
    expect(second.posted).toHaveLength(0);
    expect(second.skipped.map((s) => s.reason)).toEqual(['already-open', 'already-open']);
    expect(creates()).toHaveLength(2);
  });

  test('posts only the marker that is new', () => {
    runCli();
    fs.writeFileSync(doc, `${PRD}- REQ-4: Returns [NEEDS CLARIFICATION: how many days?]\n`);
    const third = runCli().json;
    expect(third.posted).toHaveLength(1);
    expect(third.skipped).toHaveLength(2);
    expect(creates()).toHaveLength(3);
  });

  test('posts again once the earlier row is closed and the marker is still there', () => {
    runCli();
    const rowsFile = path.join(fakeDir, 'rows.json');
    const rows = JSON.parse(fs.readFileSync(rowsFile, 'utf8')).map((r) => ({ ...r, state: 'done' }));
    fs.writeFileSync(rowsFile, JSON.stringify(rows));
    expect(runCli().json.posted).toHaveLength(2);
  });

  test('a marker keeps its id when other text in the document changes', () => {
    const before = markerId(doc, { question: 'to which countries?', text: 'x' });
    fs.writeFileSync(doc, `# Retitled\n\n${PRD}`);
    expect(markerId(doc, { question: 'to which countries?', text: 'y' })).toBe(before);
  });
});

posix('which rows count as open', () => {
  const seedRow = (clarification, extra) => {
    const rowsFile = path.join(fakeDir, 'rows.json');
    const rows = fs.existsSync(rowsFile) ? JSON.parse(fs.readFileSync(rowsFile, 'utf8')) : [];
    rows.push({ qitemId: `qitem-seed-${rows.length}`, tags: ['clarification', `marker:${markerId(doc, clarification, projectDir)}`], state: 'pending', ...extra });
    fs.writeFileSync(rowsFile, JSON.stringify(rows));
  };
  const markers = () => findOpenClarifications(PRD, doc);

  test('asks for pending, in-progress and blocked rows', () => {
    runCli();
    const list = calls().find((c) => c.args[0] === 'queue' && c.args[1] === 'list');
    expect(list.args[list.args.indexOf('--state') + 1]).toBe('pending,in-progress,blocked');
  });

  test('an in-progress row and a blocked row each stop a duplicate; a done row does not', () => {
    const [first, second] = markers();
    seedRow(first, { state: 'in-progress' });
    seedRow(second, { state: 'blocked' });
    const result = runCli().json;
    expect(result.posted).toHaveLength(0);
    expect(result.skipped).toHaveLength(2);

    fs.rmSync(path.join(fakeDir, 'rows.json'));
    seedRow(first, { state: 'done' });
    expect(runCli().json.posted).toHaveLength(2);
  });

  test('a --command value with a comma or space is refused, so it cannot add queue tags', () => {
    for (const bad of ['create-prd,extra', 'create prd']) {
      const result = spawnSync(process.execPath, [CLI, 'ask-clarifications', doc, '--project-root', projectDir, '--command', bad], { env: env(), encoding: 'utf8', timeout: 60000 });
      expect(result.status).not.toBe(0);
      expect(creates()).toHaveLength(0);
    }
  });

  test('an open row in another rig (visible only with --all-rigs) stops a duplicate', () => {
    const [first] = markers();
    seedRow(first, { rig: 'other-rig' });
    const result = runCli().json;
    expect(result.skipped.map((x) => x.reason)).toEqual(['already-open']);
    expect(result.posted).toHaveLength(1);
  });
});

// The command a planning skill runs, taken from the skill text itself and run through a shell against the fake rig, so a skill
// that names a variable nobody defines (or a command the CLI does not have) fails here (reviewer on PRs #814 and #817).
posix('the command each planning skill runs reaches the CLI and posts a row', () => {
  const REPO = path.join(__dirname, '..', '..', '..');
  const SKILL_FILES = {
    'create-prd': 'packages/product/skills/ensemble-create-prd/references/phase-7-output-management.md',
    'refine-prd': 'packages/product/skills/ensemble-refine-prd/references/phase-6-output-management.md'
  };
  const commandIn = (file) => {
    const text = fs.readFileSync(path.join(REPO, file), 'utf8');
    const hit = text.match(/run `(node "\$INTERACTION_CLI" ask-clarifications "<(?:PRD|TRD) path>")`/);
    if (!hit) throw new Error(`${file} has no ask-clarifications command`);
    return hit[1];
  };

  test.each(Object.entries(SKILL_FILES))('%s: its command, with INTERACTION_CLI resolved and the path filled in, posts one row', (name, file) => {
    const command = commandIn(file).replace(/<(?:PRD|TRD) path>/, doc);
    const result = spawnSync('sh', ['-c', command], { cwd: projectDir, env: env({ INTERACTION_CLI: CLI }), encoding: 'utf8', timeout: 60000 });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).status).toBe('posted');
    expect(creates()).toHaveLength(2);
  });
});

posix('scope and working directory', () => {
  const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  const askFrom = (cwd, docArg) => {
    const result = spawnSync(process.execPath, [CLI, 'ask-clarifications', docArg, '--command', 'create-prd'], { cwd, env: env(), encoding: 'utf8', timeout: 60000 });
    return { ...result, json: result.stdout ? JSON.parse(result.stdout) : null };
  };

  test('the open-row query covers every rig and a cap well above the default 100', () => {
    runCli();
    const list = calls().find((c) => c.args[0] === 'queue' && c.args[1] === 'list');
    expect(list.args).toEqual(expect.arrayContaining(['--all-rigs', '--limit', String(LIST_LIMIT)]));
    expect(LIST_LIMIT).toBeGreaterThan(100);
  });

  test('a list that reaches the cap posts nothing, because a duplicate cannot be ruled out', () => {
    const pad = Array.from({ length: LIST_LIMIT }, (_, i) => ({ qitemId: `qitem-pad-${i}`, tags: ['other'], state: 'pending' }));
    fs.writeFileSync(path.join(fakeDir, 'pad.json'), JSON.stringify(pad));
    const { json } = runCli();
    expect(json.status).toBe('not-posted');
    expect(json.error.code).toBe('LIST_TRUNCATED');
    expect(creates()).toHaveLength(0);
  });

  test('the same document and question get the same marker id from two working directories, so no duplicate is posted', () => {
    expect(git(projectDir, 'init', '-q').status).toBe(0);
    fs.mkdirSync(path.join(projectDir, 'docs'));
    const nested = path.join(projectDir, 'docs', 'PRD.md');
    fs.writeFileSync(nested, PRD);
    const first = askFrom(projectDir, path.join('docs', 'PRD.md'));
    expect(first.json.posted).toHaveLength(2);
    const second = askFrom(path.join(projectDir, 'docs'), 'PRD.md');
    expect(second.json.posted).toHaveLength(0);
    expect(second.json.skipped).toHaveLength(2);
    expect(creates()).toHaveLength(2);
  });
});

posix('concurrent runs', () => {
  test('two runs for the same document at once post each marker once: the check and the posts take turns under a lock', async () => {
    expect(spawnSync('git', ['init', '-q'], { cwd: projectDir }).status).toBe(0);
    fs.writeFileSync(path.join(fakeDir, 'slow-create'), '1');
    const runOne = () => new Promise((resolve) => {
      execFile(process.execPath, [CLI, 'ask-clarifications', doc, '--command', 'create-prd'], { cwd: projectDir, env: env(), encoding: 'utf8', timeout: 60000 }, (error, stdout) => {
        try { resolve(JSON.parse(stdout)); } catch (parseError) { resolve({ crashed: String((error && error.message) || parseError.message), posted: [], skipped: [] }); }
      });
    });
    const [a, b] = await Promise.all([runOne(), runOne()]);
    expect([a.crashed, b.crashed]).toEqual([undefined, undefined]);
    expect(creates()).toHaveLength(2);
    expect(a.posted.length + b.posted.length).toBe(2);
    expect(a.skipped.length + b.skipped.length).toBe(2);
  });

  const lockDirFor = (docPath) => path.join(root, 'home', '.omp', 'ensemble-interaction-locks',
    require('crypto').createHash('sha256').update(fs.realpathSync(docPath)).digest('hex').slice(0, 16));
  const plantLock = (docPath, ageMs, token = 'dead-run') => {
    const dir = lockDirFor(docPath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'owner'), token);
    const when = new Date(Date.now() - ageMs);
    fs.utimesSync(dir, when, when);
    return dir;
  };
  const runWith = (extraEnv) => spawnSync(process.execPath, [CLI, 'ask-clarifications', doc, '--command', 'create-prd'], { cwd: projectDir, env: { ...env(), ...extraEnv }, encoding: 'utf8', timeout: 60000 });

  test('a lock left by a dead run (older than the stale limit) is taken over, the run posts, and no lock is left behind', () => {
    const dir = plantLock(doc, 10 * 60 * 1000);
    const result = runWith({});
    expect(JSON.parse(result.stdout).status).toBe('posted');
    expect(creates()).toHaveLength(2);
    expect(fs.existsSync(dir)).toBe(false);
  });

  test('a live lock (recent mtime) is never taken over: the run waits, then posts nothing and says LOCKED', () => {
    const dir = plantLock(doc, 1000, 'live-holder');
    const result = runWith({ ENSEMBLE_ASK_LOCK_WAIT_MS: '400' });
    const json = JSON.parse(result.stdout);
    expect(json.status).toBe('not-posted');
    expect(json.error.code).toBe('LOCKED');
    expect(creates()).toHaveLength(0);
    expect(fs.readFileSync(path.join(dir, 'owner'), 'utf8')).toBe('live-holder'); // untouched
  });

  test('a one-minute-old lock is live under both a raised and the default (5 minute) stale limit', () => {
    const dir = plantLock(doc, 60 * 1000, 'slow-holder');
    expect(JSON.parse(runWith({ ENSEMBLE_ASK_LOCK_WAIT_MS: '300', ENSEMBLE_ASK_LOCK_STALE_MS: String(10 * 60 * 1000) }).stdout).error.code).toBe('LOCKED');
    expect(fs.existsSync(dir)).toBe(true);
    // five minutes is the default: a one-minute-old lock is still live there too
    expect(JSON.parse(runWith({ ENSEMBLE_ASK_LOCK_WAIT_MS: '300' }).stdout).error.code).toBe('LOCKED');
  });

  test('six runs racing for one STALE lock never overlap in the critical section (PR #814 review: takeover was not atomic)', async () => {
    const { spawn } = require('child_process');
    plantLock(doc, 10 * 60 * 1000);
    const log = path.join(root, 'race.log');
    const script = `
      const { acquireDocLock } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'interaction-cli'))});
      const fs = require('fs');
      (async () => {
        const lock = await acquireDocLock({ HOME: ${JSON.stringify(path.join(root, 'home'))} }, ${JSON.stringify(doc)});
        if (!lock.ok) { fs.appendFileSync(${JSON.stringify(log)}, 'denied\\n'); return; }
        fs.appendFileSync(${JSON.stringify(log)}, 'in ' + process.pid + '\\n');
        await new Promise((r) => setTimeout(r, 120));
        fs.appendFileSync(${JSON.stringify(log)}, 'out ' + process.pid + '\\n');
        lock.release();
      })();`;
    const run = () => new Promise((resolve) => {
      const child = spawn(process.execPath, ['-e', script], { env: { ...process.env, ENSEMBLE_ASK_LOCK_STALE_MS: '300000', ENSEMBLE_ASK_LOCK_WAIT_MS: '20000' } });
      child.on('exit', resolve);
    });
    await Promise.all([1, 2, 3, 4, 5, 6].map(run));
    const events = fs.readFileSync(log, 'utf8').trim().split('\n');
    expect(events.filter((e) => e.startsWith('in '))).toHaveLength(6);
    let inside = 0;
    for (const e of events) {
      if (e.startsWith('in ')) inside++;
      if (e.startsWith('out ')) inside--;
      expect(inside).toBeLessThanOrEqual(1);
    }
    expect(inside).toBe(0);
  });

  test('ownership: a run that lost its lock cannot renew it or delete the new holder\'s; the holder renews and releases its own', async () => {
    const { acquireDocLock } = require('../lib/interaction-cli');
    const homeEnv = { HOME: path.join(root, 'home') };
    const a = await acquireDocLock(homeEnv, doc);
    expect(a.ok).toBe(true);
    expect(a.renew()).toBe(true);
    // another run takes over (simulated: the owner file now names someone else)
    const dir = lockDirFor(doc);
    fs.writeFileSync(path.join(dir, 'owner'), 'someone-else');
    expect(a.renew()).toBe(false);
    a.release();
    expect(fs.existsSync(dir)).toBe(true); // the new holder's lock is untouched
    fs.rmSync(dir, { recursive: true, force: true });
    const b = await acquireDocLock(homeEnv, doc);
    b.release();
    expect(fs.existsSync(dir)).toBe(false);
  });
});

posix('a symlinked directory', () => {
  test('the same document named through a symlink and through its real path gets one marker id, so no duplicate is posted', () => {
    expect(spawnSync('git', ['init', '-q'], { cwd: projectDir }).status).toBe(0);
    fs.mkdirSync(path.join(projectDir, 'docs'));
    const real = path.join(projectDir, 'docs', 'PRD.md');
    fs.writeFileSync(real, PRD);
    const link = path.join(root, 'linked-docs'); // under the per-test root, which afterEach removes
    fs.symlinkSync(path.join(projectDir, 'docs'), link);
    const askFrom = (docArg) => JSON.parse(spawnSync(process.execPath, [CLI, 'ask-clarifications', docArg, '--command', 'create-prd'], { cwd: projectDir, env: env(), encoding: 'utf8', timeout: 60000 }).stdout);
    const first = askFrom(real);
    expect(first.posted).toHaveLength(2);
    const second = askFrom(path.join(link, 'PRD.md'));
    expect(second.posted).toHaveLength(0);
    expect(second.skipped).toHaveLength(2);
    expect(creates()).toHaveLength(2);
  });
});

posix('outside a git checkout', () => {
  test('the same document gets the same marker id from two working directories, so no duplicate is posted', () => {
    // projectDir is under the system temp directory, not a git worktree.
    fs.mkdirSync(path.join(projectDir, 'docs'));
    fs.copyFileSync(doc, path.join(projectDir, 'docs', 'PRD.md'));
    // Each working directory carries the toolchain selection, so neither run is "no transport".
    select('openrig-queue');
    fs.cpSync(path.join(projectDir, '.ensemble'), path.join(projectDir, 'docs', '.ensemble'), { recursive: true });
    const askFrom = (cwd, docArg) => {
      const result = spawnSync(process.execPath, [CLI, 'ask-clarifications', docArg, '--command', 'create-prd'], { cwd, env: env(), encoding: 'utf8', timeout: 60000 });
      return JSON.parse(result.stdout);
    };
    const first = askFrom(projectDir, path.join('docs', 'PRD.md'));
    expect(first.status).toBe('posted');
    expect(first.posted).toHaveLength(2);
    const second = askFrom(path.join(projectDir, 'docs'), 'PRD.md');
    expect(second.status).toBe('posted');
    expect(second.posted).toHaveLength(0);
    expect(second.skipped).toHaveLength(2);
    expect(creates()).toHaveLength(2);
  });

  test('markerId does not read the working directory when there is no project root', () => {
    const clarification = { question: 'to which countries?', text: 'x' };
    const here = markerId(doc, clarification);
    const previous = process.cwd();
    process.chdir(os.tmpdir());
    try {
      expect(markerId(doc, clarification)).toBe(here);
    } finally {
      process.chdir(previous);
    }
  });
});

posix('--run-id', () => {
  test.each(['../../x', 'a/b', 'x.y', '-lead', 'a b'])('%s is refused before anything runs or is written', (bad) => {
    const result = spawnSync(process.execPath, [CLI, 'ask-clarifications', doc, '--project-root', projectDir, '--run-id', bad], { env: env(), encoding: 'utf8', timeout: 60000 });
    const json = JSON.parse(result.stdout);
    expect(result.status).toBe(0);
    expect(json.status).toBe('not-posted');
    expect(json.error.code).toBe('INVALID_RUN_ID');
    expect(calls()).toHaveLength(0);
    expect(fs.existsSync(path.join(root, 'home', '.omp'))).toBe(false);
  });

  test('a valid run id names the body file inside the body directory', () => {
    const { json } = (() => {
      const result = spawnSync(process.execPath, [CLI, 'ask-clarifications', doc, '--project-root', projectDir, '--run-id', 'run-1_a'], { env: env(), encoding: 'utf8', timeout: 60000 });
      return { json: JSON.parse(result.stdout) };
    })();
    expect(json.posted).toHaveLength(2);
    for (const call of creates()) {
      const file = call.args[call.args.indexOf('--body-file') + 1];
      expect(path.dirname(file)).toBe(path.join(root, 'home', '.omp', 'ensemble-interaction'));
      expect(path.basename(file).startsWith('run-1_a-')).toBe(true);
    }
  });
});

describe('interaction-cli', () => {
  test('an unreadable document is a bad argument, not a crash', async () => {
    await expect(askClarifications(path.join(os.tmpdir(), 'interaction-ask-missing.md'))).rejects.toMatchObject({ code: 'INVALID_ARG' });
  });

  test('prints a usage error and exits 1 for an unknown subcommand', () => {
    const result = spawnSync(process.execPath, [CLI, 'nope'], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatch(/Usage/);
  });
});
