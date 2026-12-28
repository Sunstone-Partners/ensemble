'use strict';

/**
 * The generate-docs skill has to carry the preflight run id on every toolchain call after preflight. The toolchain refuses a
 * side-effecting capability (upsert, remove, publish) that names no run with a passing preflight record, so a skill that leaves the
 * id out lists and plans correctly and then publishes nothing.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SKILL = path.resolve(__dirname, '../skills/ensemble-generate-docs/SKILL.md');
const CLI = path.resolve(__dirname, '../lib/toolchain-cli.js');

const DOCUMENT = '---\nschemaVersion: "1.0"\nkey: sign-in\nkind: user-guide\naudience: [end-user]\ntitle: Sign in\n---\n\nChoose Sign in.\n';

describe('ensemble-generate-docs: the preflight run id', () => {
  const text = fs.readFileSync(SKILL, 'utf8');
  const calls = text.split('\n').flatMap((line) => line.match(/node "\$TOOLCHAIN_CLI" [a-z-]+ docs-site\.[a-z]+[^.;]*/g) || []);

  test('the skill takes RUN_ID from the preflight result', () => {
    expect(text).toMatch(/preflight --require docs-site\.list --require docs-site\.upsert[^\n]*RUN_ID is its `runId`/);
  });

  test('every run, confirm-status and confirm-record call names the run', () => {
    expect(calls.map((call) => call.split(' ').slice(2, 4).join(' ')).sort()).toEqual([
      'confirm-record docs-site.upsert', 'confirm-status docs-site.upsert', 'run docs-site.describe', 'run docs-site.list',
      'run docs-site.publish', 'run docs-site.remove', 'run docs-site.upsert', 'run docs-site.validate',
    ]);
    for (const call of calls) expect(call).toContain('--run-id "$RUN_ID"');
  });

  describe('against the folder adapter', () => {
    let project;
    const cli = (...args) => {
      const r = spawnSync(process.execPath, [CLI, ...args, '--json'], {
        cwd: project, encoding: 'utf8', env: { ...process.env, XDG_CONFIG_HOME: path.join(project, '.xdg'), ENSEMBLE_NON_INTERACTIVE: '1' },
      });
      return JSON.parse(r.stdout);
    };
    const upsert = (...extra) => cli('run', 'docs-site.upsert', ...extra, '--arg', 'project=demo', '--arg', 'file=sign-in.md', '--arg', 'key=sign-in',
      '--arg', 'kind=user-guide', '--arg', `contentHash=${'a'.repeat(64)}`);

    beforeEach(() => {
      project = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-run-id-'));
      spawnSync('git', ['init', '-q', '.'], { cwd: project });
      fs.writeFileSync(path.join(project, 'sign-in.md'), DOCUMENT);
    });
    afterEach(() => fs.rmSync(project, { recursive: true, force: true }));

    test('an upsert that names no run is refused and writes nothing', () => {
      expect(cli('preflight', '--require', 'docs-site.list', '--require', 'docs-site.upsert').ok).toBe(true);
      const result = upsert();
      expect(result.ok).toBe(false);
      expect(result.error.code).toBe('PREFLIGHT_REQUIRED');
      expect(fs.existsSync(path.join(project, 'docs/generated'))).toBe(false);
    });

    test('the same upsert with the preflight run id publishes the document', () => {
      const { runId } = cli('preflight', '--require', 'docs-site.list', '--require', 'docs-site.upsert');
      const result = upsert('--run-id', runId);
      expect(result).toMatchObject({ ok: true, adapter: 'folder', data: { key: 'sign-in', action: 'created' } });
      expect(fs.existsSync(path.join(project, 'docs/generated/user-guide/sign-in.md'))).toBe(true);
    });
  });
});
