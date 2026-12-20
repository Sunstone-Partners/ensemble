/**
 * Jest config for the development package.
 *
 * Many suites here spawn the real CLIs (kata-preflight, review-run-cli, toolchain-cli, ...) and wait for them. Jest's
 * default 5 s per-test timeout is enough on an idle machine but not when the whole repo's workers saturate it, so those
 * suites passed alone and timed out in a full `npm test` (issue #528). 60 s per test gives the spawn real headroom
 * without hiding a hang: a stuck process still fails, just later.
 */
module.exports = {
  testTimeout: 60000,
};
