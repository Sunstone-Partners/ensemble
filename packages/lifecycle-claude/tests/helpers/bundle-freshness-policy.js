'use strict';
/**
 * Bundle freshness policy (TRD-004, REQ-003).
 *
 * Decides whether the lifecycle-claude test "committed bundle equals a fresh build"
 * must really compare.
 *
 * Setting: environment variable ENSEMBLE_BUNDLE_FRESHNESS
 *   always   Compare on every run. This is the DEFAULT and today's behaviour.
 *   release  Compare on:
 *              - a push to `dev` or `main`
 *              - a pull_request / pull_request_target whose base is not `dev`
 *                (a PR into `main`, onto any other base, or with no base)
 *            Skip the comparison on a PR into `dev` and on a push to any other
 *            branch, so a PR into `dev` need not rebuild the bundle when another
 *            PR merged first.
 *
 * Unset or empty means `always`. An unrecognised value also means `always`
 * (fail closed: a typo never relaxes the guard). Under `release`, anything that is
 * not a recognised CI event (including a local run with no GITHUB_EVENT_NAME) also
 * compares, so local developers keep the guard.
 *
 * Do not switch the default to `release` until the maintainer records a decision
 * in the PRD (REQ-003 open question).
 */

const SETTING = 'ENSEMBLE_BUNDLE_FRESHNESS';
const RELEASE_BRANCHES = ['dev', 'main'];

/** @param {Record<string, string|undefined>} [env] @returns {'always'|'release'} */
function resolvePolicy(env = process.env) {
  const raw = String(env[SETTING] || '').trim().toLowerCase();
  return raw === 'release' ? 'release' : 'always';
}

/** @param {Record<string, string|undefined>} [env] @returns {boolean} */
function shouldCompareBundle(env = process.env) {
  if (resolvePolicy(env) === 'always') return true;
  const event = env.GITHUB_EVENT_NAME;
  if (event === 'push') return RELEASE_BRANCHES.includes(env.GITHUB_REF_NAME);
  if (event === 'pull_request' || event === 'pull_request_target') {
    // A PR into dev is the only relaxed case; any other base (or a missing one) compares.
    return env.GITHUB_BASE_REF !== 'dev';
  }
  return true;
}

module.exports = { SETTING, resolvePolicy, shouldCompareBundle };
