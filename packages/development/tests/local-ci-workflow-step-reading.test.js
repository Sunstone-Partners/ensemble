'use strict';

/**
 * Issue #828, round 4 (PR #823 head fec27645): `equivalenceProblems('(npm ci)', 'npm ci --legacy-peer-deps')` returned `[]`.
 * The configured command was parsed strictly (anything not understood is a problem) and the WORKFLOW step leniently
 * (anything not understood is ignored), so a package manager the lenient parser could not read as a command (a subshell, a
 * wrapper, a `$(`) was dropped from the required set and "nothing to compare" was reported. Four rounds were that defect.
 *
 * The rule now: the step is judged by a conservative text test on its RAW text. Every package-manager name in it is either
 * the executable of a command that was read in full and compared, or provably data (a printed word, a comment), or a
 * problem. These tests go through findUnmirroredSteps, the public entry, as the gate does.
 */

const { findUnmirroredSteps } = require('../lib/local-ci-runner');

function reasonsFor(workflowRun, localCmd, stepEnv) {
  return findUnmirroredSteps({
    workflows: [{ file: 'w.yml', doc: { jobs: { j: { steps: [{ name: 'Step', run: workflowRun, ...(stepEnv ? { env: stepEnv } : {}) }] } } } }],
    approvalSet: { workflows: [{ file: 'w.yml', jobs: [{ id: 'j' }] }] },
    runnable: [{ name: 'local', cmd: localCmd }],
    equivalents: [{ workflowStep: 'Step', runs: 'local' }],
  }).map((u) => u.reason);
}
const accepted = (wf, local, env) => reasonsFor(wf, local, env).length === 0;

const WEAKER = 'npm ci --legacy-peer-deps'; // a configured command that is strictly weaker than a plain `npm ci`

describe('every shape that hides a package-manager invocation is a problem when the configured command is weaker (issue #828, round 4)', () => {
  // The reproduction from the review, first and by name.
  test('the review reproduction: `(npm ci)` against `npm ci --legacy-peer-deps`', () => {
    expect(reasonsFor('(npm ci)', WEAKER)).toHaveLength(1);
    expect(reasonsFor('if (npm ci); then echo; fi', WEAKER)).toHaveLength(1);
    expect(reasonsFor('npm ci', WEAKER)).toHaveLength(1); // and the plain step is still refused, as it was
  });

  test.each([
    // subshells and groups
    ['(npm ci)', '(npm ci)'],
    ['( npm ci ) with spaces', '( npm ci )'],
    ['an if over a subshell', 'if (npm ci); then echo; fi'],
    ['a brace group', '{ npm ci; }'],
    ['a brace group over lines', '{\n  npm ci\n}'],
    ['a subshell after another command', 'echo hi && (npm ci)'],
    ['a nested subshell', '((npm ci))'],
    ['a process substitution', 'cat <(npm ci)'],
    ['a case branch', 'case $X in a) npm ci ;; esac'],
    // shells and wrappers
    ['bash -c', "bash -c 'npm ci'"],
    ['sh -c, double-quoted, with the weaker flag in the text', 'sh -c "npm ci --legacy-peer-deps"'],
    ['xargs', 'xargs npm ci'],
    ['env with an assignment', 'env A=b npm ci'],
    ['time', 'time npm ci'],
    ['sudo', 'sudo npm ci'],
    ['nohup', 'nohup npm ci'],
    ['exec', 'exec npm ci'],
    ['command', 'command npm ci'],
    ['timeout', 'timeout 60 npm ci'],
    ['eval', 'eval "npm ci"'],
    ['an unknown wrapper', 'busybox npm ci'],
    // expansions
    ['a command substitution', '$(npm ci)'],
    ['backticks', '`npm ci`'],
    ['an assignment holding a substitution', 'X=$(npm ci)'],
    ['a substitution as an argument', 'echo $(npm ci)'],
    ['a prefix assignment holding a substitution', 'V=$(npm -v) npm ci'],
    // operators around the invocation
    ['a pipe', 'npm ci | tee log'],
    ['a pipe into the invocation', 'echo y | npm ci'],
    ['&& with another command', 'npm ci && npm test'],
    ['a cd prelude', 'cd x && npm ci'],
    ['a fallback', 'npm ci || true'],
    ['in the background', 'npm ci &'],
    ['negated', '! npm ci'],
    ['a loop body', 'for d in a b; do npm ci; done'],
    ['a while condition', 'while npm ci; do :; done'],
    // other package managers and forms
    ['an env-var prefix', 'CI=1 npm ci'],
    ['a multi-line run: | step with the invocation on a later line', 'set -e\necho start\nnpm ci\necho done'],
    ['an invocation on the last line after a comment', '# install\nnpm ci'],
    ['a path to the binary', './node_modules/.bin/npm ci'],
    ['a Windows shim', 'npm.cmd ci'],
  ])('%s: `%s`', (_name, workflowRun) => {
    expect(reasonsFor(workflowRun, WEAKER).length).toBeGreaterThan(0);
  });

  test.each([
    ['npx', 'npx eslint . --max-warnings=0', 'npx eslint .'],
    ['npx in a subshell', '(npx eslint . --max-warnings=0)', 'npx eslint .'],
    ['yarn', 'yarn install --frozen-lockfile', 'yarn install'],
    ['yarn in a subshell', '(yarn install --frozen-lockfile)', 'yarn install'],
    ['pnpm', 'pnpm i --frozen-lockfile', 'pnpm i'],
    ['pnpm under bash -c', "bash -c 'pnpm i --frozen-lockfile'", 'pnpm i'],
    ['bun', 'bun install --frozen-lockfile', 'bun install'],
    ['bun in backticks', '`bun install --frozen-lockfile`', 'bun install'],
    ['node in a subshell', '(node scripts/validate.js --strict)', 'node scripts/validate.js'],
  ])('%s is held to the same rule: weaker is a problem', (_name, workflowRun, weaker) => {
    expect(reasonsFor(workflowRun, weaker).length).toBeGreaterThan(0);
  });

  test('the problem names what was hidden, so a person can fix the configuration', () => {
    expect(reasonsFor('(npm ci)', WEAKER)[0]).toMatch(/hides a package-manager command/);
    expect(reasonsFor('$(npm ci)', WEAKER)[0]).toMatch(/hides a package-manager command/);
  });

  test('a hidden invocation is a problem even when the configured command is equal to what is hidden', () => {
    // "unanalysable" is the answer: this check cannot say what the subshell does with the command's exit status.
    expect(accepted('(npm ci)', 'npm ci')).toBe(false);
    expect(accepted("bash -c 'npm ci'", 'npm ci')).toBe(false);
    expect(accepted('xargs npm ci', 'npm ci')).toBe(false);
  });
});

describe('the positive case: what is read in full is compared, and an equal command is accepted', () => {
  test.each([
    ['one plain command', 'npm ci', 'npm ci'],
    ['a leading time', 'time npm ci', 'npm ci'],
    ['a brace group', '{ npm ci; }', 'npm ci'],
    ['a cd prelude with the same command configured', 'cd x && npm ci', 'npm ci'],
    ['a comment above', '# install\nnpm ci', 'npm ci'],
    ['an assignment line above', 'FOO=1\nnpm ci', 'npm ci'],
    ['a path to the binary', './node_modules/.bin/npm ci', 'npm ci'],
    ['an echo of the word beside it', 'echo "installing with npm"\nnpm ci', 'npm ci'],
    ['display flags', 'npm ci --no-audit', 'npm ci --no-audit'],
  ])('%s is accepted', (_name, workflowRun, local) => {
    expect(reasonsFor(workflowRun, local)).toEqual([]);
  });

  test('an env var set by the step must be set by the configured command (the comparison still runs)', () => {
    expect(accepted('CI=1 npm ci', 'CI=1 npm ci')).toBe(true);
    expect(accepted('CI=1 npm ci', 'npm ci')).toBe(false);
  });
});

describe('what proves a step irrelevant: no package-manager name, or only as data (issue #828, round 4)', () => {
  test.each([
    ['a step with no package manager at all', 'git diff --exit-code\necho done'],
    ['an empty step', ''],
    ['a step that only echoes the word npm', 'echo npm'],
    ['echo of a sentence naming npm', 'echo "run npm ci locally"'],
    ['printf of the word', "printf '%s\\n' npm"],
    ['a comment naming npm', '# npm ci --legacy-peer-deps'],
    ['a trailing comment naming npm', 'echo hi # then npm ci'],
    ['a directory named npm', 'cd packages/npm'],
    ['a printed word beside a kept data command', 'cat README-npm.md | wc -l'],
    ['a name that only contains one (node_modules, setup-node, npm-run-all, npmrc)', 'ls node_modules .npmrc\nnpm-run-all --help-not-a-pm\necho setup-node'],
    ['a printed ${{ }} expression naming node', 'echo "Using node ${{ matrix.node }}"'],
    ['a heredoc cat prints that names npm', 'cat <<EOF\nrun npm ci --legacy-peer-deps\nEOF'],
  ])('%s: nothing to compare', (_name, workflowRun) => {
    expect(reasonsFor(workflowRun, WEAKER)).toEqual([]);
  });

  // DECISION, tested: a here-document body is data when the command that reads it only prints or stores it (cat, tee, echo) and
  // nothing in the step can execute text. It is a command when a shell reads it, when the step pipes it anywhere, or when the
  // text is written to a file (a script a later line may run). A name in data that cannot be executed does not need a command
  // in the configured step; a name in text that can be executed does.
  test.each([
    ['read by bash', 'bash <<EOF\nnpm ci\nEOF'],
    ['read by sh, quoted delimiter', "sh <<'EOF'\nnpm ci\nEOF"],
    ['cat piped to sh', 'cat <<EOF | sh\nnpm ci\nEOF'],
    ['cat written to a script and run by bash', 'cat > run.sh <<EOF\nnpm ci\nEOF\nbash run.sh'],
    ['cat written to a script a later line runs by path', 'cat > run.sh <<EOF\nnpm ci\nEOF\n./run.sh'],
    ['echo piped to sh', 'echo "npm ci" | sh'],
    ['echo piped into anything', 'echo npm ci | tee x'],
    ['echo into eval', 'eval "$(echo npm ci)"'],
    ['echo then xargs', 'echo npm ci\necho a | xargs echo'],
    ['echo written to a file then sourced', 'echo "npm ci" > s.sh\nsource s.sh'],
    ['a heredoc a here-document-owning wrapper runs', 'env bash <<EOF\nnpm ci\nEOF'],
  ])('data that something can run is not data: %s', (_name, workflowRun) => {
    expect(reasonsFor(workflowRun, WEAKER).length).toBeGreaterThan(0);
  });

  test('printing to the runner own files is still printing', () => {
    expect(reasonsFor('echo "using npm" >> $GITHUB_STEP_SUMMARY', WEAKER)).toEqual([]);
    expect(reasonsFor('echo "using npm" > /dev/null', WEAKER)).toEqual([]);
  });

  test('a name the tokeniser loses is reported by the count of names in the raw text, not skipped', () => {
    // The closing delimiter line is consumed with the here-document: the raw text names npm twice and the read text once.
    const reasons = reasonsFor('cat <<npm\nbody\nnpm', WEAKER);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/more time\(s\) than any command read from it/);
  });

  test('quotes that split or join the name do not hide it', () => {
    expect(reasonsFor("n'p'm ci", WEAKER).length).toBeGreaterThan(0);
    expect(reasonsFor('"npm" ci', WEAKER).length).toBeGreaterThan(0);
    expect(reasonsFor('\\npm ci', WEAKER).length).toBeGreaterThan(0);
    expect(reasonsFor('NPM ci', WEAKER).length).toBeGreaterThan(0);
  });
});

/**
 * A seeded generator over BOTH sides. Workflow side: a fixed required command wrapped in a vocabulary of shell constructs,
 * one to three deep, each paired with a configured command that is strictly weaker; a problem must be reported for every
 * wrapping. Configured side: the same vocabulary around the configured command (equal to, and weaker than, the required one);
 * every wrapping is a problem. Control: unwrapped and equal is accepted, and the same wrappings around a command that names no
 * package manager never produce a problem (so "everything is a problem" cannot pass).
 */
describe('a seeded generator over both sides (issue #828, round 4)', () => {
  // [required workflow command, a configured command that is strictly weaker]
  const PAIRS = [
    ['npm ci', 'npm ci --legacy-peer-deps'],
    ['npm ci --engine-strict', 'npm ci'],
    ['npx eslint . --max-warnings=0', 'npx eslint .'],
    ['yarn install --frozen-lockfile', 'yarn install'],
    ['pnpm i --frozen-lockfile', 'pnpm i'],
    ['bun install --frozen-lockfile', 'bun install'],
    ['node scripts/validate.js --strict', 'node scripts/validate.js'],
  ];

  // Constructs that put a command somewhere the lenient parser used not to look. Each takes the command text.
  const WRAPS = [
    (c) => `(${c})`, (c) => `( ${c} )`, (c) => `((${c}))`, (c) => `{ ${c}; }`, (c) => `{\n${c}\n}`,
    (c) => `if (${c}); then echo; fi`, (c) => `if ${c}; then echo; fi`, (c) => `if ! ${c}; then exit 1; fi`,
    (c) => `for i in 1 2; do ${c}; done`, (c) => `while ${c}; do :; done`, (c) => `until ${c}; do :; done`,
    (c) => `case x in x) ${c} ;; esac`,
    (c) => single(c, `bash -c '${c}'`), (c) => double(c, `sh -c "${c}"`), (c) => single(c, `bash -lc '${c}'`), (c) => single(c, `zsh -c '${c}'`), (c) => double(c, `eval "${c}"`),
    (c) => `$(${c})`, (c) => ticks(c, `\`${c}\``), (c) => `X=$(${c})`, (c) => `echo $(${c})`, (c) => ticks(c, `echo \`${c}\``), (c) => `V=$(true) ${c}`,
    (c) => `xargs ${c}`, (c) => `env A=b ${c}`, (c) => `env -i ${c}`, (c) => `time ${c}`, (c) => `sudo ${c}`, (c) => `doas ${c}`,
    (c) => `nohup ${c}`, (c) => `exec ${c}`, (c) => `command ${c}`, (c) => `builtin ${c}`, (c) => `timeout 60 ${c}`, (c) => `nice ${c}`,
    (c) => `corepack ${c}`, (c) => `busybox ${c}`, (c) => `docker run img ${c}`, (c) => `find . -exec ${c} \\;`,
    // round 5 (#828): `git` was in the data list, and it runs text under bisect run, rebase -x, submodule foreach, filter-branch, -c alias
    (c) => `git bisect run ${c}`, (c) => double(c, `git rebase -x "${c}" main`), (c) => single(c, `git submodule foreach '${c}'`),
    (c) => single(c, `git filter-branch --tree-filter '${c}' HEAD`), (c) => single(c, `git -c alias.x='!${c}' x`), (c) => single(c, `git rebase --exec '${c}' main`),
    (c) => `find . -execdir ${c} \\;`, (c) => `find . -ok ${c} \\;`, (c) => `watch ${c}`, (c) => `ssh host ${c}`, (c) => `stdbuf -oL ${c}`,
    (c) => double(c, `export CMD="${c}"\n$CMD`), (c) => `set -- ${c}\n"$@"`,
    (c) => double(c, `echo "${c}" | tee run.sh\nsh run.sh`), (c) => `sort --compress-program=${c} f`, (c) => `grep --filter=${c} x f`,
    (c) => `${c} | tee log`, (c) => `echo y | ${c}`, (c) => `${c} && npm test`, (c) => `cd x && ${c}`, (c) => `${c} || true`,
    (c) => `${c} &`, (c) => `${c};`, (c) => `${c} 2>&1`, (c) => `${c} > out.txt`, (c) => `A=b ${c}`, (c) => `A=b C=d ${c}`,
    (c) => `set -e\n${c}`, (c) => `echo start\n${c}\necho done`, (c) => `# note\n${c}`, (c) => `${c} # note`, (c) => `! ${c}`,
    (c) => double(c, `echo "${c}" | sh`), (c) => heredoc(c, `cat <<EOF | sh\n${c}\nEOF`), (c) => heredoc(c, `bash <<EOF\n${c}\nEOF`), (c) => heredoc(c, `sh <<'EOF'\n${c}\nEOF`),
    (c) => heredoc(c, `cat > run.sh <<EOF\n${c}\nEOF\nbash run.sh`), (c) => double(c, `echo "${c}" > run.sh\nsource run.sh`),
    (c) => `${c}\\\n`, (c) => `  ${c}  `, (c) => `\t${c}`, (c) => `./node_modules/.bin/${c}`, (c) => `/usr/local/bin/${c}`,
  ];
  // A wrapping that would change what the text means (a quote inside the quotes it is put in, a backtick inside backticks, a
  // here-document inside one with the same delimiter) is not a wrapping of the command: it is not applicable, and says so with null.
  const single = (c, out) => (c.includes("'") ? null : out);
  const double = (c, out) => (c.includes('"') || c.includes('\n') ? null : out);
  const ticks = (c, out) => (c.includes('`') ? null : out);
  const heredoc = (c, out) => (c.includes('EOF') ? null : out);
  const wrapped = (r, wrap, c) => {
    const out = wrap(c);
    if (out !== null) return out;
    for (let k = 0; k < 20; k++) { const o = pick(r, WRAPS)(c); if (o !== null) return o; }
    return c;
  };

  function rng(seed) { // mulberry32: a fixed seed, so a failure is the same failure next run
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const pick = (r, list) => list[Math.floor(r() * list.length)];

  test('the controls: every required/weaker pair is refused unwrapped, and the same command equal is accepted', () => {
    for (const [required, weaker] of PAIRS) {
      expect(reasonsFor(required, weaker).length).toBeGreaterThan(0);
      expect(reasonsFor(required, required)).toEqual([]);
    }
  });

  test('every single wrapping of every required command, against a weaker configured command, is a problem', () => {
    const missed = [];
    let n = 0;
    for (const [required, weaker] of PAIRS) {
      for (const wrap of WRAPS) {
        const wf = wrap(required);
        if (wf === null) continue;
        n += 1;
        if (reasonsFor(wf, weaker).length === 0) missed.push(JSON.stringify(wf));
      }
    }
    expect(missed).toEqual([]);
    expect(n).toBeGreaterThan(400);
  });

  test('1,500 seeded compositions of two or three wrappings (workflow side) are every one a problem', () => {
    const r = rng(828);
    const missed = [];
    for (let i = 0; i < 1500; i++) {
      const [required, weaker] = pick(r, PAIRS);
      let wf = required;
      const depth = 2 + Math.floor(r() * 2);
      for (let d = 0; d < depth; d++) wf = wrapped(r, pick(r, WRAPS), wf);
      if (reasonsFor(wf, weaker).length === 0) missed.push(JSON.stringify(wf));
    }
    expect(missed).toEqual([]);
  });

  test('configured side: every wrapping of the configured command, weaker or equal, is a problem against a bare required one', () => {
    const missed = [];
    let n = 0;
    for (const [required, weaker] of PAIRS) {
      for (const wrap of WRAPS) {
        for (const local of [weaker, required]) {
          const cfg = wrap(local);
          if (cfg === null) continue;
          n += 1;
          if (reasonsFor(required, cfg).length === 0) missed.push(JSON.stringify(cfg));
        }
      }
    }
    // The configured command is held to "one simple command": the few wrappings that leave exactly that (a path to the binary,
    // surrounding whitespace, a trailing comment, a redirect, a line-leading comment) and are equal are the ones the strict
    // parser accepts; every other wrapping must be refused.
    const ACCEPTED_BY_DESIGN = (cfg) => {
      const code = cfg.replace(/\\\n/g, '').replace(/^[ \t]*#.*$/gm, '').replace(/[ \t]#.*$/gm, '').trim(); // comments are not commands
      return /^(\.\/node_modules\/\.bin\/|\/usr\/local\/bin\/)?[a-z]+( [^\n;&|()<>$`'"\\]*)?$/.test(code) && !/ --legacy-peer-deps/.test(code);
    };
    const unexpected = missed.map((s) => JSON.parse(s)).filter((cfg) => !ACCEPTED_BY_DESIGN(cfg));
    expect(unexpected).toEqual([]);
    expect(n).toBeGreaterThan(800);
  });

  test('1,000 seeded compositions on BOTH sides at once are every one a problem', () => {
    const r = rng(8280);
    const missed = [];
    for (let i = 0; i < 1000; i++) {
      const [required, weaker] = pick(r, PAIRS);
      let wf = required;
      let cfg = weaker;
      for (let d = 0, depth = 1 + Math.floor(r() * 3); d < depth; d++) wf = wrapped(r, pick(r, WRAPS), wf);
      for (let d = 0, depth = Math.floor(r() * 3); d < depth; d++) cfg = wrapped(r, pick(r, WRAPS), cfg);
      if (reasonsFor(wf, cfg).length === 0) missed.push(`${JSON.stringify(wf)} <- ${JSON.stringify(cfg)}`);
    }
    expect(missed).toEqual([]);
  });

  test('the same wrappings around a command that names no package manager are never a problem', () => {
    const FREE = ['git diff --exit-code', 'echo hi', 'make lint', 'mkdir -p out', 'gh release upload v1 f --clobber'];
    const bad = [];
    for (const free of FREE) {
      for (const wrap of WRAPS) {
        const wf = wrap(free);
        if (wf === null || /\.\/node_modules|\/usr\/local\/bin/.test(wf)) continue;
        if (/npm|yarn|node/i.test(wrap('X'))) continue; // a wrapping that itself runs a package manager (`&& npm test`) is not "free"
        const got = reasonsFor(wf, 'npm ci');
        if (got.length > 0) bad.push(`${JSON.stringify(wf)}: ${got[0]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
