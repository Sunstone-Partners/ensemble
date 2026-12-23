#!/usr/bin/env node
'use strict';

/**
 * lifecycle-report-cli.js -- CLI over the lifecycle time and cost report.
 *
 * Usage: node lifecycle-report-cli.js generate --prd <path> --trd <path> [--root <dir>] [--session-dir <dir>]
 *          `generate` builds and writes <root>/docs/reports/<tag>-lifecycle-report.md and prints
 *          {ok:true, reportPath, unknownPhases} or {ok:false, code, message}; exit 0 / 1, never throws.
 *        node lifecycle-report-cli.js mark --tag <tag> --phase <Plan|Implement|Test|Verification>
 *          --event <start|end> [--ref <id>] [--root <dir>]
 *
 * `mark` appends one JSON line {phase,event,ref,ts} to
 * <root>/.ensemble/state/lifecycle/<tag>.jsonl. Output is exactly one JSON object per
 * call: {ok:true, ledgerPath, entry} or {ok:false, code, message}. It never throws and
 * writes nothing when any input is invalid.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const lr = require('./lifecycle-report');
const us = require('./lifecycle-usage-sources');

// The whole command is bounded (10 s for an ordinary pair): each run lookup is capped well below that.
const RUN_LOOKUP_TIMEOUT_MS = 3000;

function readLedger(ledgerPath) {
  let text;
  try { text = fs.readFileSync(ledgerPath, 'utf8'); } catch (e) { return []; }
  const entries = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o && typeof o === 'object') entries.push(o);
    } catch (e) { /* a torn ledger line is skipped */ }
  }
  return entries;
}

/** Claude Code's project session directory for a root: ~/.claude/projects/<root with non-alphanumerics as '-'>. */
function defaultSessionDir(root) {
  return path.join(os.homedir(), '.claude', 'projects', path.resolve(root).replace(/[^A-Za-z0-9]/g, '-'));
}

function generate(args, deps = {}) {
  const a = args || {};
  const now = deps.now || (() => new Date());
  if (typeof a.prd !== 'string' || !a.prd || typeof a.trd !== 'string' || !a.trd) {
    return { ok: false, code: 'INVALID_INPUT', message: 'generate requires --prd <path> and --trd <path>' };
  }
  for (const [name, p] of [['PRD', a.prd], ['TRD', a.trd]]) {
    const v = lr.validatePathArg(name, p);
    if (!v.ok) return v;
  }
  const root = a.root || process.cwd();
  const abs = p => path.resolve(root, p);
  for (const [name, p] of [['PRD', a.prd], ['TRD', a.trd]]) {
    try {
      if (!fs.statSync(abs(p)).isFile()) throw new Error('not a file');
    } catch (e) {
      return { ok: false, code: 'FILE_NOT_FOUND', message: `${name} file not found: ${p}` };
    }
  }
  const tag = lr.deriveTag(a.prd, a.trd);
  if (!tag.ok) return tag;
  const ledger = lr.ledgerPathFor(root, tag.tag);
  if (!ledger.ok) return ledger;
  const prices = us.loadPriceList({ root });
  if (!prices.ok) return prices;
  const definitions = lr.readPhaseDefinitions();
  if (!definitions.ok) return definitions;
  const usage = us.readUsage({ runtime: a.runtime || 'claude', sessionDir: a['session-dir'] || defaultSessionDir(root) });
  const runReader = deps.runReader || lr.makeRunIndexReader(root, deps.exec, RUN_LOOKUP_TIMEOUT_MS);
  const report = lr.buildPhaseReport({
    entries: readLedger(ledger.ledgerPath),
    pair: { prdPath: a.prd, trdPath: a.trd },
    runReader,
    usage,
    priceList: prices,
  });
  const content = lr.renderReport({ tag: tag.tag, pair: { prdPath: a.prd, trdPath: a.trd }, generatedAt: now(), priceListDate: prices.date, report, definitions });
  const w = lr.writeReport(root, tag.tag, content);
  if (!w.ok) return w;
  return { ok: true, reportPath: w.reportPath, unknownPhases: report.phases.filter(p => p.elapsedSec === lr.UNKNOWN).map(p => p.phase) };
}

function mark(args, deps = {}) {
  const now = deps.now || (() => new Date());
  const a = args || {};
  const t = lr.validateTag(a.tag);
  if (!t.ok) return t;
  const m = lr.validateMark(a);
  if (!m.ok) return m;
  const root = a.root || process.cwd();
  const p = lr.ledgerPathFor(root, t.tag);
  if (!p.ok) return p;
  const entry = { phase: m.phase, event: m.event, ref: m.ref === undefined ? null : m.ref, ts: now().toISOString() };
  try {
    const realRoot = fs.realpathSync(path.resolve(root));
    // Check the deepest existing ancestor BEFORE creating anything, so a symlinked .ensemble cannot send the ledger outside the root.
    let anc = p.ledgerDir;
    while (!fs.existsSync(anc)) anc = path.dirname(anc);
    const realAnc = fs.realpathSync(anc);
    if (realAnc !== realRoot && !realAnc.startsWith(realRoot + path.sep)) return { ok: false, code: 'PATH_ESCAPE', message: 'ledger directory resolves outside the project root' };
    fs.mkdirSync(p.ledgerDir, { recursive: true });
    if (fs.realpathSync(p.ledgerDir) !== path.join(realRoot, '.ensemble', 'state', 'lifecycle')) return { ok: false, code: 'PATH_ESCAPE', message: 'ledger directory resolves outside the project root' };
    try {
      if (fs.lstatSync(p.ledgerPath).isSymbolicLink()) return { ok: false, code: 'PATH_ESCAPE', message: 'ledger path is a symbolic link' };
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    fs.appendFileSync(p.ledgerPath, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch (e) {
    return { ok: false, code: 'LEDGER_UNWRITABLE', message: `cannot append to the lifecycle ledger: ${e.code || e.message}` };
  }
  return { ok: true, ledgerPath: p.ledgerPath, entry };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (k.startsWith('--') && i + 1 < argv.length && !argv[i + 1].startsWith('--')) { out[k.slice(2)] = argv[i + 1]; i += 1; }
  }
  return out;
}

function run(argv, deps = {}) {
  const [cmd, ...rest] = argv;
  if (cmd === 'mark') return mark(parseArgs(rest), deps);
  if (cmd === 'generate') return generate(parseArgs(rest), deps);
  return { ok: false, code: 'INVALID_INPUT', message: 'unknown subcommand; expected: mark | generate' };
}

function main(argv = process.argv.slice(2), deps = {}) {
  let result;
  try {
    result = run(argv, deps);
  } catch (e) {
    result = { ok: false, code: 'INTERNAL', message: String(e && e.message) };
  }
  try {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (e) { /* a closed stdout must not turn into a throw; the exit code still reports the result */ }
  return result && result.ok ? 0 : 1;
}

module.exports = { mark, generate, run, main };

if (require.main === module) {
  process.exit(main());
}
