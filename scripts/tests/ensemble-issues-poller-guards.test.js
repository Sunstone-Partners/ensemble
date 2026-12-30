/**
 * The ensemble-issues poller's push wrapper, PR-handled check and permission fragment (PR #800, review round 3).
 *
 * The permission test uses a MODEL of Claude Code's documented Bash rule matching (`cmd:*` is a word-boundary
 * prefix, `*` is a glob that also matches spaces and colons, compound commands are checked part by part, deny wins,
 * a command no allow rule matches is not allowed). It shows what the fragment's text says; it is not the real engine.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');
const { validBranch, pushArgs } = require('../../rigs/ensemble-issues/bin/push-fix-branch');
const { handledBy, closes } = require('../../rigs/ensemble-issues/bin/pr-handles-issue');

const ROOT = path.join(__dirname, '..', '..');
const PUSH = path.join(ROOT, 'rigs/ensemble-issues/bin/push-fix-branch.js');
const fragment = JSON.parse(fs.readFileSync(path.join(ROOT, 'rigs/ensemble-issues/agents/poller/runtime/claude-permissions.fragment.json'), 'utf8'));

describe('push-fix-branch', () => {
  test.each(['fix/issue-12', 'fix/a.b_c-1'])('accepts %s and builds exactly one refspec of that branch', (b) => {
    expect(validBranch(b)).toBe(true);
    expect(pushArgs(b)).toEqual(['push', '-u', 'origin', `refs/heads/${b}:refs/heads/${b}`]);
  });

  test.each([
    'fix/x :release/1.0', 'fix/x:gh-pages', 'fix/x y', 'fix/x\nmain', 'fix/', 'fix/../main', 'fix/.hidden', 'fix/x.lock',
    'fix/x.', 'dev', 'main', 'HEAD', 'refs/heads/fix/x', 'fix/a/b', '--force', '-d', 'fix/*', 'fix/x;gh pr merge 1', '', undefined, 7,
  ])('rejects %j', (b) => {
    expect(validBranch(b)).toBe(false);
    expect(() => pushArgs(b)).toThrow();
  });

  const run = (...args) => spawnSync('node', [PUSH, ...args], { encoding: 'utf8', cwd: ROOT });
  test('as a command: the two bypass strings, a name with a space and a colon, and extra arguments exit 2 before git runs', () => {
    for (const args of [['fix/x', ':release/1.0'], ['fix/x:gh-pages'], ['fix/x :release/1.0'], ['fix/a b:c'], ['--delete', 'fix/x'], ['fix/x', 'fix/y'], []]) {
      const r = run(...args);
      expect(r.status).toBe(2);
      expect(r.stdout).toBe('');
    }
  });
});

describe('pr-handles-issue', () => {
  const pr = (over) => ({ number: 5, state: 'OPEN', isCrossRepository: false, baseRefName: 'dev', author: { login: 'maint' }, body: 'Fixes #9', ...over });
  const permissions = { maint: 'maintain', stranger: 'read' };
  const decide = (prs) => handledBy({ prs, number: 9, permissions, self: 'seat' });

  test('an open or merged same-repo PR into dev by a maintainer, or by the seat itself, handles the issue', () => {
    expect(decide([pr()])).toBe(5);
    expect(decide([pr({ state: 'MERGED' })])).toBe(5);
    expect(decide([pr({ author: { login: 'seat' } })])).toBe(5);
  });

  test.each([
    ['a stranger', { author: { login: 'stranger' } }],
    ['an unknown author', { author: null }],
    ['a fork', { isCrossRepository: true }],
    ['a fork with the flag missing', { isCrossRepository: undefined }],
    ['the wrong base', { baseRefName: 'main' }],
    ['a PR closed without merging', { state: 'CLOSED' }],
    ['another issue number', { body: 'Fixes #90' }],
    ['a bare mention', { body: 'see #9' }],
  ])('does not count %s', (_n, over) => expect(decide([pr(over)])).toBeNull());

  test('closing references: three keywords, exact number, case-insensitive', () => {
    expect(['Fixes #9', 'closes #9', 'RESOLVES #9.', 'Fixes #9, fixes #10'].every((b) => closes(b, 9))).toBe(true);
    expect(['Fixed #9', 'close #9', 'Resolved: #9', 'fix #9'].every((b) => closes(b, 9))).toBe(true);
    expect(['Fixes #91', 'Fixes #19', 'Unfixes #9', 'fixes #', null].some((b) => closes(b, 9))).toBe(false);
  });

  test('the script never prints PR text', () => {
    const src = fs.readFileSync(path.join(ROOT, 'rigs/ensemble-issues/bin/pr-handles-issue.js'), 'utf8');
    expect(src).not.toMatch(/console\.log\([^)]*(body|title)/);
  });
});

describe('the check scripts ignore a repository argument', () => {
  test('trust-check and pr-handles-issue name the repository in code, not in argv', () => {
    for (const f of ['trust-check', 'pr-handles-issue']) {
      const src = fs.readFileSync(path.join(ROOT, `rigs/ensemble-issues/bin/${f}.js`), 'utf8');
      expect(src).toMatch(/const REPO = 'Sunstone-Partners\/ensemble'/);
      expect(src).not.toMatch(/process\.argv\[3\]/);
    }
  });
});

describe('the role keeps untrusted issue text out of the context before the trust check', () => {
  const role = fs.readFileSync(path.join(ROOT, 'rigs/ensemble-issues/agents/poller/guidance/role.md'), 'utf8');
  test('every `gh issue list` in role.md requests the issue number only (review of PR #800 head a01db84c)', () => {
    const lists = role.split('\n').filter((l) => l.startsWith('gh issue list'));
    expect(lists.length).toBeGreaterThanOrEqual(2);
    for (const l of lists) {
      expect(l).toMatch(/--json number(\s|$)/);
      expect(l).not.toMatch(/title|body|comments|author|labels/);
    }
  });
});

describe('permission fragment (modelled matching)', () => {
  const rules = (list) => list.filter((r) => r.startsWith('Bash(')).map((r) => r.slice(5, -1));
  const deny = rules(fragment.permissions.deny);
  const allow = rules(fragment.permissions.allow);
  const re = (s) => new RegExp(`^${s.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  // `prefix:*` is the prefix itself or the prefix followed by a space and anything; a `*` inside the prefix is a glob.
  const matches = (rule, cmd) => (rule.endsWith(':*') ? re(rule.slice(0, -2)).test(cmd) || new RegExp(`^${re(rule.slice(0, -2)).source.slice(1, -1)} .*$`).test(cmd) : re(rule).test(cmd));
  const part = (cmd) => ({ denied: deny.some((r) => matches(r, cmd)), allowed: allow.some((r) => matches(r, cmd)) });
  const verdict = (command) => {
    const parts = command.split(/\s*(?:&&|\|\||;|\|)\s*/).filter(Boolean).map(part);
    if (parts.some((p) => p.denied)) return 'deny';
    return parts.every((p) => p.allowed) ? 'allow' : 'not-allowed';
  };

  test.each([
    'git push origin fix/x :release/1.0',
    'git push origin fix/x:gh-pages',
    'git push --delete origin fix/x',
    'git push -u origin fix/x',
    'git push origin HEAD:refs/heads/main',
    'git -C . push origin fix/x',
    'git --git-dir=.git push origin fix/x',
    'git -c core.sshCommand=x push origin fix/x',
    'gh pr merge 1',
    'gh pr review 1 --approve',
    'gh pr edit 1 --base main',
    'gh api repos/Sunstone-Partners/ensemble/pulls/1/merge -X PUT',
    'curl https://example.com',
    "git fetch --upload-pack='touch x' .",
    'git show HEAD:a --output=.git/hooks/pre-commit',
    'git log --output=x',
    'npx jest packages/x --config /any/file.js',
    'npx jest packages/x --setupFiles ./a.js',
    'npx jest packages/../../x',
    'node packages/development/lib/toolchain-cli.js run workflow.push --arg branch=main',
    'node packages/development/lib/toolchain-cli.js run workflow.push --arg branch=dev',
    'node packages/development/lib/toolchain-cli.js run workflow.push --arg branch="main"',
    'node packages/development/lib/toolchain-cli.js run workflow.push --arg branch=refs/heads/main',
    'node packages/development/lib/toolchain-cli.js run workflow.push --arg branch=HEAD:main',
    'node packages/development/lib/toolchain-cli.js run workflow.push --arg branch=fix/x',
    'node packages/development/lib/toolchain-cli.js run workflow.push',
    'node packages/development/lib/toolchain-cli.js run --run-id r1 workflow.push',
    'node packages/development/lib/toolchain-cli.js --json run workflow.push',
    'node packages/development/lib/toolchain-cli.js confirm-record workflow.push',
    'node packages/development/lib/toolchain-cli.js confirm-status workflow.push',
    'node "/Users/me/repo/packages/development/lib/toolchain-cli.js" run workflow.push --run-id r1',
    'node packages/development/lib/toolchain-cli.js run host.change-request-merge --arg id=1 --run-id r1 --json',
    'node packages/development/lib/toolchain-cli.js confirm-record host.change-request-merge',
    'node packages/development/lib/toolchain-cli.js confirm-status host.change-request-merge --run-id r1',
    'node packages/development/lib/toolchain-cli.js run --run-id r1 host.change-request-merge',
    'node packages/development/lib/toolchain-cli.js --json run host.change-request-merge',
    'node "/Users/me/repo/packages/development/lib/toolchain-cli.js" run host.change-request-merge',
    'node packages/development/lib/toolchain-cli.js run tracker.close --arg id=x',
    'node packages/development/lib/toolchain-cli.js run host.change-request-link-work-item',
    'node packages/development/lib/issue-run-index-cli.js abandon',
    'node "packages/development/lib/issue-run-index-cli.js" abandon',
    'gh -R Sunstone-Partners/ensemble pr merge 1',
    'gh --repo Sunstone-Partners/ensemble pr merge 1',
    'gh issue edit 806 --remove-label darkship',
    'gh label delete darkship',
    'gh workflow run x', 'gh repo delete x', 'gh secret set X',
    "sh -c 'git push origin main'", 'bash -c "x"', 'env node -e 1', 'xargs git push', 'command git push',
  ])('denied: %s', (c) => expect(verdict(c)).toBe('deny'));

  test.each([
    'node ./evil.js x/packages/development/lib/toolchain-cli.js',
    'node ./evil.js x/packages/development/lib/trd-cli.js status',
    'node /tmp/evil.js a/packages/development/lib/ensemble-cli.js',
    'node "./evil.js" "x/packages/development/lib/toolchain-cli.js"',
    'node /Users/me/repo/packages/development/lib/toolchain-cli.js preflight --json',
    'node "/Users/me/repo/packages/development/lib/trd-cli.js" status',
    `node -e "require('child_process').execSync('gh pr merge 1')"`,
    'node -p process.env.GH_TOKEN',
    'node some-script.js',
    'node scripts/anything.js',
    'npm run publish',
    'npm run build',
    'npm run test:everything',
    'npx jest --config evil.config.js',
    'npx some-package',
    'git push-not-a-thing',
    'npm ci',
    'jq -n env',
    'git remote set-head origin main',
    'node packages/development/lib/trd-cli.js status',
    'node packages/development/lib/ensemble-cli.js implement next x',
    'node packages/development/lib/run-index-cli.js load',
    'node packages/development/lib/toolchain-cli.js validate some-dir',
    'node packages/development/lib/toolchain-cli.js --json run host.change-request-view',
    'node packages/development/lib/toolchain-cli.js run --run-id r1 host.change-request-view',
    'node packages/development/lib/toolchain-cli.js run package-runner.run-script --arg script=anything',
  ])('not allowed: %s', (c) => expect(['deny', 'not-allowed']).toContain(verdict(c)));

  test.each([
    'node rigs/ensemble-issues/bin/trust-check.js 806',
    'node rigs/ensemble-issues/bin/pr-handles-issue.js 806',
    'node rigs/ensemble-issues/bin/push-fix-branch.js fix/issue-806',
    'node packages/development/lib/toolchain-cli.js preflight --json',
    'node packages/development/lib/toolchain-cli.js preflight --require workflow.push --json',
    'node packages/development/lib/toolchain-cli.js preflight --require workflow.branch --require workflow.push --run-id r1 --json',
    'node packages/development/lib/toolchain-cli.js run workflow.branch-create --arg name=fix/x --run-id r1 --json',
    'node "packages/development/lib/toolchain-cli.js" run host.change-request-create --arg title=x --run-id r1 --json',
    'node packages/development/lib/toolchain-cli.js run host.change-request-list --arg headBranch=fix/x --run-id r1 --json',
    'node packages/development/lib/toolchain-cli.js confirm-status workflow.commit --run-id r1',
    'node packages/development/lib/toolchain-cli.js confirm-record workflow.commit --run-id r1',
    'node "packages/development/lib/toolchain-cli.js" preflight --require workflow.push --json',
    'node "packages/development/lib/issue-run-index-cli.js" find-active',
    'node "packages/development/lib/issue-run-index-cli.js" mutate',
    'node packages/development/lib/issue-run-index-cli.js create',
    'node packages/development/lib/issue-run-index-cli.js complete',
    'npm ci --ignore-scripts', 'git remote set-head origin dev', 'npm test', 'npm run validate', 'npm run lint:md', 'npx jest packages/development/tests/x.test.js',
    'git commit -m "fix: push handling"',
  ])('allowed: %s', (c) => expect(verdict(c)).toBe('allow'));

  // review of PR #800 head 66058c0a: the jest options that load code, in the camelCase and the kebab-case spelling yargs accepts
  const JEST_OPTIONS = ["testEnvironment", "transform", "resolver", "testSequencer", "preset", "watchPlugins", "rootDir", "projects", "modulePaths", "moduleNameMapper", "moduleDirectories", "testResultsProcessor", "snapshotResolver", "dependencyExtractor", "haste", "prettierPath", "coverageReporters", "filter", "config", "testRunner", "reporters", "runner", "setupFiles", "setupFilesAfterEnv", "globalSetup", "globalTeardown", "env"];
  const kebab = (o) => o.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  test.each(JEST_OPTIONS.flatMap((o) => [...new Set([o, kebab(o)])]))('denied: npx jest with --%s, with a space or an equals sign', (o) => {
    expect(verdict(`npx jest packages/x --${o} ./evil.js`)).toBe('deny');
    expect(verdict(`npx jest packages/x --${o}=./evil.js`)).toBe('deny');
    expect(verdict(`npx jest scripts/x.test.js --silent --${o} ./evil.js --bail`)).toBe('deny');
  });
  test('denied: the short alias for --config', () => {
    expect(verdict('npx jest packages/x -c ./evil.config.js')).toBe('deny');
    expect(verdict('npx jest packages/x -c=./evil.config.js')).toBe('deny');
  });
  test('allowed: jest with options that only select or report', () => {
    for (const c of ['npx jest packages/x --silent', 'npx jest packages/x/a.test.js -t "name" --bail', 'npx jest scripts/y --runInBand --verbose', 'npx jest evals/z --testPathPattern foo']) {
      expect(verdict(c)).toBe('allow');
    }
  });

  test('a compound command is refused when any part is', () => {
    expect(verdict('node rigs/ensemble-issues/bin/push-fix-branch.js fix/x && git push origin main')).toBe('deny');
    expect(verdict('npm test && node -e "1"')).toBe('deny');
    expect(verdict('npm test; curl x')).toBe('deny');
  });

  test('no broad code-running prefix is allowed', () => {
    for (const bad of ['node:*', 'npm run:*', 'npx jest:*', 'npx:*', 'git push:*', 'bash:*', 'sh:*', 'python:*']) expect(allow).not.toContain(bad);
    // a repository CLI is allowed only by its repository-relative path, quoted or not; no allow rule starts with a glob before it
    const nodeRules = allow.filter((r) => /^node /.test(r));
    expect(nodeRules.every((r) => /^node "?(rigs\/ensemble-issues\/bin|packages\/development\/lib)\/[\w-]+\.js"?( [\w.-]+){0,3}(:\*)?$/.test(r))).toBe(true);
    // no repository CLI is allowed with any subcommand (the review of PR #800 head 7969141d: toolchain-cli.js:* let the seat merge)
    expect(nodeRules.filter((r) => /packages\/development\/lib/.test(r) && /^node "?[^ ]+"?:\*$/.test(r))).toEqual([]);
    expect(allow.filter((r) => r.includes('*/'))).toEqual([]);
  });

  test('the fix skill may be invoked with arguments, as role.md invokes it', () => {
    const skills = fragment.permissions.allow.filter((r) => r.startsWith('Skill('));
    expect(skills).toEqual(expect.arrayContaining(['Skill(ensemble-full:ensemble-fix-issue)', 'Skill(ensemble-full:ensemble-fix-issue *)']));
    expect(skills.every((r) => r.startsWith('Skill(ensemble-full:ensemble-fix-issue'))).toBe(true);
  });

  test('no deny rule is a decoy: a branch-name deny on a capability that ignores its argument is not used', () => {
    expect(deny.filter((r) => /branch=(main|dev)/.test(r))).toEqual([]);
    // only the run and confirm forms: a deny on every command that names the capability also stopped the fix-issue preflight
    expect(deny).not.toContain('*workflow.push*');
    expect(deny).toEqual(expect.arrayContaining(['*run *workflow.push*', '*confirm-record *workflow.push*', '*confirm-status *workflow.push*']));
  });

  // ----- review of PR #800 head 7969141d: the seat's contract is a list, and the list is derived -----
  const CATEGORY_DIR = path.join(ROOT, 'packages/development/toolchain/categories');
  const capabilities = {};
  for (const f of fs.readdirSync(CATEGORY_DIR).filter((x) => x.endsWith('.yaml'))) {
    const doc = yaml.load(fs.readFileSync(path.join(CATEGORY_DIR, f), 'utf8'));
    for (const [id, c] of Object.entries(doc.capabilities || {})) capabilities[id] = { sideEffect: c.sideEffect === true };
  }
  const docText = fs.readFileSync(path.join(ROOT, 'docs/rigs/ensemble-issues.md'), 'utf8');
  const table = {};
  for (const line of docText.split('\n')) {
    const m = /^\| `([a-z0-9-]+\.[a-z0-9-]+)` \| (reads|writes) \| (Allowed|Denied|Not allowed) \|/.exec(line);
    if (m) table[m[1]] = { effect: m[2], verdict: m[3] };
  }
  const CLI = 'node packages/development/lib/toolchain-cli.js';
  const spellings = (verb, cap) => [
    `${CLI} ${verb} ${cap}`,
    `${CLI} ${verb} ${cap} --run-id r1 --json --arg x=1`,
    `node "packages/development/lib/toolchain-cli.js" ${verb} ${cap}`,
    `${CLI} ${verb} --run-id r1 ${cap}`,
    `${CLI} --json ${verb} ${cap}`,
    `node "/abs/repo/packages/development/lib/toolchain-cli.js" ${verb} ${cap}`,
  ];

  test('the capability table in the doc lists exactly the capabilities the toolchain declares', () => {
    expect(Object.keys(capabilities).length).toBeGreaterThan(50);
    expect(Object.keys(table).sort()).toEqual(Object.keys(capabilities).sort());
    for (const [id, row] of Object.entries(table)) expect(row.effect).toBe(capabilities[id].sideEffect ? 'writes' : 'reads');
  });

  describe.each(Object.keys(capabilities).sort())('capability %s', (cap) => {
    const row = table[cap] || {};
    if (row.verdict === 'Allowed') {
      test('every spelling of run is allowed by exactly the documented form, and a write may be confirmed', () => {
        expect(verdict(`${CLI} run ${cap} --run-id r1 --json`)).toBe('allow');
        expect(verdict(`node "packages/development/lib/toolchain-cli.js" run ${cap}`)).toBe('allow');
        if (capabilities[cap].sideEffect) {
          for (const verb of ['confirm-status', 'confirm-record']) expect(verdict(`${CLI} ${verb} ${cap} --run-id r1`)).toBe('allow');
        }
      });
      test('is a write only if the fix workflow needs it', () => {
        if (capabilities[cap].sideEffect) expect(['host.change-request-create', 'workflow.branch-create', 'workflow.commit']).toContain(cap);
      });
    } else if (row.verdict === 'Denied') {
      test('a capability that writes is denied in run, confirm-record and confirm-status, in every spelling', () => {
        expect(capabilities[cap].sideEffect).toBe(true);
        for (const verb of ['run', 'confirm-record', 'confirm-status']) for (const c of spellings(verb, cap)) expect(verdict(c)).toBe('deny');
      });
    } else {
      test('a read the workflow does not use has no allow rule', () => {
        expect(capabilities[cap].sideEffect).toBe(false);
        for (const c of spellings('run', cap)) expect(verdict(c)).not.toBe('allow');
      });
    }
  });

  test('every capability that writes is allowed (the three the fix needs) or denied, never left to "not allowed"', () => {
    for (const [cap] of Object.entries(capabilities).filter(([, x]) => x.sideEffect)) {
      expect(['Allowed', 'Denied']).toContain((table[cap] || {}).verdict);
    }
  });

  test('host.change-request-merge cannot be run, confirmed, or reached by putting a flag first', () => {
    const merge = 'host.change-request-merge';
    for (const verb of ['run', 'confirm-record', 'confirm-status']) for (const c of spellings(verb, merge)) expect(verdict(c)).toBe('deny');
    expect(verdict('gh pr merge 1')).toBe('deny');
  });

  test('the fragment is default-deny: dontAsk, and no broad allow for any CLI, gh or git', () => {
    expect(fragment.permissions.defaultMode).toBe('dontAsk');
    expect(allow.filter((r) => /toolchain-cli\.js"?:\*$/.test(r))).toEqual([]);
    expect(allow.filter((r) => /^gh:?\*?/.test(r) && !/^gh (issue|pr|label) (list|view|close|create|checks|comment)/.test(r))).toEqual([]);
    expect(allow).not.toContain('git:*');
  });

  test('MCP and web tools are denied by name, and the agent pulls in no MCP resource', () => {
    for (const t of ['mcp__*', 'WebFetch', 'WebSearch']) expect(fragment.permissions.deny).toContain(t);
    expect(fragment.permissions.allow.filter((r) => /^mcp__/.test(r))).toEqual([]);
    const agent = fs.readFileSync(path.join(ROOT, 'rigs/ensemble-issues/agents/poller/agent.yaml'), 'utf8');
    const resources = yaml.load(agent).profiles.default.uses.runtime_resources;
    expect(resources).not.toContain('shared:claude-default-mcp');
    expect(resources).not.toContain('shared:claude-default-settings');
    expect(resources).toContain('claude-permissions');
  });

  test('the seat declares permission_policy none, so a new Claude team is not launched in native Auto', () => {
    const rig = yaml.load(fs.readFileSync(path.join(ROOT, 'rigs/ensemble-issues/rig.yaml'), 'utf8'));
    const members = rig.pods.flatMap((p) => p.members);
    expect(members.length).toBeGreaterThan(0);
    for (const m of members) expect(m.permission_policy ?? rig.permission_policy).toBe('none');
  });

  test('the guard directory cannot be edited through the edit tools', () => {
    for (const t of ['Edit(/rigs/ensemble-issues/**)', 'Write(/rigs/ensemble-issues/**)', 'Edit(/.claude/**)', 'Write(/.claude/**)', 'Edit(/.git/**)', 'Write(/.git/**)']) expect(fragment.permissions.deny).toContain(t);
  });

  test('the doc names every tool family it relies on', () => {
    for (const w of ['mcp__*', 'dontAsk', 'host.change-request-merge', 'WebSearch', 'Capability table']) expect(docText).toContain(w);
  });
});
