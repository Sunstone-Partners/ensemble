'use strict';

/**
 * TRD-007-TEST (PRD AC-008-1): the contributor docs say who bumps versions and
 * rebuilds bundles, and when. Both CONTRIBUTING.md and docs/guides/release-prep.md
 * must name the release-prep step, the `dev` rule and the `main` rule.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const DOCS = {
  'CONTRIBUTING.md': read('CONTRIBUTING.md'),
  'docs/guides/release-prep.md': read('docs/guides/release-prep.md'),
};

describe.each(Object.entries(DOCS))('%s states the release flow (AC-008-1)', (name, text) => {
  test('names the release-prep step', () => {
    expect(text).toMatch(/release:prep/);
  });

  test('says release-prep bumps and rebuilds the bundle at release time, by a maintainer', () => {
    expect(text).toMatch(/release:prep[^.]*(release time|release is cut|per release)|(release time|release is cut)[^.]*release:prep/i);
    expect(text).toMatch(/release:prep[\s\S]{0,300}bundle|bundle[\s\S]{0,300}release:prep/i);
    expect(text).toMatch(/maintainer[\s\S]{0,300}release:prep|release:prep[\s\S]{0,300}maintainer/i);
  });

  test('dev rule: PRs into dev need no bump', () => {
    expect(text).toMatch(/PRs? into `dev`[^\n]*\bno\b[^\n]*bump|do not bump[^\n]*`dev`|PRs into `dev` need no bump/i);
  });

  test('main rule: a PR into main carries the bumps', () => {
    expect(text).toMatch(/PRs? into `main`[^\n]*(carr(y|ies)|must carry)[^\n]*bump/i);
  });
});
