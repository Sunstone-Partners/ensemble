'use strict';

/**
 * Issue #828, round 5 (PR #823 head dac2e74c): `DATA_COMMANDS` listed `git` as a command whose arguments are only data, so
 * `git rebase -x "npm test" main` was "proven irrelevant" and `equivalenceProblems` returned [] for any configured command.
 * "Proven irrelevant" was proven by a LIST of commands that cannot run their arguments, and a list of that kind is as
 * incomplete as a list of flags.
 *
 * This file is the audit of that list, command by command. A command may stay in DATA_COMMANDS only if it cannot execute text
 * taken from its arguments under any option and cannot store the text where a later line runs it. The table below says, for
 * every command that was in the list at dac2e74c and for the commands a reviewer named, whether it stays and why. The source
 * list is read from the file and must equal KEPT exactly, so an entry cannot be added without a row here.
 */

const fs = require('fs');
const path = require('path');
const { findUnmirroredSteps } = require('../lib/local-ci-runner');

function reasonsFor(workflowRun, localCmd) {
  return findUnmirroredSteps({
    workflows: [{ file: 'w.yml', doc: { jobs: { j: { steps: [{ name: 'Step', run: workflowRun }] } } } }],
    approvalSet: { workflows: [{ file: 'w.yml', jobs: [{ id: 'j' }] }] },
    runnable: [{ name: 'local', cmd: localCmd }],
    equivalents: [{ workflowStep: 'Step', runs: 'local' }],
  }).map((u) => u.reason);
}

// KEPT: cannot run argument text under any option (coreutils / shell builtins that only print, test, read or wait), and the
// step has to be a plain command with no pipe to a shell, no redirect into a file (those are checked separately).
const KEPT = {
  echo: ['echo npm', 'prints'],
  printf: ['printf "%s" npm', 'prints; the format is not executed'],
  cat: ['cat npm.md', 'reads files; no exec option'],
  which: ['which npm', 'looks a name up'],
  type: ['type npm', 'looks a name up'],
  ls: ['ls npm', 'lists'],
  cd: ['cd npm', 'changes directory'],
  mkdir: ['mkdir npm', 'creates a directory'],
  test: ['test -d npm', 'tests a path'],
  '[': ['[ -d npm ]', 'tests a path'],
  true: ['true npm', 'ignores its arguments'],
  false: ['false npm', 'ignores its arguments'],
  ':': [': npm', 'ignores its arguments'],
  exit: ['exit npm', 'leaves the shell'],
  sleep: ['sleep npm', 'waits'],
  head: ['head npm', 'reads files'],
  tail: ['tail npm', 'reads files'],
  wc: ['wc npm', 'counts'],
  pwd: ['pwd npm', 'prints the directory'],
};

// REMOVED: each one runs argument text, or stores or carries it to a later line. The step is `<form with npm test inside>`.
const REMOVED = {
  'git bisect run': ['git bisect run npm test', 'runs the command for each commit (man git-bisect)'],
  'git rebase -x': ['git rebase -x "npm test" main', 'runs the command after each commit (man git-rebase --exec)'],
  'git rebase --exec': ["git rebase --exec 'npm test' main", 'same'],
  'git submodule foreach': ["git submodule foreach 'npm test'", 'runs the command in each submodule'],
  'git filter-branch': ["git filter-branch --tree-filter 'npm test' HEAD", 'runs the filter in a shell for each commit'],
  'git -c alias': ["git -c alias.x='!npm test' x", 'an alias beginning with ! is a shell command'],
  'git -c core.sshCommand': ["git -c core.sshCommand='npm test' fetch origin", 'replaces the ssh program for the fetch'],
  'git commit -m': ['git commit -m "bump npm"', 'data in this one form, but the command cannot be proven data as a whole, so it is not'],
  'sort --compress-program': ['sort --compress-program=npm f', 'runs the named program on temporary files (reproduced: it ran a script)'],
  'grep --filter / --pre': ['grep --filter=npm x f', 'ugrep, installed as grep on some systems, runs the command; GNU and BSD grep do not, so grep cannot be proven'],
  tee: ['echo npm test | tee run.sh', 'writes its input to a file that a later line can run'],
  export: ['export CMD="npm test"', 'carries text in a variable to a later `$CMD`'],
  set: ['set -- npm test', 'sets the positional parameters a later `"$@"` runs (reproduced)'],
  unset: ['unset npm', 'a shell builtin, but nothing needs it to count as data and each entry is a claim to defend'],
  read: ['read npm', 'carries text in a variable to a later line'],
  cp: ['cp x npm', 'data, but removed to keep the proof list minimal'],
  mv: ['mv x npm', 'same'],
  rm: ['rm npm', 'same'],
  chmod: ['chmod +x npm', 'same'],
  touch: ['touch npm', 'same'],
  diff: ['diff npm x', 'same'],
  date: ['date npm', 'same'],
};

// NEVER LISTED (a reviewer named them): these were always "may execute their arguments"; the table proves they still are.
const NEVER_LISTED = {
  'find -exec': 'find . -exec npm test \\;',
  'find -execdir': 'find . -execdir npm test \\;',
  'find -ok': 'find . -ok npm test \\;',
  xargs: 'xargs npm test',
  env: 'env A=b npm test',
  timeout: 'timeout 60 npm test',
  nice: 'nice npm test',
  nohup: 'nohup npm test',
  watch: 'watch npm test',
  time: 'time npm test',
  sudo: 'sudo npm test',
  ssh: 'ssh host npm test',
  'docker run': 'docker run img npm test',
  'docker exec': 'docker exec c npm test',
  make: 'make -C x SHELL="npm test"',
  just: 'just --shell npm test',
  'awk system()': "awk 'BEGIN{system(\"npm test\")}'",
  'sed s///e': "sed 's/x/npm test/e' f",
  perl: "perl -e 'system(\"npm test\")'",
  'python -c': "python -c 'import os; os.system(\"npm test\")'",
  'node -e': "node -e 'require(\"child_process\").execSync(\"npm test\")'",
  'bash -c': "bash -c 'npm test'",
  'sh -c': "sh -c 'npm test'",
  eval: 'eval "npm test"',
  source: 'source npm.sh',
  '.': '. npm.sh',
  'tar --to-command': 'tar -xf a.tar --to-command=npm',
  'rsync -e': 'rsync -e npm a b',
  less: 'less npm',
  man: 'man npm',
};

const WEAKER = 'npm ci --legacy-peer-deps';

describe('DATA_COMMANDS is exactly the proven set (issue #828, round 5)', () => {
  test('the list in local-ci-runner.js equals KEPT, so an entry cannot be added without a row in this audit', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'local-ci-runner.js'), 'utf8');
    const m = /const DATA_COMMANDS = new Set\(\[([\s\S]*?)\]\);/.exec(src);
    expect(m).not.toBeNull();
    const listed = [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]);
    expect(listed.sort()).toEqual(Object.keys(KEPT).sort());
    for (const removed of ['git', 'sort', 'grep', 'tee', 'export', 'set', 'unset', 'read', 'cp', 'mv', 'rm', 'chmod', 'touch', 'diff', 'date']) {
      expect(listed).not.toContain(removed);
    }
  });
});

describe('the two reproductions from the review, and the control', () => {
  test('equivalenceProblems(`git bisect run npm test`, `echo unrelated`) reports a problem', () => {
    expect(reasonsFor('git bisect run npm test', 'echo unrelated')).toHaveLength(1);
  });
  test('equivalenceProblems(`git rebase -x "npm test" main`, `pnpm install`) reports a problem', () => {
    expect(reasonsFor('git rebase -x "npm test" main', 'pnpm install')).toHaveLength(1);
  });
  test('the control: `npm test` against `echo unrelated` is refused, and against itself is accepted', () => {
    expect(reasonsFor('npm test', 'echo unrelated')).toHaveLength(1);
    expect(reasonsFor('npm test', 'npm test')).toEqual([]);
  });
});

describe('every command REMOVED from the data list: a step with a package manager inside it is a problem', () => {
  test.each(Object.entries(REMOVED))('%s', (_name, [step]) => {
    for (const weaker of [WEAKER, 'echo unrelated', 'pnpm install']) {
      expect(reasonsFor(step, weaker).length).toBeGreaterThan(0);
    }
  });
  test.each(Object.entries(REMOVED))('%s, as the last line of a longer step', (_name, [step]) => {
    expect(reasonsFor(`echo start\n${step}\necho done`, WEAKER).length).toBeGreaterThan(0);
  });
});

describe('every command that was NEVER listed (the reviewer named them) still counts as "may execute its arguments"', () => {
  test.each(Object.entries(NEVER_LISTED))('%s', (_name, step) => {
    for (const weaker of [WEAKER, 'echo unrelated']) {
      expect(reasonsFor(step, weaker).length).toBeGreaterThan(0);
    }
  });
});

describe('every command KEPT: a step that only mentions a package manager as its data has nothing to compare', () => {
  test.each(Object.entries(KEPT))('%s', (_name, [step]) => {
    expect(reasonsFor(step, WEAKER)).toEqual([]);
    expect(reasonsFor(step, 'echo unrelated')).toEqual([]);
  });
  test('but not when the kept command writes the text to a file, or the step pipes into a shell, or substitutes a command', () => {
    expect(reasonsFor('echo npm ci > run.sh\nsh run.sh', WEAKER).length).toBeGreaterThan(0);
    expect(reasonsFor('cat <<EOF > run.sh\nnpm ci\nEOF\nsh run.sh', WEAKER).length).toBeGreaterThan(0);
    expect(reasonsFor('echo "npm ci" | sh', WEAKER).length).toBeGreaterThan(0);
    expect(reasonsFor('echo $(npm ci)', WEAKER).length).toBeGreaterThan(0);
    expect(reasonsFor('echo `npm ci`', WEAKER).length).toBeGreaterThan(0);
  });
  test('a here-string that names a package manager is unreadable, so it is a problem (the safe direction)', () => {
    expect(reasonsFor('read -r CMD <<< "npm test"\n$CMD', WEAKER).length).toBeGreaterThan(0);
  });
});
