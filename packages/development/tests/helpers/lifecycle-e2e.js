'use strict';

/**
 * End-to-end harness for the lifecycle report (TRD-2026-e58625f1 TRD-003).
 *
 * Drives the real `implement close` through `main()` in a real git repository, with phase marks
 * written by the real `mark` function and session transcripts built by `lifecycle-transcripts.js`.
 * The transcript reader finds sessions under `os.homedir()`, so a run points `HOME` at a scratch
 * directory under `~/.omp/lifecycle-e2e/` for its duration and removes it afterwards, whatever happens.
 * The report text is read from disk, never from the verb's result. Nothing here computes a figure the
 * report is supposed to compute: parsing only splits the report text into its two renderings.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const yaml = require('js-yaml');

const { mark } = require('../../lib/lifecycle-report-cli');
const { deriveStatus } = require('../../lib/pr-review-status');
const { statePath, writeState } = require('../../lib/pr-review-state');
const { makeCtx, runMain } = require('./engine-run');
const { TAG, closeRepo } = require('./close-repo-fixture');
const { buildTranscriptDir } = require('./lifecycle-transcripts');

/** The home directory before any scratch swap: the scratch base never nests under a scratch home. */
const REAL_HOME = os.homedir();
const SCRATCH_BASE = path.join(REAL_HOME, '.omp', 'lifecycle-e2e');
const PHASES = ['Plan', 'Implement', 'Test', 'Verification'];
const DEFAULT_NOW = Math.floor(Date.UTC(2026, 2, 14, 12, 0, 0) / 1000);

function realOrSelf(p) {
  try { return fs.realpathSync(p); } catch { return p; }
}

/** Throws when `dir` is, or is under, the OS temp directory (wiped on reboot; never used for scratch). */
function assertNotTemp(dir) {
  const abs = path.resolve(dir);
  for (const tmp of new Set([os.tmpdir(), realOrSelf(os.tmpdir()), '/tmp', '/private/tmp'])) {
    const rel = path.relative(tmp, abs);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
      throw new Error(`lifecycle-e2e: refusing a scratch path under the OS temp directory: ${abs}`);
    }
  }
  return abs;
}

/**
 * Run `fn(scratchHome)` with `HOME` pointing at a fresh scratch directory under `~/.omp/lifecycle-e2e/`.
 * `HOME` is restored and the directory removed even when `fn` throws or rejects. `opts.base` can name
 * another base directory (a path under the OS temp directory is refused).
 * @param {(home: string) => any} fn
 * @param {{base?: string}} [opts]
 */
function withScratchHome(fn, opts = {}) {
  const base = assertNotTemp(opts.base || SCRATCH_BASE);
  fs.mkdirSync(base, { recursive: true });
  const home = fs.mkdtempSync(path.join(base, 'home-'));
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  // Under jest, process.env is a copy that the native os.homedir() never sees, so the lookup is swapped too.
  const savedHomedir = os.homedir;
  const restore = () => {
    os.homedir = savedHomedir;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  };
  let out;
  try {
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    os.homedir = () => home;
    out = fn(home);
  } catch (e) {
    restore();
    throw e;
  }
  if (out && typeof out.then === 'function') return out.then(v => { restore(); return v; }, e => { restore(); throw e; });
  restore();
  return out;
}

/** Claude Code's session directory for a project root, under the current `HOME`. */
function sessionDirFor(root) {
  return path.join(os.homedir(), '.claude', 'projects', path.resolve(root).replace(/[^A-Za-z0-9]/g, '-'));
}

const toIso = t => new Date(t);

/**
 * Write phase marks with the real `mark` function. `spans` is `[{phase, start, end, ref?}]`, start and end
 * as epoch milliseconds or ISO strings. Marks are appended in span order, start then end.
 */
function writeMarks(root, tag, spans) {
  const written = [];
  for (const sp of spans) {
    for (const event of ['start', 'end']) {
      const at = toIso(event === 'start' ? sp.start : sp.end);
      const r = mark({ tag, root, phase: sp.phase, event, ...(sp.ref ? { ref: sp.ref } : {}) }, { now: () => at });
      if (!r.ok) throw new Error(`writeMarks: ${r.code}: ${r.message}`);
      written.push(r.entry);
    }
  }
  return written;
}

/** Build transcripts in the session directory for `root`, under the current (scratch) `HOME`. */
function writeTranscripts(root, opts) {
  return buildTranscriptDir({ ...opts, dir: sessionDirFor(root) });
}

function git(fx, args) {
  return execFileSync('git', args, { cwd: fx.root, env: fx.env, encoding: 'utf8' }).trim();
}

/** A close repo with every build bead closed and a recorded completion review, so `implement close` is COMPLETE. */
function readyCloseRepo(opts) {
  const fx = closeRepo(opts);
  for (const issue of fx.tracker.issues()) if (issue.type !== 'epic') fx.tracker.setStatus(issue.id, 'closed');
  const sha = git(fx, ['rev-parse', 'HEAD']);
  const tree = git(fx, ['rev-parse', 'HEAD^{tree}']);
  const prId = `${fx.slug}-completion`;
  const status = deriveStatus({
    baseSha: sha,
    coverage: { gaps: [], status: 'complete' },
    findingCounts: { actionable: 0, awaitingDecision: 0, deferred: 0, total: 0 },
    headSha: sha,
    headTreeSha: tree,
    remotePhase: 'REMOTE_REVIEW_COMPLETE',
    reviewedHeadSha: sha,
    reviewedTreeSha: tree,
    roundsUsed: 0,
    tests: { command: 'npm test', exitCode: 0, passed: true },
  });
  const w = writeState(statePath(prId, fx.root), { ...status, headSha: sha, prId }, { cwd: fx.root });
  if (!w.ok) throw new Error(`readyCloseRepo: cannot record the review: ${JSON.stringify(w)}`);
  return fx;
}

/**
 * Run `implement close` through `main()` with the real registry, then read the report from disk.
 * @returns {{result: object, reportPath: string, exists: boolean, text: string|null}}
 */
function closeAndRead(fx, { args = [], now = DEFAULT_NOW, tag = TAG } = {}) {
  const ctx = makeCtx({ cwd: fx.root, env: fx.env, now });
  const result = runMain(['--run-id', 'r1', '--non-interactive', 'implement', 'close', fx.trdPath, ...args], ctx);
  const reportPath = path.join(fx.root, 'docs', 'reports', `${tag}-lifecycle-report.md`);
  const exists = fs.existsSync(reportPath);
  return { result, reportPath, exists, text: exists ? fs.readFileSync(reportPath, 'utf8') : null };
}

const NUM = String.raw`(-?\d+(?:\.\d+)?)`;

/** `120 s (2m)` -> {value: 120, unit: 's'}; `unknown` -> {value: null, unit: 's'}. */
function bodySeconds(line) {
  const m = new RegExp(String.raw`^- [A-Za-z ]+: ${NUM} s\b`).exec(line);
  return { value: m ? Number(m[1]) : null, unit: 's' };
}

/** `0.12 USD (measured)` -> {value: 0.12, unit: 'USD'}; `unknown (...)` -> {value: null, unit: 'USD'}. */
function bodyCost(line) {
  const m = new RegExp(String.raw`^- [A-Za-z ]+: ${NUM} USD\b`).exec(line);
  return { value: m ? Number(m[1]) : null, unit: 'USD' };
}

function sectionLines(text) {
  const sections = {};
  let current = null;
  for (const line of text.split('\n')) {
    const h = /^## (.+)$/.exec(line);
    if (h) { current = h[1]; sections[current] = []; continue; }
    if (current) sections[current].push(line);
  }
  return sections;
}

const pickLine = (lines, label) => (lines || []).find(l => l.startsWith(`- ${label}:`)) || '';

/**
 * Parse a report into the figures of its machine-readable block (`block`) and the same figures read
 * from its readable body (`body`). Seconds and USD carry their unit; `null` means "unknown".
 */
function readReportFigures(text) {
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!fm) throw new Error('readReportFigures: no machine-readable block');
  const data = yaml.load(fm[1]);
  const sec = v => ({ value: typeof v === 'number' ? v : null, unit: 's' });
  const usd = c => ({ value: c && typeof c.usd === 'number' ? c.usd : null, unit: 'USD' });
  const block = { phases: {}, totals: {}, unattributed: {} };
  for (const p of data.phases) {
    block.phases[p.phase] = { elapsed: sec(p.elapsedSec), active: sec(p.activeSec), cost: usd(p.cost), usageRecords: p.usageRecords };
  }
  block.totals = { elapsed: sec(data.totals.elapsedSec), active: sec(data.totals.activeSec), cost: usd(data.totals.cost), excludesUnattributed: data.totals.cost.excludesUnattributed };
  block.unattributed = { records: data.unattributed.records, cost: usd(data.unattributed.cost) };
  block.usage = data.usage;

  const sections = sectionLines(text);
  const body = { phases: {}, totals: {}, unattributed: {} };
  for (const phase of PHASES) {
    const s = sections[phase];
    if (!s) continue;
    body.phases[phase] = {
      elapsed: bodySeconds(pickLine(s, 'Elapsed')),
      active: bodySeconds(pickLine(s, 'Active')),
      cost: bodyCost(pickLine(s, 'Cost')),
      usageRecords: Number((/(\d+)\s*$/.exec(pickLine(s, 'Usage records')) || [])[1]),
    };
  }
  const t = sections.Totals || [];
  body.totals = {
    elapsed: bodySeconds(pickLine(t, 'Elapsed')),
    active: bodySeconds(pickLine(t, 'Active')),
    cost: bodyCost(pickLine(t, 'Cost')),
    excludesUnattributed: /: yes$/.test(pickLine(t, 'Cost excludes unattributed usage')),
  };
  const u = sections['Unattributed usage'] || [];
  body.unattributed = {
    records: Number((/(\d+)\s*$/.exec(pickLine(u, 'Records')) || [])[1]),
    cost: bodyCost(pickLine(u, 'Cost')),
  };
  return { block, body, frontmatter: data };
}

module.exports = {
  DEFAULT_NOW,
  PHASES,
  REAL_HOME,
  SCRATCH_BASE,
  closeAndRead,
  readReportFigures,
  readyCloseRepo,
  sessionDirFor,
  withScratchHome,
  writeMarks,
  writeTranscripts,
};
