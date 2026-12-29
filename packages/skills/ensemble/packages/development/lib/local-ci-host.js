'use strict';

/**
 * The host the local CI gate talks to, when it is not GitHub (issue #794, part 2).
 *
 * `local-ci-cli.js` reads and posts through `gh` by default. `hostFor(repoRoot)` returns the
 * replacements for those calls when the checkout's own `origin` matches the detect pattern of an
 * installed host adapter that declares every capability in `NEEDED`, and null otherwise. The GitHub
 * adapter declares none of them, so a GitHub checkout always gets null and keeps the `gh` calls.
 *
 * TRUST: the choice comes from the maintainer's `origin`, never from the payload or from
 * `.ensemble/toolchain.yaml`, which the PR head can edit. No adapter code is loaded from the
 * repository: repo-local adapters and the repository's own `packages/` are not considered.
 *
 * FAIL CLOSED: a capability that fails is a failed lookup or a status that was not published,
 * which the gate already refuses on. Accepting hosted CI results is GitHub Actions only.
 */

const { spawnSync } = require('child_process');
const { redact, STATES, MAX_DESCRIPTION } = require('./local-ci-status');

const NEEDED = ['host.change-request-head', 'host.commit-status-list', 'host.commit-status-create'];

function originUrl(repoRoot) {
  const r = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: repoRoot, encoding: 'utf8' });
  if (r.status !== 0) return null;
  // A token written into the URL must not reach a command line.
  return r.stdout.trim().replace(/^(https?:\/\/)[^/@]*@/i, '$1') || null;
}

/** The installed host adapter for `url` that can serve the gate: `{manifest, dir}` or null. */
function findAdapter(url, repoRoot, env) {
  const fs = require('fs');
  const path = require('path');
  const yaml = require('js-yaml');
  const { discoverAdapters } = require('./toolchain/adapters');
  const { testRemoteUrlPattern } = require('./toolchain/detect');
  for (const { origin, dir } of discoverAdapters({ projectRoot: repoRoot, env, untrustedProjectRoot: true })) {
    if (origin === 'repo-local') continue;
    try {
      const manifest = yaml.load(fs.readFileSync(path.join(dir, 'adapter.yaml'), 'utf8'));
      if (!manifest.categories.includes('host') || !NEEDED.every((id) => manifest.capabilities[id])) continue;
      if (manifest.detect.some((d) => d.signal === 'remote_url_matches' && testRemoteUrlPattern(d.pattern, url))) return { manifest, dir };
    } catch (_err) {
      // An adapter that cannot be read serves nobody. It must not stop the gate of a repository on another host.
    }
  }
  return null;
}

/**
 * @param {string} repoRoot the maintainer's checkout
 * @param {{env?: NodeJS.ProcessEnv, url?: string|null, adapter?: object|null, runCapability?: Function}} [options] for tests
 * @returns {null | {hostName: string, prInfo: Function, commitStatuses: Function, postStatus: Function, pullRequestUrl: Function, ghApi: Function}}
 */
function hostFor(repoRoot, options = {}) {
  const env = options.env || process.env;
  const url = options.url === undefined ? originUrl(repoRoot) : options.url;
  if (!url) return null;
  const adapter = options.adapter === undefined ? findAdapter(url, repoRoot, env) : options.adapter;
  if (!adapter) return null;
  const runCapability = options.runCapability || require('./toolchain/runner').runCapabilitySync;
  const run = (capability, args) => {
    const result = runCapability(adapter.manifest, capability, { repository: url, ...args }, {
      parentEnv: env, adapterDir: adapter.dir, execFileOptions: { cwd: repoRoot }
    });
    if (result && result.ok === true) return { ok: true, data: result.data };
    return { ok: false, error: redact(String((result && result.error && result.error.message) || `${capability} gave no answer`), env) };
  };
  const urls = new Map();

  return {
    hostName: adapter.manifest.adapter,

    prInfo: ({ repo, pr }) => {
      const got = run('host.change-request-head', { id: String(pr) });
      if (!got.ok) return got;
      const { repository, url: page, state, baseBranch, headSha } = got.data;
      if (String(repo).toLowerCase() !== String(repository).toLowerCase()) {
        return { ok: false, error: `repo ${JSON.stringify(repo)} is not this checkout's repository; pass ${JSON.stringify(repository)}` };
      }
      urls.set(pr, page);
      return { ok: true, info: { baseRefName: baseBranch, headRefOid: headSha, state: String(state).toUpperCase() } };
    },

    /** The commit's statuses, newest first, in the shape GitHub's list has. */
    commitStatuses: (sha) => {
      const got = run('host.commit-status-list', { commit: sha });
      return got.ok ? { ok: true, json: got.data.items } : got;
    },

    postStatus: ({ repo, sha, state, context, description, targetUrl } = {}) => {
      const refuse = (reason) => ({ published: false, reason });
      if (!STATES.includes(state)) return refuse(`state must be one of ${STATES.join(', ')}`);
      if (typeof description !== 'string' || description === '' || description.length > MAX_DESCRIPTION) {
        return refuse(`description must be text of at most ${MAX_DESCRIPTION} characters`);
      }
      const got = run('host.commit-status-create', { commit: sha, state, context, description, targetUrl: targetUrl || url });
      if (!got.ok) return refuse(got.error);
      // The answer must be the status that was asked for: a success is only claimed by posting it.
      if (got.data.state !== state || got.data.context !== context || got.data.description !== description) {
        return refuse('the host stored a different status from the one posted');
      }
      return { published: true, repo, sha, state, context, id: got.data.id };
    },

    pullRequestUrl: (pr) => urls.get(pr),

    ghApi: () => ({ ok: false, error: 'hosted CI results can only be read from GitHub Actions' })
  };
}

module.exports = { hostFor, NEEDED };
