'use strict';

/**
 * TRD-012-TEST (AC-005-2): a detected stack yields proposed commands that are shown and
 * saved only on approval. Complements checks-propose.test.js (single-stack, no-write cases)
 * with: multi-stack detection, repeated runs staying write-free, and the approval step --
 * a proposal becomes active only once the user saves it, and then loads as-is.
 */

const fs = require('fs');
const path = require('path');
const { loadChecks, matchChecks } = require('../lib/checks');
const { makeCtx, makeRoot, runMain } = require('./helpers/engine-run');

const propose = (root) => runMain(['checks', 'propose'], makeCtx({ cwd: root }));
const checksFile = (root) => path.join(root, '.ensemble', 'checks.json');

function pythonAndRustRoot() {
  const root = makeRoot();
  fs.writeFileSync(path.join(root, 'pyproject.toml'), '[tool.ruff]\nline-length = 100\n');
  fs.writeFileSync(path.join(root, 'Cargo.toml'), '[package]\nname = "x"\n');
  return root;
}

describe('checks propose approval flow (AC-005-2)', () => {
  test('multiple detected stacks are all proposed, shown in the output', () => {
    const root = pythonAndRustRoot();
    const out = propose(root);
    expect(out.exitCode).toBe(0);
    const data = out.envelope.data;
    expect(data.stack).toEqual(expect.arrayContaining(['python', 'ruff', 'rust']));
    expect(data.proposed.checks.map((c) => c.name)).toEqual(['cargo-check', 'ruff', 'ruff-format', 'rustfmt']);
    expect(data.note).toMatch(/only after the user approves/);
  });

  test('proposing repeatedly never creates .ensemble or checks.json', () => {
    const root = pythonAndRustRoot();
    propose(root);
    propose(root);
    expect(fs.existsSync(path.join(root, '.ensemble'))).toBe(false);
    expect(loadChecks(root).status).toBe('absent');
  });

  test('before approval no check is active; after the user saves the proposal it is', () => {
    const root = pythonAndRustRoot();
    const { proposed } = propose(root).envelope.data;

    // Not approved yet: an edit to a matching file runs nothing.
    expect(matchChecks(loadChecks(root).checks, root, 'a.py')).toEqual([]);

    // Approval = the user (not propose) saving the shown proposal.
    fs.mkdirSync(path.dirname(checksFile(root)));
    fs.writeFileSync(checksFile(root), JSON.stringify(proposed, null, 2));

    const loaded = loadChecks(root);
    expect(loaded.status).toBe('ok');
    expect(matchChecks(loaded.checks, root, 'pkg/a.py').map((c) => c.name)).toEqual(['ruff', 'ruff-format']);
    expect(matchChecks(loaded.checks, root, 'src/lib.rs').map((c) => c.name)).toEqual(['cargo-check', 'rustfmt']);
  });

  test('proposing after approval leaves the saved file byte-identical', () => {
    const root = pythonAndRustRoot();
    fs.mkdirSync(path.dirname(checksFile(root)));
    const saved = '{"checks":[{"name":"mine","match":["*.py"],"run":["true"]}]}';
    fs.writeFileSync(checksFile(root), saved);
    propose(root);
    expect(fs.readFileSync(checksFile(root), 'utf8')).toBe(saved);
  });
});
