'use strict';

/**
 * Documentation names the measurement (TRD-2026-e58625f1 TRD-011-TEST, PRD REQ-008).
 * The guide must name the bound script, the 10-second bound, a size in megabytes and an observed
 * time; the changelog must mention #634 in the section that holds the entry, found without
 * assuming that section's heading.
 */

const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const GUIDE = fs.readFileSync(path.join(REPO, 'docs', 'guides', 'lifecycle-report.md'), 'utf8');
const CHANGELOG = fs.readFileSync(path.join(REPO, 'CHANGELOG.md'), 'utf8');

function section(text, heading) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim() === heading);
  if (start < 0) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^## /.test(lines[i])) { end = i; break; }
  }
  return lines.slice(start, end).join('\n');
}

describe('lifecycle report guide: measured time bound', () => {
  const body = section(GUIDE, '## Measured time bound');

  test('guide has the section', () => {
    expect(body).not.toBe('');
  });

  test('guide names the script, the 10-second bound, a size in megabytes and an observed time', () => {
    expect(body).toMatch(/lifecycle-report-bound\.js/);
    expect(body).toMatch(/test:lifecycle-bound/);
    expect(body).toMatch(/10[- ]second|10 s\b/);
    expect(body).toMatch(/\b\d+\s?MB\b/);
    expect(body).toMatch(/\b\d+(\.\d+)? s \(\d+ ms\)/);
  });

  test('guide says what a partial source shows', () => {
    expect(body).toMatch(/partial/);
    expect(body).toMatch(/unknown/);
  });
});

describe('changelog references the issue', () => {
  test('the section holding the entry mentions #634, wherever it sits', () => {
    const lines = CHANGELOG.split('\n');
    const idx = lines.findIndex((l) => l.includes('#634'));
    expect(idx).toBeGreaterThan(-1);
    let h = idx;
    while (h >= 0 && !/^## /.test(lines[h])) h -= 1;
    expect(h).toBeGreaterThanOrEqual(0);
    let e = lines.length;
    for (let i = h + 1; i < lines.length; i += 1) {
      if (/^## /.test(lines[i])) { e = i; break; }
    }
    expect(lines.slice(h, e).join('\n')).toMatch(/#634/);
  });
});

describe('development package versions agree (TRD-013-TEST)', () => {
  const readJson = (...p) => JSON.parse(fs.readFileSync(path.join(REPO, ...p), 'utf8'));
  const marketplaceEntry = (file) => {
    const entries = readJson(file).plugins.filter((p) => p.name === 'ensemble-development');
    expect(entries).toHaveLength(1);
    return entries[0].version;
  };

  test('package.json, plugin.json, both marketplace entries and the vendored package.json are equal', () => {
    const versions = {
      'packages/development/package.json': readJson('packages', 'development', 'package.json').version,
      'packages/development/.claude-plugin/plugin.json': readJson('packages', 'development', '.claude-plugin', 'plugin.json').version,
      '.claude-plugin/marketplace.json': marketplaceEntry('.claude-plugin/marketplace.json'),
      'marketplace.json': marketplaceEntry('marketplace.json'),
      'packages/skills/ensemble/packages/development/package.json': readJson('packages', 'skills', 'ensemble', 'packages', 'development', 'package.json').version,
    };
    for (const v of Object.values(versions)) expect(v).toMatch(/^\d+\.\d+\.\d+$/);
    expect(new Set(Object.values(versions)).size).toBe(1);
  });
});
