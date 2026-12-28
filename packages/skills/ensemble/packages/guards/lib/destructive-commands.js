'use strict';
// destructive-commands: one parsed command (words from lib/shell.js) that destroys work or data.
// Pure pattern rules over the words; no command is run. Returns a reason string or null.
// Any internal error means "allowed".
const os = require('os');
const path = require('path');
const fs = require('fs');

const SQL_CLIENTS = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'sqlcmd', 'duckdb', 'clickhouse-client', 'cockroach', 'pgcli', 'mycli', 'usql']);
const SQL_DESTRUCTIVE = /\b(?:drop\s+(?:table|database|schema|index|view|column|materialized|type|sequence|trigger)\b|truncate\b(?:\s+table)?\s+\S)/i;

// realpath of the deepest existing ancestor + the remainder, so /tmp/new resolves like /tmp does.
function realOr(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch { /* go up */ }
    const up = path.dirname(cur);
    if (up === cur) return path.resolve(p);
    rest.push(path.basename(cur));
    cur = up;
  }
}

function inside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function tmpRoots() { return ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders', os.tmpdir()].map(realOr); }

// rm -r/-R/--recursive with a target outside the project (git worktree) root.
function rmOutside(w, dir, root) {
  const args = w.slice(1);
  let recursive = false;
  const targets = [];
  let end = false;
  args.forEach((a, i) => {
    if (!end && a === '--') { end = true; return; }
    if (!end && a.startsWith('--')) { if (a === '--recursive') recursive = true; return; }
    if (!end && /^-[A-Za-z]+$/.test(a)) { if (/[rR]/.test(a)) recursive = true; return; }
    targets.push([a, (w.exp || [])[i + 1]]);
  });
  if (!recursive) return null;
  const home = os.homedir();
  const base = realOr(root || dir);
  for (const [t, expanded] of targets) {
    let p = t;
    if (/^(?:\$HOME|\$\{HOME\})(?:\/|$)/.test(p)) p = home + p.replace(/^\$\{?HOME\}?/, '');
    else if (expanded) continue; // unknown expansion: cannot be resolved, fail open
    if (p === '~' || p.startsWith('~/')) p = home + p.slice(1);
    const abs = path.resolve(dir, p.replace(/\/\*+$/, '') || '/');
    const real = realOr(abs);
    if (inside(base, real) || tmpRoots().some((r) => inside(r, real))) continue;
    return `\`rm -r\` on "${t}", which is outside the project/worktree (${base}). Delete only paths inside the worktree (or a temp directory).`;
  }
  return null;
}

function gitReason(sub, args) {
  const has = (...f) => args.some((a) => f.includes(a));
  if (sub === 'reset' && has('--hard')) return '`git reset --hard` discards uncommitted work. Commit or stash first, or use `git restore <file>` for one file.';
  if (sub === 'clean') {
    const short = args.filter((a) => /^-[A-Za-z]+$/.test(a)).join('');
    const dry = has('--dry-run') || /n/.test(short);
    const force = has('--force') || /f/.test(short);
    if (force && !dry) return '`git clean -f` permanently deletes untracked files. Preview with `git clean -n`, then delete only the files you mean with `rm`.';
  }
  if (sub === 'checkout' || sub === 'restore') {
    const dd = args.indexOf('--');
    const specs = dd >= 0 ? args.slice(dd + 1) : args.filter((a) => !a.startsWith('-'));
    const wholeTree = specs.length > 0 && specs.every((s) => s === '.' || s === ':/' || s === './') &&
      (dd < 0 || args.slice(0, dd).every((a) => a.startsWith('-') || a === 'HEAD')); // `checkout <branch> -- .` copies another tree
    const stagedOnly = sub === 'restore' && (has('--staged') || has('-S')) && !has('--worktree', '-W');
    if (wholeTree && !stagedOnly && (sub === 'restore' || dd >= 0 || args.filter((a) => !a.startsWith('-')).length === 1)) {
      return `\`git ${sub} ${dd >= 0 ? '-- ' : ''}.\` throws away every uncommitted change in the tree. Restore the specific files you mean.`;
    }
  }
  return null;
}

// cmds: every parsed command of the call, so the SQL fed to a client through a pipe (`echo "drop table x" | psql`) is read from
// its own pipeline and not from an unrelated part of the command line. raw: the whole text, used only when the client reads a heredoc.
function sqlTextFor(w, cmds, raw) {
  if (w.some((x) => /^<<(?!<)/.test(x))) return raw; // heredoc body is not among the words
  const same = Array.isArray(cmds) && w.segKey ? cmds.filter((c) => c.segKey === w.segKey) : [w];
  return same.map((c) => c.join(' ')).join(' ');
}

function checkDestructiveWords(w, dir, root, raw, cmds) {
  try {
    const base = w[0].split('/').pop();
    if (base === 'rm') return rmOutside(w, dir, root);
    if (base === 'git') return null; // handled by checkDestructiveGit (needs parsed global options)
    if (w.some((x) => SQL_CLIENTS.has(x.split('/').pop())) && SQL_DESTRUCTIVE.test(sqlTextFor(w, cmds, raw))) {
      return 'destructive SQL (DROP / TRUNCATE) sent to a database client. Run it yourself after confirming the target, or use a migration.';
    }
    return null;
  } catch { return null; }
}

function checkDestructiveGit(sub, args) {
  try { return gitReason(sub, args); } catch { return null; }
}

module.exports = { checkDestructiveWords, checkDestructiveGit };
