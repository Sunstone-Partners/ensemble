'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const { build } = require('../release-spend-report');

test('aggregates harness cost and tokens by model', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-spend-report-'));
  try {
    fs.writeFileSync(path.join(dir, 'one.json'), JSON.stringify({ records: [{ arm: 'with-skill', model: 'sonnet', costUsd: 1, inputTokens: 10, outputTokens: 20, outcome: 'pass' }, { arm: 'with-skill', model: 'sonnet', costUsd: 1, inputTokens: 5, outputTokens: 15, outcome: 'pass' }] }));
    assert.deepEqual(build(dir), { schemaVersion: 2, provenance: { releaseVersion: 'unknown', sourceCommit: 'unknown', evalConfig: 'unknown' }, recordCount: 2, totalCostUsd: 2, judgeCostUsd: 0, modelUsage: { sonnet: { costUSD: 2, inputTokens: 15, outputTokens: 35, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, runs: 2 } } });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('rejects an empty results directory', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-spend-empty-'));
  try { assert.throws(() => build(dir), /empty spend report/); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
