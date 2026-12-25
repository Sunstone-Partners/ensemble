'use strict';
// Old-copy detection (TRD-025, REQ-008, REQ-002). An `ensemble-guards` older than the acceptance
// release still runs an unaccepted Definition-of-Done command. `ensemble-full` therefore blocks new
// prompts while such a copy applies to this project, is enabled, and the project configures a gate
// command. Without a gate command it only warns. Claude Code's installed-plugins record is not a
// documented contract, so anything unreadable degrades to a warning, never a block.
const fs = require('fs');
const os = require('os');
const path = require('path');

const ACCEPTANCE_RELEASE = '5.3.0';
const PLUGIN_NAME = 'ensemble-guards';

function configDir(env) {
  return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

function realOr(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

// -> {value} | {missing:true} | {error:true}
function readJson(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return e && e.code === 'ENOENT' ? { missing: true } : { error: true }; }
  try { return { value: JSON.parse(text) }; } catch { return { error: true }; }
}

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v == null ? '' : v));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** True/false when `version` is older than the acceptance release; null when it cannot be told. */
function isOlder(version, release = ACCEPTANCE_RELEASE) {
  const a = parseVersion(version);
  const b = parseVersion(release);
  if (!a || !b) return null;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

/** enabledPlugins merged user < project < local; the later layer wins. -> {enabled:Set, unreadable} */
function enabledKeys(projectDir, env) {
  const files = [
    path.join(configDir(env), 'settings.json'),
    path.join(projectDir, '.claude', 'settings.json'),
    path.join(projectDir, '.claude', 'settings.local.json'),
  ];
  const state = new Map();
  let unreadable = false;
  for (const f of files) {
    const r = readJson(f);
    if (r.error) { unreadable = true; continue; }
    if (r.missing) continue;
    const ep = r.value && typeof r.value === 'object' ? r.value.enabledPlugins : null;
    if (ep && typeof ep === 'object' && !Array.isArray(ep)) for (const [k, v] of Object.entries(ep)) state.set(k, v === true);
  }
  return { enabled: new Set([...state].filter(([, v]) => v).map(([k]) => k)), unreadable };
}

/**
 * Find enabled `ensemble-guards` installs older than the acceptance release that apply to this project.
 * -> {old: [{key, scope, version}], unreadable: boolean}
 */
function findOldCopies(projectDir, env = process.env) {
  const reg = readJson(path.join(configDir(env), 'plugins', 'installed_plugins.json'));
  if (reg.missing) return { old: [], unreadable: false };
  const plugins = reg.value && typeof reg.value === 'object' ? reg.value.plugins : null;
  if (reg.error || !plugins || typeof plugins !== 'object' || Array.isArray(plugins)) return { old: [], unreadable: true };
  const guardKeys = Object.keys(plugins).filter(k => k === PLUGIN_NAME || k.startsWith(`${PLUGIN_NAME}@`));
  if (guardKeys.length === 0) return { old: [], unreadable: false };
  const { enabled, unreadable: settingsBad } = enabledKeys(projectDir, env);
  const here = realOr(projectDir);
  let unreadable = settingsBad;
  const old = [];
  for (const key of guardKeys) {
    if (!enabled.has(key)) continue;
    const entries = Array.isArray(plugins[key]) ? plugins[key] : null;
    if (!entries) { unreadable = true; continue; }
    for (const e of entries) {
      if (!e || typeof e !== 'object') { unreadable = true; continue; }
      const scope = typeof e.scope === 'string' ? e.scope : 'user';
      if (scope !== 'user' && !(typeof e.projectPath === 'string' && realOr(e.projectPath) === here)) continue;
      const older = isOlder(e.version);
      if (older === null) unreadable = true;
      else if (older) old.push({ key, scope, version: String(e.version) });
    }
  }
  return { old, unreadable };
}

/** Does the project configure a gate command that an old guards copy would run? */
function hasGateCommand(cfg, env = process.env) {
  if (env.ENSEMBLE_GUARDS === '0') return false;
  const dod = cfg && cfg.dod;
  if (!dod || typeof dod.command !== 'string' || !dod.command.trim()) return false;
  return !(Array.isArray(cfg.disable) && cfg.disable.includes('dod'));
}

const names = (old) => old.map(o => `${o.key} ${o.version}`).join(', ');

/**
 * Decide for one hook event. -> {action:'block'|'warn'|'none', message?}
 * UserPromptSubmit blocks (old copy + gate) or warns (unreadable record); SessionStart warns once
 * when an old copy is enabled and there is no gate command.
 */
function evaluate(event, projectDir, cfg, env = process.env) {
  const found = findOldCopies(projectDir, env);
  const gate = hasGateCommand(cfg, env);
  if (event === 'UserPromptSubmit') {
    if (found.old.length && gate) {
      return {
        action: 'block',
        message: `ensemble: an old ensemble-guards (${names(found.old)}, older than ${ACCEPTANCE_RELEASE}) is enabled and this project configures a Definition-of-Done command in .ensemble/guards.json. The old copy would run that command without your acceptance. Update it (/plugin update ${PLUGIN_NAME}) or remove it (/plugin uninstall ${PLUGIN_NAME}), then submit your prompt again.`,
      };
    }
    if (!found.old.length && found.unreadable) {
      return { action: 'warn', message: 'ensemble: could not read Claude Code\'s installed-plugins record, so an old ensemble-guards copy could not be ruled out. Continuing.' };
    }
    return { action: 'none' };
  }
  if (event === 'SessionStart' && found.old.length && !gate) {
    return {
      action: 'warn',
      message: `ensemble: an old ensemble-guards (${names(found.old)}) is enabled. Update it (/plugin update ${PLUGIN_NAME}) or remove it; ensemble-full already bundles the guards.`,
    };
  }
  return { action: 'none' };
}

module.exports = { ACCEPTANCE_RELEASE, isOlder, findOldCopies, hasGateCommand, evaluate };
