'use strict';
// sensitive-paths: Edit/Write/MultiEdit on secrets, keys, credentials, CI workflows and
// database migrations. Pure path matching: runs no command and reads no file. `deny` paths are
// blocked, `ask` paths ask the user to confirm. Any internal error means "allowed".
const path = require('path');

const DEFAULT_DENY = ['.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', '*.keystore', 'id_rsa*', 'id_ed25519*', 'id_ecdsa*', 'credentials', 'credentials.{json,yaml,yml,toml,ini,csv,xml}', '.credentials', '*.credentials'];
const DEFAULT_ASK = ['.github/workflows/**', '**/migrations/**'];
// Templates and public halves carry no secret: never matched, whatever the lists say.
const SAFE_NAME = /^\.env\.(?:[\w.-]+\.)?(?:example|sample|template|dist|defaults)$|\.pub$/i;

function globToRe(g) {
  let re = '';
  const alt = g.match(/^(.*)\.\{([^}]*)\}$/); // trailing `.{a,b}` alternation only
  if (alt) return new RegExp(`^${globToRe(alt[1]).source.slice(1, -1)}\\.(?:${alt[2].split(',').map((x) => x.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('|')})$`, 'i');
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      if (g[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

function lists(cfg) {
  const c = cfg && cfg.sensitivePaths;
  const strs = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x) : null);
  const deny = strs(Array.isArray(c) ? c : c && c.deny);
  const ask = strs(c && !Array.isArray(c) ? c.ask : null);
  return { deny: deny || DEFAULT_DENY, ask: ask || DEFAULT_ASK };
}

function matches(patterns, rel, base) {
  return patterns.some((p) => (p.includes('/') ? rel !== null && globToRe(p.replace(/^\.\//, '')).test(rel) : globToRe(p).test(base)));
}

// Returns {file, level: 'deny'|'ask', pattern} for a sensitive target, else null.
function checkSensitivePath(toolInput, cfg, root, cwd) {
  try {
    if (!toolInput || typeof toolInput !== 'object' || typeof toolInput.file_path !== 'string' || !toolInput.file_path) return null;
    const file = path.resolve(typeof cwd === 'string' && cwd ? cwd : process.cwd(), toolInput.file_path);
    const base = path.basename(file);
    if (SAFE_NAME.test(base)) return null;
    const r = path.relative(path.resolve(root || cwd || process.cwd()), file);
    const rel = r && !r.startsWith('..') && !path.isAbsolute(r) ? r.split(path.sep).join('/') : null; // null: outside the project
    const { deny, ask } = lists(cfg);
    const d = deny.find((p) => matches([p], rel, base));
    if (d) return { file, level: 'deny', pattern: d };
    const a = ask.find((p) => matches([p], rel, base));
    return a ? { file, level: 'ask', pattern: a } : null;
  } catch { return null; }
}

module.exports = { checkSensitivePath, DEFAULT_DENY, DEFAULT_ASK };
