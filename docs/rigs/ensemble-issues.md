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
3. **An allowlist of permissions.** The seat does not use `permission_policy: builtin:open`. `claude-permissions.fragment.json` allows reading issues and PRs, git commands for committing, the repository's own CLIs (`packages/development/lib/{toolchain,ensemble,trd,run-index,issue-run-index}-cli.js`), `npm ci`, `npm test`, `npm run validate|lint|lint:md|generate*`, `npx jest` on a path under `packages/`, `scripts/` or `evals/`, and the three scripts under `rigs/ensemble-issues/bin/`. A command it does not name is not allowed: there is no `node <anything>`, `node -e` or `npm run <anything>`. Every `git push` is denied, including `git -C . push` and `git -c ... push`; the seat pushes with `bin/push-fix-branch.js`, which accepts exactly one argument matching `^fix/[A-Za-z0-9._-]+$` and runs one `git push -u origin refs/heads/<b>:refs/heads/<b>` without a shell. It also denies merging, approving, releasing, `gh pr edit`, `gh api` (the scripts run `gh` themselves), `curl`, `wget` and web fetches. `scripts/tests/ensemble-issues-poller-guards.test.js` runs the bypass spellings against a model of this matching.

### What is enforced and what is a rule

The fragment matches command text. It is a guard, not a sandbox.

| Claim | Enforced by |
|---|---|
| Pushes only `fix/<name>` | The fragment (all other `git push` spellings denied) and `push-fix-branch.js` (validates the name). The fix workflow's own push runs inside the toolchain CLI, not the seat's shell. |
| No merge, approve, release, `gh api`, `curl`, `wget`, web fetch | The fragment. |
| Runs only the listed CLIs and checks | The fragment. Running tests and generators still runs repository code, including code the fix changed. |
| Acts only on trusted issues | A rule in `role.md` (the seat runs `trust-check.js`); nothing stops the seat typing `gh issue close` on an untrusted issue. |
| Skips an issue only when a trusted PR handles it | A rule in `role.md` (the seat runs `pr-handles-issue.js`); the script's decision is tested. |
| Closes only a PR it opened on the wrong base | A rule: `gh pr close` and `gh pr comment` are allowed on any PR number. |
| Closes an issue only if it cannot be reproduced | A rule: `gh issue close` is allowed on any issue. |
| Edits repository files only inside the fix workflow | A rule: file edits are not restricted. |
| Command substitution in an allowed command, such as `push-fix-branch.js fix/x$(...)` | Not covered here; it depends on how the runtime parses a command before matching it. |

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
