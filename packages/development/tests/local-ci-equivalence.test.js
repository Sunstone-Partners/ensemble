'use strict';

/**
 * Issue #828 (PR #823), rounds 2 and 3: the configured command of an `equivalents` entry must be exactly ONE simple
 * command. Two rounds of skipping shell constructs (`!`, `if`, `while`, `&&` ...) each missed another, so nothing is
 * skipped: a control operator or a reserved word anywhere in command position is a refusal, and the token comparison runs on
 * what is left. These tests go through findUnmirroredSteps, the public entry, as the gate does.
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
const refused = (wf, local, env) => reasonsFor(wf, local, env).length === 1;
const accepted = (wf, local, env) => reasonsFor(wf, local, env).length === 0;

describe('the configured command of an equivalent is one simple command (issue #828, round 2)', () => {
  // Findings 1, 2 and 5 of the review, each form named there, plus the neighbours of each.
  test.each([
    ['! negation (exits 0 when npm ci fails)', '! npm ci'],
    ['if with the command as the condition', 'if npm ci; then echo ok; fi'],
    ['if that never runs the command', 'if false; then npm ci; fi'],
    ['while', 'while npm ci; do :; done'],
    ['until', 'until npm ci; do :; done'],
    ['&& after a failing command', 'false && npm ci'],
    ['&& before a failing command', 'npm ci && false'],
    ['|| that swallows the failure', 'npm ci || true'],
    ['a ; that ignores the status', 'npm ci; true'],
    ['a ; before the command', 'true; npm ci'],
    ['a pipe', 'npm ci | cat'],
    ['a background &', 'npm ci &'],
    ['a newline-separated pair', 'true\nnpm ci'],
    ['a newline-separated pair, command first', 'npm ci\ntrue'],
    ['time', 'time npm ci'],
    ['a brace group', '{ npm ci; }'],
    ['a subshell', '( npm ci )'],
    ['a subshell without spaces', '(npm ci)'],
    ['a command substitution', '$(npm ci)'],
    ['a command substitution as the command', 'echo $(npm ci)'],
    ['backticks', '`npm ci`'],
    ['exec as a wrapper', 'exec npm ci'],
    ['command as a wrapper', 'command npm ci'],
    ['nohup as a wrapper', 'nohup npm ci'],
    ['a [[ test', '[[ -f x ]] && npm ci'],
    ['a for loop', 'for i in 1; do npm ci; done'],
    ['a case', 'case x in x) npm ci;; esac'],
    ['a function definition', 'function f { npm ci; }; f'],
    ['coproc', 'coproc npm ci'],
    ['then as the leader', 'then npm ci'],
    ['else as the leader', 'else npm ci'],
    ['do as the leader', 'do npm ci'],
    ['! after an env assignment', 'A=b ! npm ci'],
    ['a trailing &&', 'npm ci &&'],
    ['a trailing ;', 'npm ci;'],
    ['a trailing |', 'npm ci |'],
    ['a process substitution', 'npm ci <(true)'],
    ['two commands joined by &&', 'npm ci && npm ci'],
  ])('%s is refused', (_name, local) => {
    expect(refused('npm ci', local)).toBe(true);
  });

  test('the reason names the construct, so the author knows what to change', () => {
    expect(reasonsFor('npm ci', '! npm ci')[0]).toMatch(/shell word `!` in command position/);
    expect(reasonsFor('npm ci', 'false && npm ci')[0]).toMatch(/`&&`/);
    expect(reasonsFor('npm ci', 'npm ci | cat')[0]).toMatch(/pipe/);
    expect(reasonsFor('npm ci', 'true\nnpm ci')[0]).toMatch(/more than one command/);
  });

  // A reserved word only counts in command position.
  test('a reserved word as an argument is not a shell word', () => {
    expect(accepted('npm run build if', 'npm run build if')).toBe(true);
    expect(accepted('npm run build done', 'npm run build done')).toBe(true);
    expect(accepted('npm run x !', 'npm run x !')).toBe(true);
    // and it still has to match the workflow step's arguments
    expect(refused('npm run build', 'npm run build if')).toBe(true);
  });

  test('a reserved word in command position after an env assignment is still refused', () => {
    expect(refused('npm ci', 'A=b if npm ci; then :; fi')).toBe(true);
  });

  test('a quoted operator is data, not an operator', () => {
    expect(accepted("npm run 'a&&b'", "npm run 'a&&b'")).toBe(true);
    expect(accepted('npm run "a;b"', 'npm run "a;b"')).toBe(true);
    expect(refused('npm run a', 'npm run "a;b"')).toBe(true);
  });

  test.each([
    ['the identical command', 'npm ci', 'npm ci'],
    ['other spacing and a trailing newline', 'npm   ci', 'npm\tci\n'],
    ['a trailing comment', 'npm ci', 'npm ci # the install'],
    ['a neutral extra flag', 'npm ci', 'npm ci --no-audit --no-fund'],
    ['a stricter flag value', 'npx eslint . --max-warnings=5', 'npx eslint . --max-warnings=0'],
    ['a stricter added flag', 'npm ci', 'npm ci --engine-strict'],
    ['the workflow step\'s own env assignment', 'CI=1 npm ci', 'CI=1 npm ci'],
    ['the same env through env', 'CI=1 npm ci', 'env CI=1 npm ci'],
  ])('%s is accepted', (_name, wf, local) => {
    expect(accepted(wf, local)).toBe(true);
  });

  // Finding 3: eslint treats a negative --max-warnings as no limit.
  test.each([
    ['a negative value', 'npx eslint . --max-warnings=0', 'npx eslint . --max-warnings=-1'],
    ['a large negative value', 'npx eslint . --max-warnings=0', 'npx eslint . --max-warnings=-100'],
    ['a negative value against a limit of 5', 'npx eslint . --max-warnings=5', 'npx eslint . --max-warnings=-1'],
    ['a non-numeric value', 'npx eslint . --max-warnings=0', 'npx eslint . --max-warnings=none'],
    ['an empty value', 'npx eslint . --max-warnings=0', 'npx eslint . --max-warnings='],
    ['a fractional value', 'npx eslint . --max-warnings=1', 'npx eslint . --max-warnings=0.5'],
    ['an exponent', 'npx eslint . --max-warnings=1', 'npx eslint . --max-warnings=1e0'],
    ['a hex value', 'npx eslint . --max-warnings=1', 'npx eslint . --max-warnings=0x0'],
    ['a space-separated value (an extra argument)', 'npx eslint . --max-warnings=0', 'npx eslint . --max-warnings -1'],
    ['a negative value added where the workflow has none', 'npx eslint .', 'npx eslint . --max-warnings=-1'],
    ['a looser value', 'npx eslint . --max-warnings=0', 'npx eslint . --max-warnings=1'],
    ['a workflow step that itself has a negative limit', 'npx eslint . --max-warnings=-1', 'npx eslint . --max-warnings=-2'],
  ])('--max-warnings with %s is refused', (_name, wf, local) => {
    expect(refused(wf, local)).toBe(true);
  });

  test('--max-warnings=0 and a lower non-negative value are accepted', () => {
    expect(accepted('npx eslint . --max-warnings=3', 'npx eslint . --max-warnings=0')).toBe(true);
    expect(accepted('npx eslint . --max-warnings=0', 'npx eslint . --max-warnings=0')).toBe(true);
  });

  // Finding 4 (disputed): on eslint 10.11.0 `--quiet` stops warn-level rules running, so `--quiet --max-warnings=0` passes
  // where `--max-warnings=0` fails (evidence in the resolution of the queue row and in the comment on #828).
  test.each(['--quiet', '--silent'])('%s is not a neutral flag on any compared command', (flag) => {
    expect(refused('npx eslint . --max-warnings=0', `npx eslint . --max-warnings=0 ${flag}`)).toBe(true);
    expect(refused('npm ci', `npm ci ${flag}`)).toBe(true);
    expect(refused('npx eslint . --max-warnings=0', `npx eslint . ${flag} --max-warnings=0`)).toBe(true);
  });

  test('a workflow step that itself passes --quiet is matched like any other flag', () => {
    expect(accepted('npx eslint . --quiet', 'npx eslint . --quiet')).toBe(true);
    expect(refused('npx eslint . --quiet', 'npx eslint .')).toBe(true);
  });
});

/**
 * Three rounds each found a shell construct the parser did not know, so enumerating cases is not enough: build commands from
 * a vocabulary of shell leaders, operators, wrappers and trailers around `npm ci` and assert that anything that is not a single
 * plain `npm ci` (with only neutral flags) is refused. The oracle is a regular expression written independently of the parser.
 */
describe('a seeded generator: anything that is not one plain `npm ci` is refused', () => {
  const LEADERS = ['', '', '!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '{', '(', 'time', 'exec', 'command', 'builtin', 'nohup', 'sudo', 'env', 'coproc', 'function', 'for', 'case', '[[', 'select', 'A=b', 'CI=1', 'npx', 'sh -c', 'xargs', 'FOO=1 !', 'A=b if', '"npm ci" #'];
  const OPERATORS = ['&&', '||', ';', '&', '|', '\n', ';\n', ' &&\n', '|&', ';;'];
  const OTHERS = ['false', 'true', 'echo hi', 'npm ci', 'exit 0', 'npm test', ':', 'cd x', 'git diff'];
  const TRAILERS = ['', '', '; fi', '; done', '; }', ')', '; then echo ok; fi', '| cat', '|| true', '&& true', '&', '; true', '\n', '  ', ' # note', ' --no-audit', ' --no-fund', ' --force', ' -f', ' --quiet', ' 2>&1', ' > /dev/null', ' $(true)', ' `true`'];
  const SPACES = [' ', ' ', ' ', '  ', '\t'];

  // mulberry32: a fixed seed, so a failure is the same failure next run
  function rng(seed) {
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

  // What a single plain `npm ci` with only the neutral flags looks like. Independent of the parser under test.
  // (`env` with no assignments and no option runs the command unchanged, which the comparison accepts.)
  const PLAIN = /^[ \t]*(env[ \t]+)?npm[ \t]+ci([ \t]+--no-audit|[ \t]+--no-fund)*[ \t]*(#[^\n]*)?\n?[ \t]*$/;

  function generate(r) {
    const shape = Math.floor(r() * 5);
    const sp = () => pick(r, SPACES);
    const leader = pick(r, LEADERS);
    const lead = leader ? leader + sp() : '';
    if (shape === 0) return `${lead}npm${sp()}ci${pick(r, TRAILERS)}`;
    if (shape === 1) return `${pick(r, OTHERS)}${sp()}${pick(r, OPERATORS)}${sp()}${lead}npm${sp()}ci${pick(r, TRAILERS)}`;
    if (shape === 2) return `${lead}npm${sp()}ci${sp()}${pick(r, OPERATORS)}${sp()}${pick(r, OTHERS)}${pick(r, TRAILERS)}`;
    if (shape === 4) return `${pick(r, ['', 'env '])}npm${sp()}ci${pick(r, ['', '', ' --no-audit', ' --no-fund', ' --no-audit --no-fund', '\n', ' # c', ' --force'])}`;
    return `${pick(r, OTHERS)}${sp()}${pick(r, OPERATORS)}${sp()}${lead}npm${sp()}ci${sp()}${pick(r, OPERATORS)}${sp()}${pick(r, OTHERS)}${pick(r, TRAILERS)}`;
  }

  test('2,000 seeded commands: accepted exactly when the independent oracle says they are one plain npm ci', () => {
    const r = rng(828);
    const wrongly = [];
    let plain = 0;
    for (let i = 0; i < 2000; i++) {
      const cmd = generate(r);
      const should = PLAIN.test(cmd);
      if (should) plain += 1;
      if (accepted('npm ci', cmd) !== should) wrongly.push(JSON.stringify(cmd));
    }
    expect(wrongly).toEqual([]);
    expect(plain).toBeGreaterThan(100); // the generator does produce acceptable commands, so "refused" is not vacuous
  });

  test('every leader, operator and trailer on its own, in every position, is refused', () => {
    const wrongly = [];
    for (const leader of LEADERS.filter(Boolean)) {
      for (const cmd of [`${leader} npm ci`, `${leader} npm ci; fi`, `A=b ${leader} npm ci`]) {
        if (PLAIN.test(cmd)) continue;
        if (!refused('npm ci', cmd)) wrongly.push(JSON.stringify(cmd));
      }
    }
    for (const op of OPERATORS) {
      for (const other of OTHERS) {
        for (const cmd of [`${other} ${op} npm ci`, `npm ci ${op} ${other}`]) {
          if (!refused('npm ci', cmd)) wrongly.push(JSON.stringify(cmd));
        }
      }
    }
    expect(wrongly).toEqual([]);
  });

  test('the oracle itself accepts the plain forms and refuses their neighbours, so it cannot agree by accident', () => {
    expect(PLAIN.test('npm ci')).toBe(true);
    expect(PLAIN.test('npm   ci --no-audit\n')).toBe(true);
    expect(PLAIN.test('! npm ci')).toBe(false);
    expect(PLAIN.test('npm ci --force')).toBe(false);
    expect(PLAIN.test('npm ci && true')).toBe(false);
    expect(PLAIN.test('true\nnpm ci')).toBe(false);
  });
});

/**
 * Issue #828, round 3 (PR #823 head 0695b12b): `equivalenceProblems` returned `[]` when the WORKFLOW step's text could not be
 * tokenised, so a stricter command behind a quote the parser rejects was accepted with nothing compared. The same defect is
 * any path that returns "no problems" without having compared: these tests pin each one. The rule: a workflow step is only
 * "nothing to compare" when it was read to the end and no package-manager command is in it, spelled out or hidden behind a
 * wrapper or an expansion.
 */
describe('a workflow step the check cannot read is a problem, never a pass (issue #828, round 3)', () => {
  const STRICT = '--engine-strict --legacy-peer-deps=false';

  test('the reproduction from the review: a quote the parser rejects hides --engine-strict', () => {
    const reasons = reasonsFor(`echo don't; npm ci ${STRICT}`, 'npm ci');
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/workflow step cannot be read.*unterminated quote/);
    // and the neighbour the review names still reports the dropped flag
    expect(reasonsFor('npm ci --engine-strict', 'npm ci')[0]).toMatch(/drops --engine-strict/);
  });

  test.each([
    ['an unterminated single quote', `echo don't; npm ci ${STRICT}`, /unterminated quote/],
    ['an unterminated double quote', `echo "oops; npm ci ${STRICT}`, /unterminated quote/],
    ['an unterminated backtick', `echo \`oops; npm ci ${STRICT}`, /unterminated backtick/],
    ['an unterminated $(', `echo $(oops; npm ci ${STRICT}`, /unterminated \$\(/],
    ['an unterminated ${', `echo \${oops; npm ci ${STRICT}`, /unterminated \$\{/],
    ['a trailing backslash', `npm ci ${STRICT} \\`, /trailing backslash/],
    ['only a LATER line of a multi-line step unparseable', `npm ci\nnpm test\necho "oops\nnpm ci ${STRICT}`, /unterminated quote/],
    ['an earlier line fine and the last line unterminated', 'echo ok\nnpm ci\necho don\'t', /unterminated quote/],
  ])('%s is reported', (_name, workflowRun, why) => {
    const reasons = reasonsFor(workflowRun, 'npm ci');
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(why);
  });

  test('the same defect with a configured command that is unreadable too still reports (not swallowed by the other)', () => {
    expect(reasonsFor(`echo don't; npm ci`, `npm ci "--x`)).toHaveLength(1);
    expect(reasonsFor('npm ci', `npm ci "--x`)[0]).toMatch(/cannot be read/);
  });

  // A package-manager command the tokenizer read but the comparison could not see: it was dropped without a word.
  test.each([
    ['a shell wrapper', `bash -c 'npm ci ${STRICT}'`],
    ['sh -c', `sh -c "npm ci ${STRICT}"`],
    ['sudo', `sudo npm ci ${STRICT}`],
    ['xargs', 'xargs npm ci --engine-strict'],
    ['an assignment holding a substitution', `X=$(npm ci ${STRICT})`],
    ['env with an option', `env -i npm ci ${STRICT}`],
    ['a substitution as an argument', `echo $(npm ci ${STRICT})`],
    ['backticks as an argument', `echo \`npm ci ${STRICT}\``],
    ['a loop over a substitution', 'for f in $(npm ls); do echo $f; done'],
    ['corepack', `corepack npm ci ${STRICT}`],
    ['a hidden command on a later line', `npm ci\nbash -c "npm test"`],
  ])('%s hides a package-manager command and is reported', (_name, workflowRun) => {
    const reasons = reasonsFor(workflowRun, 'npm ci');
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/hides a package-manager command|runs no/);
  });

  // The decided "safe" cases. Each says why nothing can be required.
  test.each([
    ['an empty step: it runs nothing', ''],
    ['a whitespace-only step: it runs nothing', '  \n\t\n'],
    ['a comment-only step: it runs nothing', '# npm ci --engine-strict'],
    ['a comment between plain commands', 'echo hi\n# npm ci --engine-strict\ngit diff --exit-code'],
    ['git: no package manager', 'git diff --exit-code'],
    ['echo: it only prints', 'echo hi'],
    ['echo of the words npm ci: it only prints', 'echo "npm ci --engine-strict"'],
    ['a plain assignment: it runs nothing', 'FOO=bar'],
    ['a quote that is closed, with an apostrophe inside double quotes', `echo "don't"`],
    ['a quote spanning lines, closed', 'echo "a\nb"'],
    ['a continuation at the end of a line', 'echo hi \\\n  there'],
    ['a ${{ }} expression', 'echo ${{ github.sha }}'],
  ])('%s is accepted with nothing to compare', (_name, workflowRun) => {
    expect(reasonsFor(workflowRun, 'npm ci')).toEqual([]);
  });

  test('a readable step still compares: stricter workflow flags are reported, an exact match is accepted', () => {
    expect(accepted('npm ci', 'npm ci')).toBe(true);
    expect(accepted('echo don\'t', 'npm ci')).toBe(false); // an unreadable step is never accepted, even with nothing else in it
    expect(refused('npm ci --engine-strict', 'npm ci')).toBe(true);
    expect(accepted('echo hi\nnpm ci --no-audit', 'npm ci --no-audit')).toBe(true);
  });
});

// Review of the round-3 fix: a package manager by path or operand, here-documents, and noise from `${{ }}` and printed words.
describe('hidden package managers by path or operand, here-documents, and what is not one (issue #828, round 3 review)', () => {
  const STRICT = '--engine-strict';

  test.each([
    ['a relative path', `./node_modules/.bin/npm ci ${STRICT}`],
    ['an absolute path', `/usr/bin/npm ci ${STRICT}`],
    ['a path after an assignment', 'x=1 ./node_modules/.bin/yarn --frozen-lockfile'],
    ['a Windows shim', `npm.cmd ci ${STRICT}`],
    ['an operand of an unknown wrapper', `busybox npm ci ${STRICT}`],
    ['an operand later in the line', `docker run x npm ci ${STRICT}`],
    ['find -exec', `find . -exec npm ci ${STRICT} \\;`],
    ['a shell reading a here-document', `bash <<EOF\nnpm ci ${STRICT}\nEOF`],
    ['a here-document with a quoted delimiter read by sh', `sh <<'EOF'\nnpm ci ${STRICT}\nEOF`],
  ])('%s is reported', (_name, workflowRun) => {
    expect(reasonsFor(workflowRun, 'npm ci')).toHaveLength(1);
  });

  test('a package manager by path is compared like any other: a dropped flag is reported, a match is accepted', () => {
    expect(reasonsFor(`./node_modules/.bin/npm ci ${STRICT}`, 'npm ci')[0]).toMatch(/drops --engine-strict/);
    expect(accepted('/usr/bin/npm ci', 'npm ci')).toBe(true);
  });

  test.each([
    ['a heredoc with an apostrophe in its body', "cat <<EOF\nit's here\nEOF"],
    ['an indented heredoc', "cat <<-EOF\n\tit's\n\tEOF"],
    ['a quoted heredoc with an inert $(', "cat <<'EOF'\n$(\nEOF\ngit diff"],
    ['a heredoc naming npm that is only printed', 'cat <<EOF\nrun npm ci --engine-strict\nEOF'],
    ['arithmetic', 'echo $((1+2))'],
    ['a parameter default', 'echo ${VAR:-x}'],
    ['a matrix value printed', 'echo "Using node ${{ matrix.node }}"'],
    ['a printed word beside a substitution', 'echo "::notice::node $(date)"'],
    ['a commit message', 'git commit -m "bump npm $VER"'],
  ])('%s is not a package manager running and is accepted', (_name, workflowRun) => {
    expect(reasonsFor(workflowRun, 'npm ci')).toEqual([]);
  });

  test('an unterminated here-document is reported, and a heredoc followed by a stricter command is still compared', () => {
    expect(reasonsFor('cat <<EOF\nnever closed\nnpm ci --engine-strict', 'npm ci')[0]).toMatch(/unterminated here-document/);
    expect(reasonsFor('cat <<EOF', 'npm ci')[0]).toMatch(/unterminated here-document/);
    expect(reasonsFor("cat <<EOF\nit's\nEOF\nnpm ci --engine-strict", 'npm ci')[0]).toMatch(/drops --engine-strict/);
  });
});
