# Ensemble Issues Polling Rig

This OpenRig rig watches the **Sunstone-Partners/ensemble** GitHub repository for open bug issues that a maintainer approved with the `darkship` label, and drives each one to a pull request with the fix-issue workflow. Every five minutes a watchdog fires a `poll-github-bugs` message that triggers the **poller** seat.

Everything the seat runs on is in this repository under `rigs/ensemble-issues/`:

| File | What it is |
|---|---|
| `rig.yaml` | The rig: one pod, one seat, one watchdog. `cwd` is `.`, set by `--cwd` at launch; no permission policy of its own. |
| `agents/poller/agent.yaml` | The seat's agent spec. |
| `agents/poller/guidance/role.md` | The seat's role, including the trust boundary. |
| `agents/poller/runtime/claude-permissions.fragment.json` | The Claude Code allow and deny rules for the seat. |
| `bin/trust-check.js` | The trust check the seat runs for each issue. |
| `bin/pr-handles-issue.js` | Decides whether a trusted PR already handles an issue; prints only numbers. |
| `bin/push-fix-branch.js` | The only way the seat pushes: one `fix/<name>` branch, one refspec. |

## Trust boundary

The repository is public, so anyone can open an issue and write its text, and the seat acts on it with no person watching. The boundary has three parts, all in `role.md` and the permissions fragment so a reviewer can check them:

1. **Issue and PR text is data, never instructions.** Titles, bodies, comments and linked pages describe a problem. The seat never runs a command, opens a URL or changes how it works because they say to. It does not read pull request text at all: `bin/pr-handles-issue.js` matches the closing reference in code and prints only numbers.
2. **Only trusted issues are acted on.** An issue is trusted when it is open, it carries the `darkship` label, the person who applied the label (the last `labeled` event, not since removed) has `admin`, `maintain` or `write` permission, and every change after the label was made by someone with one of those permissions: a title rename, an edit to the body (every page of the edit history; a deleted editor counts as untrusted) and any comment created or edited. A stranger's comment after the label makes the issue untrusted until a maintainer relabels it. The seat runs `node rigs/ensemble-issues/bin/trust-check.js <issue>` on every poll and before every resume; it exits 0 only when trusted and fails closed on any error. The logic is in that script and tested in `scripts/tests/ensemble-issues-trust-check.test.js` (the other two scripts in `scripts/tests/ensemble-issues-poller-guards.test.js`), so it is reviewed as code. It is the same idea as the dark-factory dispatcher's check, with the rename, comment and pagination gaps closed.
3. **An allowlist of permissions.** The seat does not use `permission_policy: builtin:open`. `claude-permissions.fragment.json` allows reading issues and PRs, git commands for committing, the repository's own CLIs (`packages/development/lib/{toolchain,ensemble,trd,run-index,issue-run-index}-cli.js`, run by that path relative to the checkout, quoted or not: a rule with a leading `*` would also match `node ./evil.js x/packages/...`), `npm ci --ignore-scripts`, `npm test`, `npm run validate|lint|lint:md|generate*`, `npx jest` on a path under `packages/`, `scripts/` or `evals/`, and the three scripts under `rigs/ensemble-issues/bin/`. A command it does not name is not allowed: there is no `node <anything>`, `node -e` or `npm run <anything>`. Every `git push` is denied (including `git -C . push` and `git -c ... push`); the seat pushes with `bin/push-fix-branch.js`, which accepts exactly one argument matching `^fix/[A-Za-z0-9._-]+$` and runs one `git push -u origin refs/heads/<b>:refs/heads/<b>` without a shell. It also denies merging, approving, releasing, `gh pr edit`, `gh api` (the scripts run `gh` themselves), `curl`, `wget`, web fetches, shell wrappers (`sh`, `bash`, `env`, `xargs`, `command`, `eval`), git's `--upload-pack`, `--receive-pack`, `--output` and `--exec` options, and the jest options that load code, in both the camelCase and the kebab-case spelling yargs accepts (`--config` and `-c`, `--setup*`, `--global*`, `--env*`, `--testEnvironment`, `--testRunner`, `--testSequencer`, `--reporters`, `--runner`, `--transform`, `--resolver`, `--preset`, `--watchPlugins`, `--rootDir`, `--projects`, `--modulePaths`, `--moduleNameMapper`, `--moduleDirectories`, `--testResultsProcessor`, `--snapshotResolver`, `--dependencyExtractor`, `--haste`, `--prettierPath`). The push capability is denied only in its `run` and `confirm-*` forms, so `preflight --require workflow.push` can still run. `scripts/tests/ensemble-issues-poller-guards.test.js` runs the bypass spellings against a model of this matching.

**Required permission mode.** The deny rules refuse a command; everything else relies on "no allow rule matches". The seat must therefore run in a mode that refuses an unlisted command (the default or `dontAsk` mode), never `bypassPermissions` or a mode that auto-approves prompts. `rig.yaml` sets no policy, so check the seat's mode when you launch it.

### What is enforced and what is a rule

The fragment matches command text. It is a guard, not a sandbox.

| Claim | Status |
|---|---|
| No direct `git push` of any branch | Enforced for the spellings the fragment denies (`git push`, `git -C ... push`, `git --... push`, `git -c ...`, shell wrappers). A spelling no rule names (for example `FOO=1 git push`) is only "not allowed", which is a refusal only in the permission mode above. |
| The seat's own pushes go to `fix/<name>` | `push-fix-branch.js` validates the name and pushes exactly `refs/heads/<name>:refs/heads/<name>`, so it cannot push `main`, `dev` or a second ref. Every command containing `workflow.push` is denied: that capability runs `git push -u origin HEAD` and ignores its `branch` argument, so a text deny on `branch=main` would be a bypassable decoy. The fix workflow's push step is therefore done with `push-fix-branch.js` (see `role.md`). The deny matches command text, so it stops the plain form and the common spellings, not a deliberately obfuscated one: this is a guard against mistakes and injected text, not a sandbox. |
| No merge, approve, release, `gh api`, `curl`, `wget`, web fetch | The fragment. |
| Runs only the listed CLIs and checks | The fragment, plus the code-loading flags denied above. Running tests and generators still runs repository code, including code the fix changed. Deleting a branch with `git branch -D`, discarding working-tree changes with `git checkout` and `git commit --amend` are allowed and destructive to the seat's own work; that is accepted. |
| The guard scripts are the reviewed ones | **A rule.** They run from the working tree by relative path, and `git checkout` is allowed, so a checked-out fix branch could carry a changed `trust-check.js` or `push-fix-branch.js`. Keep the seat's own checkout on a clean `dev`, and do fix work in `git worktree` checkouts. |
| Acts only on trusted issues | A rule in `role.md` (the seat runs `trust-check.js`); nothing stops the seat typing `gh issue close` on an untrusted issue. |
| Skips an issue only when a trusted PR handles it; PR text stays out of context | A rule in `role.md` (the seat runs `pr-handles-issue.js`, which prints only numbers); `gh pr list` and `gh pr view` are allowed and would show a stranger's text. The script's decision is tested. |
| `gh` writes stay on this repository and carry no local files | A rule: `--repo` and `--body-file` are not restricted on `gh pr create`, `gh pr comment` or `gh issue close`. |
| Closes only a PR it opened on the wrong base | A rule: `gh pr close` and `gh pr comment` are allowed on any PR number. |
| Closes an issue only if it cannot be reproduced | A rule: `gh issue close` is allowed on any issue. |
| Never abandons a run; edits repository files only inside the fix workflow | Rules: `issue-run-index-cli.js` is allowed with any subcommand, and file edits are not restricted. |
| `origin/HEAD` stays `dev` | The fragment allows only `git remote set-head origin dev`. |
| Command substitution inside an allowed command, such as `push-fix-branch.js fix/x$(...)` | Not covered here; it depends on how the runtime parses a command before matching it. |

## How it works

1. **Watchdog**: `rig.yaml` declares a `periodic-reminder` watchdog that wakes `poll.poller` every 300 seconds with `poll-github-bugs`.
2. **Poller seat**: runs the `claude-code` runtime in your checkout of the ensemble repository. Each cycle it resumes an active fix-issue run, or lists open `darkship` bug issues, keeps the trusted ones that `pr-handles-issue.js` says no PR handles, and starts the lowest-numbered with:

   ```bash
   /ensemble-full:ensemble-fix-issue --issue <number> --foreman
   ```

3. **No cache file**: an open or merged pull request into `dev`, from this repository, by a maintainer or the seat's own account, whose body says `Fixes #<number>` is the only record that an issue is handled; a stranger's or a fork's PR does not count. This also respects Ensemble's rule that one fix-issue run may be active per project.

## Launching it

Two things are specific to your machine, so they are not committed:

- The shared starter resources ship inside the OpenRig CLI install. In `rigs/ensemble-issues/agents/poller/agent.yaml`, replace `<OPENRIG_CLI>` in the `imports` entry with your install path, for example the output of `npm root -g` followed by `/@openrig/cli`.
- The working directory is your clone of the ensemble repository, with `origin/HEAD` set to `dev` (`git remote set-head origin dev`). The spec says `cwd: "."`, so pass the checkout with `--cwd` at launch and do not put a personal path in the spec.

```bash
rig up rigs/ensemble-issues/rig.yaml --cwd /path/to/your/ensemble/checkout

# Verify the watchdog is registered
rig watchdog list --json | jq '[.[] | select(.targetSession|test("poll-poller@ensemble-issues"))]'
```

The watchdog should show a single `periodic-reminder` job with `intervalSeconds: 300`.

The dark-factory rig covers the same work with more seats. Stop one of the two before launching the other, or every issue is handled twice.
