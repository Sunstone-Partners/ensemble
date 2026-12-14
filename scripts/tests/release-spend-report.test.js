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
    fs.writeFileSync(path.join(dir, 'one.json'), JSON.stringify({ totalCostUsd: 2, records: [{ model: 'sonnet', costUsd: 1, durationMs: 1 }, { model: 'sonnet', costUsd: 1 }] }));
    assert.deepEqual(build(dir), { schemaVersion: 1, totalCostUsd: 2, modelUsage: { sonnet: { costUSD: 2, inputTokens: 0, outputTokens: 0 } } });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
