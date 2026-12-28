# Release preparation

`npm run release:prep` computes every version bump once, when a release is cut.
Contributors change content and do not bump; the maintainer runs this step.

## Who does what, and when

| Step | Who | When |
|------|-----|------|
| Change content in a PR into `dev` | Contributor | Every PR. No version edits. While `ENSEMBLE_BUNDLE_FRESHNESS` is the default `always`, a PR that changes bundle sources still commits a rebuilt bundle. |
| Check for colliding PRs (`npm run pr:overlap`) | Contributor | Optional, before opening or updating a PR. |
| Bump versions and rebuild the bundle (`npm run release:prep`) | Maintainer | At release time, on a branch from `dev`. |
| PR into `main` | Maintainer | Carries the bumps and any rebuilt bundle. The release-bump gate checks them. |

PRs into `dev` need no bump. A PR that still carries a bump from the old flow keeps
working.

## When to run it

Run it once per release, on a branch cut from `dev`, with a clean tree for the
version files. Review the diff and commit it as the release PR.

```bash
npm run release:prep:check   # report the plan, write nothing
npm run release:prep         # write the bumps
```

## Options

Pass options after `--`, for example `npm run release:prep -- --level minor`.

| Option | Effect |
|--------|--------|
| `--check` | Report the plan and write nothing. No bundle rebuild either. |
| `--level patch\|minor\|major` | Bump level. Default `patch`. |
| `--base <ref>` | Ref to diff against. Default `origin/main`, the base the release-bump gate uses. |

In CI the base ref needs full history (`fetch-depth: 0`).

## What it writes

A package counts as changed when its content changed since the base ref. For each
changed package it writes four fields:

- `packages/<name>/package.json`
- `packages/<name>/.claude-plugin/plugin.json`
- the package's entry in `marketplace.json`
- the package's entry in `.claude-plugin/marketplace.json`

It then writes the release set once: root `package.json`, `packages/full/package.json`,
`packages/full/.claude-plugin/plugin.json`, the top-level `marketplace.json` version,
the `ensemble-full` entry, and `package-lock.json`.

Behavior to know about:

- **Idempotent.** A field that already differs from the base ref counts as bumped, so
  a second run with no new change writes nothing.
- **Refuses on dirty version files.** If a version file has uncommitted edits that
  the script did not make, it stops. Commit or discard them and re-run.
- **Version change without content change** is a warning, never a failure.
- **`packages/pi`** is bumped by `scripts/bump-pi-version-if-changed.js`, which the
  script runs with `ENSEMBLE_RELEASE_PREP=1`. Only `release:prep` sets that variable,
  so `npm run generate:pi` on a normal PR does not bump Pi.
- **Exit code** is 0 on success (and with `--check`), 1 when it refuses or fails.

## Bundle rebuild

The `lifecycle-claude` bundle (`packages/lifecycle-claude/bundle`) is rebuilt once,
by `release:prep`, when any input changed since the base ref:

- `packages/lifecycle-claude/src/`
- `packages/lifecycle-claude/scripts/build.mjs`
- `packages/lifecycle-claude/bundle/BUN_VERSION`
- `package-lock.json` and `packages/agent-core/package.json` (a dependency bump changes the bundled bytes)
- `packages/agent-core/src/index.ts`, `packages/agent-core/src/type-guards.ts` and
  `packages/agent-core/src/new-feature/types.ts`
- `packages/agent-core/src/lifecycle-hooks/`
- `packages/pi-extension/src/lifecycle/`

The rebuild runs before any version is written. If it fails, the run stops and no
version file is written. A rebuild that changes the bundle counts as a content change
to `lifecycle-claude`.

## Bundle freshness policy

The `lifecycle-claude` test that compares the committed bundle with a fresh build is
governed by a policy:

- `always`: compare on every run. This is the **default** and today's behavior.
- `release`: compare only where the bundle ships: on a push to `dev` or `main`, and on a
  pull request whose base is not `dev` (a PR into `main`, or onto any other base). It
  skips the comparison on a PR into `dev`, and on a push to any other branch, so such a
  PR is not forced to rebuild the bundle when another PR merged first.

The policy is decided by
`packages/lifecycle-claude/tests/helpers/bundle-freshness-policy.js` (TRD-004). Set it
with the environment variable `ENSEMBLE_BUNDLE_FRESHNESS`, whose values are `always`
and `release`. For example, set `ENSEMBLE_BUNDLE_FRESHNESS=release` in the workflow
`env:` block of the test job.

Unset or empty means `always`. An unrecognised value also means `always`, so a typo
never relaxes the guard. Under `release`, a run outside CI, or on any event the helper
does not recognise, still compares. Until the maintainer records a decision in the
PRD (REQ-003), keep the default `always`.

## `pr:overlap`

`npm run pr:overlap` lists open PRs into `dev` that change the same files as your
current branch and classes each overlap as `version`, `marketplace`, `bundle`,
`mirror` (generated Pi, Codex and OpenCode output) or `content`, with a next step for
each. It reads open PRs with `gh pr list`, is informational only, and always exits 0,
including when `gh` is missing or unauthenticated. `gh` returns a capped file list per
PR, so very large PRs may be truncated.

## Note for the maintainer

`CLAUDE.md`, section "Versions", still says "Bump per changed package". That no
longer matches the flow. Update it in the same release that ships `release:prep`.
