'use strict';

const fs = require('fs');
const path = require('path');
const { validateConfig } = require('../lib/local-ci-config');
const { isAllowedOutput } = require('../lib/local-ci-runner');

const REPO_CONFIG = path.resolve(__dirname, '../../../.ensemble/local-ci.yaml');
const repoYaml = () => fs.readFileSync(REPO_CONFIG, 'utf8');

const base = () => ({
  workflows: [{ file: 'a.yml', jobs: [{ id: 'build' }] }],
  steps: [{ name: 'test', cmd: 'npm test' }],
  status_context: 'x/local-ci',
});

describe('validateConfig', () => {
  test('required checks are the approval set (Ensemble config)', () => {
    const r = validateConfig(repoYaml());
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    const ids = r.approvalSet.checks.map((c) => [c.job, c.matrix['node-version']]);
    expect(ids).toEqual([['validate', undefined], ['test', 22], ['test', 24]]);
    expect(r.approvalSet.statusContext).toBe('ensemble/local-ci');
    expect(r.approvalSet.appId).toBeUndefined();
    expect(Object.keys(r.approvalSet)).not.toContain('appId');
  });

  test('excluded job is recorded in the normalized set with its reason', () => {
    const withExclusion = repoYaml().replace(
      'excluded: []',
      'excluded:\n  - workflow: .github/workflows/test.yml\n    job: nightly\n    reason: external service',
    );
    expect(withExclusion).not.toBe(repoYaml());
    const r = validateConfig(withExclusion);
    expect(r.ok).toBe(true);
    expect(r.approvalSet.excluded).toEqual([
      { workflow: '.github/workflows/test.yml', job: 'nightly', reason: 'external service' },
    ]);
  });

  test("this repository's own approval set excludes no whole job", () => {
    expect(validateConfig(repoYaml()).approvalSet.excluded).toEqual([]);
  });

  test('edit changes behavior: removing a workflow shrinks the set', () => {
    const full = validateConfig(repoYaml());
    const edited = repoYaml().replace(/  - file: \.github\/workflows\/test\.yml[\s\S]*?(?=\n# Whole jobs)/, '');
    const r = validateConfig(edited);
    expect(r.ok).toBe(true);
    expect(r.approvalSet.checks.length).toBeLessThan(full.approvalSet.checks.length);
    expect(r.approvalSet.checks.map((c) => c.job)).toEqual(['validate']);
  });

  test('per-repo isolation: each config contains only its own workflows', () => {
    const a = validateConfig(base());
    const b = validateConfig({ ...base(), workflows: [{ file: 'b.yml', jobs: [{ id: 'lint' }] }] });
    expect(a.approvalSet.workflows.map((w) => w.file)).toEqual(['a.yml']);
    expect(b.approvalSet.workflows.map((w) => w.file)).toEqual(['b.yml']);
    expect(JSON.stringify(a)).not.toMatch(/b\.yml|lint/);
    expect(JSON.stringify(b)).not.toMatch(/a\.yml|build/);
  });

  test.each([undefined, null, '', '   ', '# only a comment\n'])('missing config %j stops with no defaults', (src) => {
    const r = validateConfig(src);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/missing/);
    expect(r.problems[0]).toMatch(/local-ci\.yaml/);
    expect(r.approvalSet).toBeUndefined();
  });

  test('no bot reviewers: bot handling skipped, config valid', () => {
    const r = validateConfig(base());
    expect(r.ok).toBe(true);
    expect(r.approvalSet.botReview).toEqual({ skipped: true, logins: [] });
    expect(validateConfig({ ...base(), bot_reviewers: [] }).approvalSet.botReview.skipped).toBe(true);
  });

  test('configured bot reviewers are not skipped', () => {
    const r = validateConfig({ ...base(), bot_reviewers: ['coderabbitai[bot]'] });
    expect(r.approvalSet.botReview).toEqual({ skipped: false, logins: ['coderabbitai[bot]'] });
  });

  test('unknown key is named', () => {
    const r = validateConfig({ ...base(), extra: 1 });
    expect(r.ok).toBe(false);
    expect(r.problems.join('\n')).toMatch(/unknown key "extra"/);
  });

  test('each missing required key is named', () => {
    const r = validateConfig({});
    expect(r.ok).toBe(false);
    for (const k of ['workflows', 'steps', 'status_context']) {
      expect(r.problems.join('\n')).toContain(`missing required key "${k}"`);
    }
  });

  test.each([['a number', 123], ['zero', 0], ['an object', {}], ['a placeholder', 'REPLACE_WITH_GITHUB_APP_ID'], ['null', null]])(
    'an app_id key (%s) is REJECTED with a message naming it: the GitHub App is gone',
    (_n, value) => {
      const r = validateConfig({ ...base(), app_id: value });
      expect(r.ok).toBe(false);
      expect(r.approvalSet).toBeUndefined();
      expect(r.problems.join('\n')).toMatch(/app_id/);
      expect(r.problems.join('\n')).toMatch(/gh login/);
      expect(r.problems.join('\n')).not.toMatch(/unknown key "app_id"/);
    }
  );

  test('a config without app_id validates and carries no app identity', () => {
    const r = validateConfig(base());
    expect(r.ok).toBe(true);
    expect(r.approvalSet.statusContext).toBe('x/local-ci');
    expect(JSON.stringify(r.approvalSet)).not.toMatch(/app_?id/i);
  });

  test('job both included and excluded is a problem', () => {
    const r = validateConfig({ ...base(), excluded: [{ workflow: 'a.yml', job: 'build', reason: 'r' }] });
    expect(r.ok).toBe(false);
    expect(r.problems.join('\n')).toMatch(/"build" in a\.yml is both included and excluded/);
  });

  test('all problems are reported together', () => {
    const r = validateConfig({ workflows: [{ file: 'a.yml', jobs: [{ id: 'b', bogus: 1 }] }], nope: 1 });
    expect(r.problems.length).toBeGreaterThanOrEqual(4);
  });

  test('excluded entry without reason is a problem', () => {
    const r = validateConfig({ ...base(), excluded: [{ workflow: 'a.yml', job: 'c' }] });
    expect(r.ok).toBe(false);
    expect(r.problems.join('\n')).toMatch(/excluded\[0\]: missing required key "reason"/);
  });

  test.each([
    ['workflows string', { workflows: 'a.yml' }],
    ['empty workflows', { workflows: [] }],
    ['bad matrix', { workflows: [{ file: 'a.yml', jobs: [{ id: 'x', matrix: { n: [] } }] }] }],
    ['bad bots', { bot_reviewers: 'bot' }],
    ['blank status', { status_context: ' ' }],
  ])('malformed value fails closed: %s', (_n, patch) => {
    const r = validateConfig({ ...base(), ...patch });
    expect(r.ok).toBe(false);
    expect(r.approvalSet).toBeUndefined();
  });

  test('steps, equivalents and excluded_steps are normalized', () => {
    const r = validateConfig({
      ...base(),
      steps: [{ name: 'lint', cmd: 'npm run lint' }],
      equivalents: [{ workflowStep: 'Check docs', runs: 'lint' }],
      excluded_steps: [{ workflow: 'a.yml', job: 'build', step: 'Upload', reason: 'external service' }],
    });
    expect(r.problems).toEqual([]);
    expect(r.approvalSet.steps).toEqual([{ name: 'lint', cmd: 'npm run lint' }]);
    expect(r.approvalSet.equivalents).toEqual([{ workflowStep: 'Check docs', runs: 'lint' }]);
    expect(r.approvalSet.excludedSteps).toEqual([
      { workflow: 'a.yml', job: 'build', step: 'Upload', reason: 'external service' },
    ]);
  });

  test('the optional lists default to empty, never to another repository\'s entries; the command list is required', () => {
    const r = validateConfig(base());
    expect(r.approvalSet.steps).toEqual([{ name: 'test', cmd: 'npm test' }]);
    expect(r.approvalSet.equivalents).toEqual([]);
    expect(r.approvalSet.excludedSteps).toEqual([]);
  });

  test.each([
    ['step without a command', { steps: [{ name: 'lint' }] }],
    ['step with a blank command', { steps: [{ name: 'lint', cmd: '  ' }] }],
    ['steps not a list', { steps: { name: 'lint', cmd: 'x' } }],
    ['empty steps', { steps: [] }],
    ['duplicate step names', { steps: [{ name: 'a', cmd: 'x' }, { name: 'a', cmd: 'y' }] }],
    ['the retired extra_steps key', { extra_steps: [{ name: 'lint', cmd: 'x' }] }],
    ['equivalent missing its target', { equivalents: [{ workflowStep: 'a' }] }],
    ['excluded step without a reason', { excluded_steps: [{ workflow: 'a.yml', job: 'build', step: 'Upload' }] }],
    ['unknown key inside an excluded step', { excluded_steps: [{ workflow: 'a.yml', job: 'b', step: 's', reason: 'r', why: 'x' }] }],
  ])('malformed step config fails closed: %s', (_n, patch) => {
    const r = validateConfig({ ...base(), ...patch });
    expect(r.ok).toBe(false);
    expect(r.approvalSet).toBeUndefined();
  });

  describe('duplicate entries are rejected', () => {
    const wf = (file, jobs) => ({ file, jobs });
    test('the same workflow file listed twice', () => {
      const r = validateConfig({ ...base(), workflows: [wf('a.yml', [{ id: 'build' }]), wf('a.yml', [{ id: 'lint' }])] });
      expect(r.ok).toBe(false);
      expect(r.problems.join('\n')).toMatch(/duplicate workflow file "a\.yml"/);
    });

    test('the same job id with the same matrix in one workflow, whatever the matrix key order', () => {
      const r = validateConfig({
        ...base(),
        workflows: [wf('a.yml', [{ id: 'test', matrix: { node: [22], os: ['x'] } }, { id: 'test', matrix: { os: ['x'], node: [22] } }])],
      });
      expect(r.ok).toBe(false);
      expect(r.problems.join('\n')).toMatch(/duplicate job "test"/);
    });

    test('the same job id with a different matrix, or in another workflow, is allowed', () => {
      const r = validateConfig({
        ...base(),
        workflows: [wf('a.yml', [{ id: 'test', matrix: { node: [22] } }, { id: 'test', matrix: { node: [24] } }]), wf('b.yml', [{ id: 'test', matrix: { node: [22] } }])],
      });
      expect(r.problems).toEqual([]);
    });
  });

  test("this repository's trusted list parses, is non-empty and every command is a non-blank string", () => {
    const { steps } = validateConfig(repoYaml()).approvalSet;
    expect(steps.length).toBeGreaterThanOrEqual(6);
    expect(new Set(steps.map((s) => s.name)).size).toBe(steps.length);
    for (const s of steps) expect(s.cmd.trim()).not.toBe('');
  });

  test('invalid YAML and non-mapping fail closed', () => {
    expect(validateConfig('a: [').ok).toBe(false);
    expect(validateConfig('- 1\n- 2').ok).toBe(false);
    expect(validateConfig(42).ok).toBe(false);
  });

  describe('secret_names: which environment variables trusted steps may see', () => {
    const withSecrets = (secret_names) => validateConfig({ ...base(), steps: [{ name: 's', cmd: 'true' }], secret_names });

    test('defaults to none, never to a repository-wide or inherited set', () => {
      expect(validateConfig({ ...base(), steps: [{ name: 's', cmd: 'true' }] }).approvalSet.secretNames).toEqual([]);
    });

    test('valid environment variable names are carried through', () => {
      const r = withSecrets(['NPM_TOKEN', 'CODECOV_TOKEN', '_X1']);
      expect(r.problems).toEqual([]);
      expect(r.approvalSet.secretNames).toEqual(['NPM_TOKEN', 'CODECOV_TOKEN', '_X1']);
    });

    test.each([
      ['a value instead of a name', ['NPM_TOKEN=abc123']],
      ['a name with a dash', ['NPM-TOKEN']],
      ['a name starting with a digit', ['1TOKEN']],
      ['an empty name', ['']],
      ['a non-string', [42]],
      ['a path-like entry', ['../x']],
      ['a duplicate', ['A', 'A']],
      ['a name over 64 characters', ['A'.repeat(65)]],
      ['not a list', 'NPM_TOKEN'],
    ])('%s is refused', (_n, secret_names) => {
      const r = withSecrets(secret_names);
      expect(r.ok).toBe(false);
      expect(r.approvalSet).toBeUndefined();
      expect(r.problems.join(' ')).toMatch(/secret_names/);
    });
  });

  describe('output_paths: where a step may leave untracked files', () => {
    const withOutput = (output_paths) => validateConfig({ ...base(), steps: [{ name: 's', cmd: 'true' }], output_paths });
    const withOutputFiles = (output_files, output_paths) => validateConfig({ ...base(), steps: [{ name: 's', cmd: 'true' }], output_files, output_paths });

    test('defaults to the usual install and build output, never to "anywhere"', () => {
      const r = validateConfig({ ...base(), steps: [{ name: 's', cmd: 'true' }] });
      expect(r.approvalSet.outputPaths).toEqual(['node_modules', 'coverage', '.cache', 'dist']);
    });

    test('listed paths replace the defaults and a trailing slash is normalised away', () => {
      const r = withOutput(['build/', 'out/gen', 'run.log']);
      expect(r.problems).toEqual([]);
      expect(r.approvalSet.outputPaths).toEqual(['build', 'out/gen', 'run.log']);
    });

    test("this repository's config exempts only the named beads runtime files, so a step that opens the tracker is not failed", () => {
      // beads_rust writes the SQLite database and its wal/shm files, lock files and sync-state.json on first open, plus
      // three lock files whose names carry a per-checkout hash (.br-db-openers-<hash>.lock and its two siblings). None of
      // those is a build product, so without these entries a run whose steps touched the tracker died on
      // unexpected-output even though every step passed. They live under output_files, matched exactly (or by one *
      // pattern), never as directory prefixes.
      const { outputPaths, outputFiles } = validateConfig(repoYaml()).approvalSet;
      expect(outputPaths).not.toContain('.beads');
      const files = ['beads.db', 'beads.db-wal', 'beads.db-shm', 'daemon.lock', '.write.lock', '.sync.lock', 'sync-state.json',
        '.br-db-openers-068aa75c9bbfb191b16260f5.lock', '.br-db-write-3ccfd706b756d701286a7312.lock', '.br-jsonl-write-356c88841f7b91f5eaaf34c1.lock',
        'beads.db-fsqlite-ns-gate', 'beads.db-fsqlite-ns-use', 'beads.db-wal-cert', 'beads.db-wal-cert-head', 'beads.db.fsqlite-migration-state'];
      for (const f of files) expect(isAllowedOutput(`.beads/${f}`, outputPaths, outputFiles)).toBe(true);
    });

    test('a file planted under .beads/ is still unexpected output (a redirect or config is never exempt)', () => {
      const { outputPaths, outputFiles } = validateConfig(repoYaml()).approvalSet;
      const planted = ['beads.db-fsqlite-ns-x/redirect', 'beads.db-fsqlite-ns-x/sub/redirect', 'redirect', 'config.yaml', 'metadata.json', '.local_version', 'planted', 'sub/beads.db-wal', 'beads.db-wal.evil',
        '.br-db-openers-abc.lock.evil', '.br-db-openers-/x.lock', '.br-db-write-.lock/redirect', '.br-other-abc.lock', 'br-db-openers-abc.lock',
        'beads.db-wal/redirect', 'beads.db/planted', 'beads.db-wal/x'];
      for (const f of planted) expect(isAllowedOutput(`.beads/${f}`, outputPaths, outputFiles)).toBe(false);
      expect(isAllowedOutput('.beads', outputPaths, outputFiles)).toBe(false);
      expect(isAllowedOutput('other/.br-db-openers-abc.lock', outputPaths, outputFiles)).toBe(false);
    });

    describe('a pattern (one * in the last segment of a file entry)', () => {
      test('is refused in output_paths, with a message that points to output_files (the docs say output_paths takes directory prefixes only)', () => {
        const r = withOutput(['.beads/.br-db-*.lock']);
        expect(r.problems).toEqual([
          'output_paths[0]: ".beads/.br-db-*.lock" is a pattern; output_paths entries are plain repo-relative directories or paths, so list a file pattern under output_files',
        ]);
        expect(withOutput(['*']).problems.length).toBe(1);
        expect(withOutput(['a/*/b']).problems.length).toBe(1);
      });

      test('a pattern left in output_paths never allows a file, even if one reaches the matcher', () => {
        expect(isAllowedOutput('.beads/.br-db-abc123.lock', ['.beads/.br-db-*.lock'])).toBe(false);
      });

      test('is matched in output_files: one file name in that directory, never a path with a slash, a longer suffix or another directory', () => {
        const files = ['.beads/.br-db-*.lock'];
        expect(isAllowedOutput('.beads/.br-db-abc123.lock', [], files)).toBe(true);
        expect(isAllowedOutput('.beads/.br-db-.lock', [], files)).toBe(true);
        for (const f of ['.beads/.br-db-abc.lock.x', '.beads/.br-db-a/b.lock', '.beads/x/.br-db-abc.lock', '.beads/.br-db-abc.lockx', '.br-db-abc.lock', 'x.beads/.br-db-abc.lock']) {
          expect(isAllowedOutput(f, [], files)).toBe(false);
        }
      });

      test('output_files accepts a plain file and a one-* pattern, rejects duplicates and output_paths overlap', () => {
        const good = withOutputFiles(['.beads/beads.db', '.beads/.br-db-*.lock'], ['node_modules']);
        expect(good.problems).toEqual([]);
        expect(good.approvalSet.outputFiles).toEqual(['.beads/beads.db', '.beads/.br-db-*.lock']);
        const overlap = withOutputFiles(['.beads/beads.db'], ['.beads/beads.db']);
        expect(overlap.problems).toEqual([
          'output_files[0]: duplicate or already covered by output_paths: ".beads/beads.db"',
        ]);
      });

      test.each([
        ['an absolute path', ['/etc/passwd']],
        ['a parent traversal', ['../x']],
        ['a traversal in the middle', ['a/../b']],
        ['a dot segment', ['a/./b']],
        ['the git directory', ['.git']],
        ['inside the git directory', ['a/.git/config']],
        ['a bare star', ['*']],
        ['a star as a whole segment', ['.beads/*']],
        ['a star in a directory', ['*/x.lock']],
        ['two stars', ['a/*x*']],
        ['a double star', ['a/**']],
        ['a question mark', ['a/x?']],
        ['a bracket', ['a/x[ab]']],
        ['a backslash', ['a\\b']],
        ['an empty entry', ['']],
        ['a doubled slash', ['a//b']],
        ['a variable', ['$HOME']],
        ['a space', ['a b']],
        ['a non-string', [5]],
        ['a duplicate once a trailing slash is normalised', ['a/x', 'a/x/']],
      ])('output_files refuses %s', (_n, list) => {
        const r = withOutputFiles(list, ['node_modules']);
        expect(r.ok).toBe(false);
        expect(r.approvalSet).toBeUndefined();
        expect(r.problems.join(' ')).toMatch(/output_files\[\d+\]/);
      });

      test.each([
        ['a string', '.beads/beads.db'],
        ['a map', { a: 1 }],
        ['a number', 5],
      ])('output_files refuses a value that is %s instead of a list', (_n, value) => {
        const r = withOutputFiles(value, ['node_modules']);
        expect(r.ok).toBe(false);
        expect(r.approvalSet).toBeUndefined();
        expect(r.problems).toContain('output_files: must be a list of repo-relative files');
      });

      test('output_files entries are matched exactly or by pattern, never as a directory prefix', () => {
        const paths = ['node_modules'];
        const files = ['.beads/beads.db', '.beads/.br-db-*.lock'];
        expect(isAllowedOutput('.beads/beads.db', paths, files)).toBe(true);
        expect(isAllowedOutput('.beads/.br-db-abc123.lock', paths, files)).toBe(true);
        expect(isAllowedOutput('.beads/beads.db/redirect', paths, files)).toBe(false);
        expect(isAllowedOutput('.beads/beads.db-wal/redirect', paths, files)).toBe(false);
        expect(isAllowedOutput('.beads/.br-db-abc.lock.evil', paths, files)).toBe(false);
      });

      test.each([
        ['a bare star', ['*']],
        ['a star as a whole segment', ['.beads/*']],
        ['a star in a directory', ['*/x.lock']],
        ['a star in a directory in the middle', ['a/*/x.lock']],
        ['two stars', ['a/*x*']],
        ['a double star', ['a/**']],
        ['a question mark', ['a/x?']],
        ['a bracket', ['a/x[ab]']],
      ])('is refused for %s', (_n, list) => {
        expect(withOutput(list).problems.length).toBeGreaterThan(0);
      });
    });

    test.each([
      ['an absolute path', ['/etc']],
      ['a parent traversal', ['../x']],
      ['a traversal in the middle', ['a/../b']],
      ['a dot segment', ['a/./b']],
      ['the git directory', ['.git']],
      ['inside the git directory', ['a/.git/hooks']],
      ['a glob', ['node_modules/**']],
      ['a bare star', ['*']],
      ['a backslash', ['a\\b']],
      ['an empty entry', ['']],
      ['a doubled slash', ['a//b']],
      ['a home shortcut', ['~/x']],
      ['a variable', ['$HOME']],
      ['a space', ['a b']],
      ['the repository root', ['.']],
      ['a non-string', [5]],
      ['a duplicate once normalised', ['a', 'a/']],
      ['not a list', 'node_modules'],
    ])('%s is refused', (_n, output_paths) => {
      const r = withOutput(output_paths);
      expect(r.ok).toBe(false);
      expect(r.approvalSet).toBeUndefined();
      expect(r.problems.join(' ')).toMatch(/output_paths/);
    });
  });
});
