'use strict';

/** TRD-001-TEST: usage source registry with read / not-read status (PRD REQ-001). Synthetic fixtures only. */

const path = require('path');
const os = require('os');
const us = require('../lib/lifecycle-usage-sources');

const SESSION_DIR = path.join(__dirname, 'fixtures', 'lifecycle-usage', 'proj');
const RUNTIMES = ['Claude Code', 'Codex', 'OpenCode', 'Pi', 'OMP', 'Foreman'];
const NOT_READ = ['Codex', 'OpenCode', 'Pi', 'OMP', 'Foreman'];

describe('readUsageSources', () => {
  test('one entry per registered runtime, in registry order', () => {
    const r = us.readUsageSources({ sessionDir: SESSION_DIR });
    expect(r.sources.map(s => s.runtime)).toEqual(RUNTIMES);
    expect(us.USAGE_SOURCE_RUNTIMES).toEqual(RUNTIMES);
  });

  test('a runtime with no reader is not-read with the fixed sentence and no records', () => {
    const r = us.readUsageSources({ sessionDir: SESSION_DIR });
    for (const name of NOT_READ) {
      const s = r.sources.find(x => x.runtime === name);
      expect(s).toEqual({ runtime: name, status: 'not-read', reason: `no verified usage record for ${name}` });
    }
  });

  test('Claude Code with opened records is read and contributes records', () => {
    const r = us.readUsageSources({ sessionDir: SESSION_DIR });
    const s = r.sources.find(x => x.runtime === 'Claude Code');
    expect(s).toEqual({ runtime: 'Claude Code', status: 'read' });
    expect(r.records.length).toBeGreaterThan(0);
  });

  test('Claude Code stays read when no record falls in the window', () => {
    const r = us.readUsageSources({ sessionDir: SESSION_DIR, windowStartMs: Date.parse('2001-01-01T00:00:00Z'), windowEndMs: Date.parse('2001-01-02T00:00:00Z') });
    expect(r.sources.find(x => x.runtime === 'Claude Code').status).toBe('read');
  });

  test('Claude Code with a missing session directory is not-read with a reason and no zero cost', () => {
    const r = us.readUsageSources({ sessionDir: path.join(os.tmpdir(), 'no-such-dir-xyz') });
    const s = r.sources.find(x => x.runtime === 'Claude Code');
    expect(s.status).toBe('not-read');
    expect(s.reason).toBe('session directory not found');
    expect(r.records).toEqual([]);
  });

  test('no reason or note contains an absolute path or the home directory', () => {
    const r = us.readUsageSources({ sessionDir: path.join(os.homedir(), 'no-such-dir-xyz') });
    for (const s of r.sources) {
      if (s.reason) {
        expect(s.reason).not.toContain(os.homedir());
        expect(s.reason).not.toMatch(/(^|\s)\/[A-Za-z0-9._-]+\//);
      }
    }
  });
});
