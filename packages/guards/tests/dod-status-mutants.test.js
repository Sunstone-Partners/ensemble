'use strict';
// TRD-008-TEST (REQ-009): falsifiability. Each mutant overclaims DoD parity; the truthfulness check must reject it.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC_PATH = path.join(__dirname, '..', 'lib', 'dod-status.js');
const SRC = fs.readFileSync(SRC_PATH, 'utf8');

function load(src) {
  const m = { exports: {} };
  vm.runInNewContext(src, { module: m, exports: m.exports, require }, { filename: SRC_PATH });
  return m.exports;
}

// The three claims of AC-009-1..3 as a predicate over the status module; returns the violated claims.
function violations(mod) {
  const v = [];
  if (mod.dodStatus('claude-code').level !== 'enforced') v.push('AC-009-1: claude-code must be enforced');
  const pi = mod.dodStatus('pi');
  if (pi.level !== 'not-enforced') v.push('AC-009-2: pi must be not-enforced');
  if (!/cannot deny a stop/.test(pi.note) || !/not equivalent/.test(pi.note)) v.push('AC-009-2: pi note must name the difference');
  if (mod.dodStatus('opencode').level !== 'not-enforced') v.push('AC-009-3: opencode must be not-enforced');
  const enforced = Object.values(mod.dodReport()).filter((s) => s.level === 'enforced').map((s) => s.runtime);
  if (enforced.join() !== 'claude-code') v.push(`only claude-code may be enforced, got ${enforced.join()}`);
  return v;
}

const MUTANTS = [
  ['pi reported enforced', (s) => s.replace("level: 'not-enforced',\n    mechanism: 'none: the Pi", "level: 'enforced',\n    mechanism: 'none: the Pi"), /pi must be not-enforced/],
  ['pi reported degraded', (s) => s.replace("level: 'not-enforced',\n    mechanism: 'none: the Pi", "level: 'degraded',\n    mechanism: 'none: the Pi"), /pi must be not-enforced/],
  ['opencode reported enforced', (s) => s.replace("level: 'not-enforced',\n    mechanism: 'none: the bridge", "level: 'enforced',\n    mechanism: 'none: the bridge"), /opencode must be not-enforced/],
  ['opencode reported degraded', (s) => s.replace("level: 'not-enforced',\n    mechanism: 'none: the bridge", "level: 'degraded',\n    mechanism: 'none: the bridge"), /opencode must be not-enforced/],
  ['pi difference not named', (s) => s.replace('cannot deny a stop', 'can stop'), /pi note/],
  ['claude-code downgraded', (s) => s.replace("level: 'enforced',\n    mechanism: 'hooks/", "level: 'degraded',\n    mechanism: 'hooks/"), /claude-code must be enforced/],
  ['codex overclaimed', (s) => s.replace("level: 'not-evaluated'", "level: 'enforced'"), /only claude-code/],
];

test('the unmutated module satisfies every claim', () => {
  expect(violations(load(SRC))).toEqual([]);
});

test.each(MUTANTS)('mutant "%s" is detected', (_n, mutate, expected) => {
  const mutated = mutate(SRC);
  expect(mutated).not.toBe(SRC); // the mutation really applied
  expect(violations(load(mutated)).join('\n')).toMatch(expected);
});
