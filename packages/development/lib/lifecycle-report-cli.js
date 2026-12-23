#!/usr/bin/env node
'use strict';

/**
 * lifecycle-report-cli.js -- CLI over the lifecycle time and cost report.
 *
 * Usage: node lifecycle-report-cli.js mark --tag <tag> --phase <Plan|Implement|Test|Verification>
 *          --event <start|end> [--ref <id>] [--root <dir>]
 *
 * `mark` appends one JSON line {phase,event,ref,ts} to
 * <root>/.ensemble/state/lifecycle/<tag>.jsonl. Output is exactly one JSON object per
 * call: {ok:true, ledgerPath, entry} or {ok:false, code, message}. It never throws and
 * writes nothing when any input is invalid.
 */

const fs = require('fs');
const lr = require('./lifecycle-report');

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
    fs.mkdirSync(p.ledgerDir, { recursive: true });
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
  return { ok: false, code: 'INVALID_INPUT', message: 'unknown subcommand; expected: mark' };
}

function main(argv = process.argv.slice(2), deps = {}) {
  let result;
  try {
    result = run(argv, deps);
  } catch (e) {
    result = { ok: false, code: 'INTERNAL', message: String(e && e.message) };
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return result.ok ? 0 : 1;
}

module.exports = { mark, run, main };

if (require.main === module) {
  process.exit(main());
}
