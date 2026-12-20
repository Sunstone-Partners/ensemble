'use strict';

/**
 * Issue #528: the process-spawning suites (kata-preflight, review-run-cli, ...) timed out under the parallel
 * `npm test` because the package ran with jest's default 5 s per-test timeout. Pin the headroom so it cannot be
 * dropped silently.
 */

const config = require('../jest.config.js');

describe('development package jest config (#528)', () => {
  test('gives spawn-heavy tests at least 30 s each', () => {
    expect(config.testTimeout).toBeGreaterThanOrEqual(30000);
  });

  test('keeps a finite ceiling so a hung CLI still fails', () => {
    expect(config.testTimeout).toBeLessThanOrEqual(300000);
  });

  test('does not narrow test discovery', () => {
    expect(config.testMatch).toBeUndefined();
    expect(config.roots).toBeUndefined();
    expect(config.testPathIgnorePatterns).toBeUndefined();
  });
});
