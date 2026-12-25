'use strict';

/**
 * TRD-006 (TRD-2026-4550f62d, REQ-008, AC-008-9): which repository-configured commands the user has
 * not accepted on this machine, read from the configuration and the trust store directly.
 *
 * The engine close and report verbs use this so a run that finishes unattended says which checks
 * were NOT verified. It never reads `.ensemble/state/unverified-checks.jsonl` (a hook-written
 * file that may not exist) and never runs a command; it only asks the trust store.
 *
 * Failing to load the acceptance module or the store counts as "not verified": only a clear
 * "accepted" lets a command count as checked.
 */

const fs = require('fs');
const path = require('path');

/** The text an edit check is accepted under: its argv, space-joined. */
function checkCommandText(check) {
  return check.run.join(' ');
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_e) { return null; }
}

/** Every configured command: the definition-of-done command and each valid edit check. */
function configuredCommands(projectRoot) {
  const out = [];
  const guards = readJson(path.join(projectRoot, '.ensemble', 'guards.json'));
  const dod = guards && guards.dod;
  if (dod && typeof dod.command === 'string' && dod.command.trim()) {
    out.push({ id: 'dod', kind: 'dod', command: dod.command });
  }
  try {
    const loaded = require('../checks').loadChecks(projectRoot);
    for (const c of loaded.checks) out.push({ id: `check:${c.name}`, kind: 'check', command: checkCommandText(c) });
  } catch (_e) { /* an unreadable checks file configures nothing */ }
  return out;
}

/**
 * @param {string} projectRoot
 * @param {{options?: object}} [deps] `options` is passed to the trust store (tests point it at a temp store)
 * @returns {{id: string, kind: string, command: string, reason: 'unaccepted'|'acceptance-unavailable'}[]}
 */
function listUnverified(projectRoot, deps = {}) {
  const rows = [];
  let acceptance = null;
  try { acceptance = require('../acceptance'); } catch (_e) { acceptance = null; }
  for (const c of configuredCommands(projectRoot)) {
    if (!acceptance) { rows.push({ ...c, reason: 'acceptance-unavailable' }); continue; }
    let accepted = false;
    try { accepted = acceptance.isAccepted(projectRoot, c.id, c.command, deps.options) === true; } catch (_e) { accepted = false; }
    if (!accepted) rows.push({ ...c, reason: 'unaccepted' });
  }
  return rows;
}

/** One line per unverified check, for a result message. Empty string when there are none. */
function describeUnverified(rows) {
  if (!rows.length) return '';
  return `Not verified (not accepted on this machine, so not run): ${rows.map(r => `${r.id} \`${r.command}\``).join('; ')}.`;
}

module.exports = { checkCommandText, configuredCommands, describeUnverified, listUnverified };
