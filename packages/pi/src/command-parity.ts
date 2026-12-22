/**
 * Parity model between Claude Code commands and Pi prompts.
 *
 * Claude offers `/ensemble:<cmd>` for every non-hidden command YAML under
 * packages/<pkg>/commands/ (mirror packages excluded). Pi spells the same
 * command `/ensemble-<cmd>`, one `prompts/ensemble-<cmd>.md` per command, in
 * ensemble-pi (packages/pi) or in a self-contained package. Hidden commands
 * live under prompts/_hidden/ and are excluded from both sides.
 *
 * Both sets are returned as sorted bare command names (no `ensemble:` or
 * `ensemble-` prefix) so they compare directly.
 *
 * @module ensemble-pi/command-parity
 */

import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { MIRROR_PACKAGES, SELF_CONTAINED_PI_PACKAGES } from './self-contained-packages';

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function dirsOf(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

function filesOf(dir: string, ext: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(ext))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/** Bare names of every non-hidden Claude command; mirror packages are never sources. */
export function claudeCommandSet(sourceRoot: string): string[] {
  const packagesDir = path.join(sourceRoot, 'packages');
  const names = new Set<string>();
  for (const pkg of dirsOf(packagesDir)) {
    if (has(MIRROR_PACKAGES, pkg)) continue;
    const commandsDir = path.join(packagesDir, pkg, 'commands');
    for (const file of filesOf(commandsDir, '.yaml')) {
      const raw = yaml.load(fs.readFileSync(path.join(commandsDir, file), 'utf-8')) as
        | { metadata?: { name?: unknown; visibility?: unknown } }
        | undefined;
      const name = raw?.metadata?.name;
      if (typeof name !== 'string' || name === '') continue;
      if (raw?.metadata?.visibility === 'hidden') continue;
      names.add(name.replace(/^ensemble:/, ''));
    }
  }
  return [...names].sort();
}

/**
 * Bare names of every Pi prompt in the command list: ensemble-pi's own
 * prompts/*.md plus those of each self-contained package. Non-recursive, as
 * Pi's scan is, so prompts/_hidden/ is never counted.
 */
export function piPromptSet(sourceRoot: string): string[] {
  const packagesDir = path.join(sourceRoot, 'packages');
  const promptDirs = [path.join(packagesDir, 'pi', 'prompts')];
  for (const pkg of Object.keys(SELF_CONTAINED_PI_PACKAGES)) {
    promptDirs.push(path.join(packagesDir, pkg, 'prompts'));
  }
  const names = new Set<string>();
  for (const dir of promptDirs) {
    for (const file of filesOf(dir, '.md')) {
      if (!file.startsWith('ensemble-')) continue;
      names.add(file.slice('ensemble-'.length, -'.md'.length));
    }
  }
  return [...names].sort();
}

export interface ParityReport {
  /** Claude commands with no Pi prompt. */
  missingInPi: string[];
  /** Pi prompts in the list with no non-hidden Claude command. */
  extraInPi: string[];
}

export function checkParity(sourceRoot: string): ParityReport {
  const claude = new Set(claudeCommandSet(sourceRoot));
  const pi = new Set(piPromptSet(sourceRoot));
  return {
    missingInPi: [...claude].filter((n) => !pi.has(n)).sort(),
    extraInPi: [...pi].filter((n) => !claude.has(n)).sort(),
  };
}
