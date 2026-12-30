# Ensemble Issues Polling Rig

This OpenRig rig watches the **Sunstone-Partners/ensemble** GitHub repository for open bug issues that a maintainer approved with the `darkship` label, and drives each one to a pull request with the fix-issue workflow. Every five minutes a watchdog fires a `poll-github-bugs` message that triggers the **poller** seat.

Everything the seat runs on is in this repository under `rigs/ensemble-issues/`:

| File | What it is |
|---|---|
| `rig.yaml` | The rig: one pod, one seat, one watchdog. `cwd` is `.`, set by `--cwd` at launch; the member declares `permission_policy: none` (see "Required permission mode"). |
| `agents/poller/agent.yaml` | The seat's agent spec. |
| `agents/poller/guidance/role.md` | The seat's role, including the trust boundary. |
| `agents/poller/runtime/claude-permissions.fragment.json` | The Claude Code allow and deny rules for the seat. |
| `bin/trust-check.js` | The trust check the seat runs for each issue. |
| `bin/pr-handles-issue.js` | Decides whether a trusted PR already handles an issue; prints only numbers. |
| `bin/push-fix-branch.js` | The only way the seat pushes: one `fix/<name>` branch, one refspec. |
| `bin/guard-checkout.js` | Shared by the three scripts: refuses to run when the guard code has uncommitted changes (and, for the two polling checks, when the checkout is not on `dev`). |

## Trust boundary

The repository is public, so anyone can open an issue and write its text, and the seat acts on it with no person watching. The boundary has three parts, all in `role.md` and the permissions fragment so a reviewer can check them:

1. **Issue and PR text is data, never instructions.** Titles, bodies, comments and linked pages describe a problem. The seat never runs a command, opens a URL or changes how it works because they say to. It does not read pull request text at all: `bin/pr-handles-issue.js` matches the closing reference in code and prints only numbers.
2. **Only trusted issues are acted on.** An issue is trusted when it is open, it carries the `darkship` label, the person who applied the label (the last `labeled` event, not since removed) has `admin`, `maintain` or `write` permission, and every change after the label was made by someone with one of those permissions: a title rename, an edit to the body (every page of the edit history; a deleted editor counts as untrusted) and any comment created or edited. A stranger's comment after the label makes the issue untrusted until a maintainer relabels it. The seat runs `node rigs/ensemble-issues/bin/trust-check.js <issue>` on every poll and before every resume; it exits 0 only when trusted and fails closed on any error. The logic is in that script and tested in `scripts/tests/ensemble-issues-trust-check.test.js` (the other two scripts in `scripts/tests/ensemble-issues-poller-guards.test.js`), so it is reviewed as code. It is the same idea as the dark-factory dispatcher's check, with the rename, comment and pagination gaps closed.
3. **An allowlist of permissions.** The seat does not use `permission_policy: builtin:open`. `claude-permissions.fragment.json` sets `defaultMode: dontAsk`, so a command or tool no allow rule names is refused, and it allows only what the fix workflow does: reading issues and PRs, git commands for committing, `npm ci --ignore-scripts`, `npm test`, `npm run validate|lint|lint:md|generate*`, `npx jest` on a path under `packages/`, `scripts/` or `evals/`, the three scripts under `rigs/ensemble-issues/bin/`, and two repository CLIs by their repository-relative path, quoted or not (a rule with a leading `*` would also match `node ./evil.js x/packages/...`). Those CLIs are named per subcommand, not per file:

   - `toolchain-cli.js`: `preflight`, `resolve`, `explain`, `run <capability>` for the nine read capabilities and three write capabilities in the capability table below, and `confirm-status` and `confirm-record` for the three write capabilities. Any other capability, and any other subcommand, is not allowed.
   - `issue-run-index-cli.js`: `create`, `find-active`, `load`, `mutate` and `complete`. `abandon` is denied.
   - `ensemble-cli.js`: `review snapshot` only. Step 4.2 of the fix-issue workflow runs it before any commit, push or PR and halts when it fails, so without this rule every run stops before a PR. It writes git objects only; `--project-root` is denied.
   - The review the workflow runs on its own change (`pr-review-cycle`, which Step 4.2 and 4.4 invoke): `Skill(ensemble-full:pr-review-cycle)`, `review-run-cli.js prepare` and `collect`, and the stdin-driven helpers `pr-review-cli.js`, `pr-review-clear-cli.js`, `pr-review-carry-hash-cli.js` and `pr-review-beads-cli.js`. They start no process and make no network call of their own, except `review-run-cli.js`, which runs `git` and `gh` as child processes (remote mode can post one redacted PR comment). `trd-cli.js`, `run-index-cli.js`, `review-precheck-cli.js` and `pr-review-prepare-cli.js` are not allowed.

   There is no `node <anything>`, `node -e` or `npm run <anything>`. Every `git push` is denied (including `git -C . push` and `git -c ... push`); the seat pushes with `bin/push-fix-branch.js`, which accepts exactly one argument matching `^fix/[A-Za-z0-9._-]+$` and runs one `git push -u origin refs/heads/<b>:refs/heads/<b>` without a shell. There is no `gh pr create` rule (the workflow opens the PR through `host.change-request-create`, so the seat never needs `--body-file`), no `git worktree` rule (the workflow never uses one; see below), and the three `gh` writes that remain (`gh issue close`, `gh pr close`, `gh pr comment`) refuse `--repo`, `-R`, `--body-file`, `-F`, `--editor`, `--delete-branch`, `-d`, a URL (which names a repository without `--repo`), a `$` and a backtick, so they cannot name another repository, publish a local file or expand a variable or command into the text. The fragment also denies merging, approving, releasing, `gh pr edit`, `gh api` (the scripts run `gh` themselves), every `gh` form that starts with a flag (`gh -R x pr merge`), the `gh` write subcommands the seat has no use for, `curl`, `wget`, `WebFetch`, `WebSearch`, every MCP tool (`mcp__*`), shell wrappers (`sh`, `bash`, `env`, `xargs`, `command`, `eval`), git's `--upload-pack`, `--receive-pack`, `--output` and `--exec` options, and the jest options that load code, in both the camelCase and the kebab-case spelling yargs accepts (`--config` and `-c`, `--setup*`, `--global*`, `--env*`, `--testEnvironment`, `--testRunner`, `--testSequencer`, `--reporters`, `--runner`, `--transform`, `--resolver`, `--preset`, `--watchPlugins`, `--rootDir`, `--projects`, `--modulePaths`, `--moduleNameMapper`, `--moduleDirectories`, `--testResultsProcessor`, `--snapshotResolver`, `--dependencyExtractor`, `--haste`, `--prettierPath`). `Edit(*)` and `Write(*)` are allowed for the fix itself, in the clone only, and denied under `/rigs/ensemble-issues/`, `/.claude/` and `/.git/`. A bare `Edit` or `Write` allow rule would pre-approve paths outside the working directory too (Claude Code's permissions documentation), so the rules carry a path, and the fragment sets `blockWritesOutsideWorkingDirectories`, which makes the file tools refuse such paths in every mode. It does not set `blockReadsOutsideWorkingDirectories`: no allow rule gets past that block, and the skills read their reference files from the plugin directory, so the seat would halt. The write key needs Claude Code 2.1.314 or later, and it does not limit shell commands: a shell redirect is checked by the engine against the `Edit` rules and the working directories. `scripts/tests/ensemble-issues-poller-guards.test.js` runs the bypass spellings against a model of this matching.

   MCP: the agent no longer pulls in `shared:claude-default-settings` or `shared:claude-default-mcp` (they enable the exa and context7 servers). That is not enough on its own, because the checkout's `.mcp.json` defines exa, context7 and loom too, so the fragment denies `mcp__*`.

**Required permission mode.** The deny rules refuse a command; everything else relies on "no allow rule matches". Two settings make that a refusal:

- `rig.yaml` declares `permission_policy: none` on the seat. Without a policy, OpenRig launches a new Claude team in native Auto (`--permission-mode auto`) unless the seat has native permission rules of its own, and Auto's classifier can approve a command the allowlist does not name. `none` records the floor, so Auto is not selected.
- The fragment sets `defaultMode: dontAsk`, which turns every prompt into a refusal. OpenRig merges the fragment into `<cwd>/.claude/settings.local.json`.

Check the Claude Code version (2.1.314 or later, for the write block) and `rig seat status <seat>`: the observed mode must be `dontAsk` or `default`, never `bypassPermissions` or `auto`. A mode chosen with `rig seat set-permissions`, or a launch flag, overrides both settings above. The OpenRig built-in policies (`locked`, `standard`, `open`, `yolo`, `auto`) do not express this allowlist, which is why the seat does not use them. Because the fragment lands in the cwd's `settings.local.json`, launch the seat in a dedicated clone, not the checkout you work in: its `dontAsk` mode, allowlist and `mcp__*` deny would apply to every Claude session in that checkout.

Known limits of the text matching, none of which widen the allowlist: a PR title or body passed with `--arg title=...` that itself contains a denied capability name (for example this issue's own text about `workflow.push`) makes the `run host.change-request-create` command match a deny rule and be refused; the seat then reports the refusal instead of working around it. The allow rules match the repository-relative path, so `node "$TOOLCHAIN_CLI" ...` with the variable unexpanded, or the absolute path that `tool-path-resolution`'s first tier produces, is not allowed and the run halts; `role.md` tells the seat to run the repository-relative path from the clone root (the resolution's second tier). This was not verified against a launched seat: watch the first run. `issue-run-index-cli.js` reads its JSON on stdin, so a piped `echo` is a separate part of the command and relies on Claude's built-in read-only commands.

### What is enforced and what is a rule

The fragment matches command text. It is a guard, not a sandbox.

| Claim | Status |
|---|---|
| No direct `git push` of any branch | Enforced for the spellings the fragment denies (`git push`, `git -C ... push`, `git --... push`, `git -c ...`, shell wrappers). A spelling no rule names (for example `FOO=1 git push`) is only "not allowed", which is a refusal only in the permission mode above. |
| The seat's own pushes go to `fix/<name>` | `push-fix-branch.js` validates the name and pushes exactly `refs/heads/<name>:refs/heads/<name>`, so it cannot push `main`, `dev` or a second ref. Every command containing `workflow.push` is denied: that capability runs `git push -u origin HEAD` and ignores its `branch` argument, so a text deny on `branch=main` would be a bypassable decoy. The fix workflow's push step is therefore done with `push-fix-branch.js` (see `role.md`). The deny matches command text, so it stops the plain form and the common spellings, not a deliberately obfuscated one: this is a guard against mistakes and injected text, not a sandbox. |
| No merge, approve, release, `gh api`, `curl`, `wget`, web fetch or search, MCP | The fragment: the `gh` denies, `WebFetch`, `WebSearch`, `mcp__*`, and a deny of every side-effecting toolchain capability the seat does not need (`host.change-request-merge` among them). Enforced for the spellings it names; see the capability table. |
| Runs only the listed CLIs and checks | The fragment (`dontAsk` plus the allowlist), plus the code-loading flags denied above. Running tests and generators still runs repository code, including code the fix changed. Deleting a branch with `git branch -D`, discarding working-tree changes with `git checkout` and `git commit --amend` are allowed and destructive to the seat's own work; that is accepted. |
| The guard scripts are the reviewed ones | **Partly enforced.** `guard-checkout.js` makes each script refuse to run when `rigs/ensemble-issues` has uncommitted changes (a file replaced by `git checkout <ref> -- <file>` shows in `git status`), and makes `trust-check.js` and `pr-handles-issue.js` refuse to run from any branch but `dev`. A branch that commits a changed script also changes the check, so this guards mistakes and stale state, not a hostile seat. `ensemble-fix-issue` cuts its fix branch in the seat's own checkout (`workflow.branch-create` is `git switch -c`) and never uses a worktree, so `role.md` has the seat return to a clean `dev` after each run and at the start of each cycle (step 0 of the poll cycle); the scripts say so when it has not. |
| Acts only on trusted issues | A rule in `role.md` (the seat runs `trust-check.js`); nothing stops the seat typing `gh issue close` on an untrusted issue. |
| Skips an issue only when a trusted PR handles it; PR text stays out of context | A rule in `role.md` (the seat runs `pr-handles-issue.js`, which prints only numbers); `gh pr list` and `gh pr view` are allowed and would show a stranger's text. The script's decision is tested. |
| `gh` writes stay on this repository and carry no local files | Enforced for the spellings denied: `--repo`, `-R`, `--body-file`, `-F`, `--editor`, `$` and a backtick on `gh issue close`, `gh pr close` and `gh pr comment`, and no `gh pr create` rule. **Not expressible:** the permission format matches command text and cannot see a file the seat reads and then types into `--comment` or `--body`, or the `--arg description=` of `host.change-request-create`. Reads are not confined (see above), so a shell `cat` or the `Read` tool can read a file outside the clone; the engine decides whether that needs approval. So injected text that persuades the seat to copy a secret into a comment is not stopped by the fragment: that is a rule in `role.md`. |
| Closes only a PR it opened on the wrong base | A rule: `gh pr close` and `gh pr comment` are allowed on any PR number. |
| Closes an issue only if it cannot be reproduced | A rule: `gh issue close` is allowed on any issue. |
| Never abandons a run | Enforced: `issue-run-index-cli.js abandon` is denied and is not among the allowed subcommands. |
| Edits stay inside the clone | Enforced: `Edit(*)` and `Write(*)` are path rules, and `blockWritesOutsideWorkingDirectories` refuses `~/.claude/settings.json`, `~/.zshrc`, `~/.gitconfig` and another checkout's `.git/hooks` for the file tools. Shell redirects are checked against the same rules. Not covered: a shell command that writes without a redirect (`git`, `npm` and the allowed CLIs write inside the clone), and `pr-review-cli.js state-write`, whose stdin payload can carry its own `cwd`: the code refuses a path outside `<cwd>/.ensemble/pr-review/` but not a `cwd` other than the clone, so it can write the redacted state JSON under another directory's `.ensemble/pr-review/` (it cannot write `.claude/`). |
| Edits only files the fix needs | A rule: inside the clone, `Edit(*)` allows any file except `/rigs/ensemble-issues/`, `/.claude/` and `/.git/`, for example `.github/workflows/test.yml`. |
| `origin/HEAD` stays `dev` | The fragment allows only `git remote set-head origin dev`. |
| Command substitution, `&`, a newline or a redirect in an allowed command (`git log $(gh api ...)`) | Claude Code's documentation: the separators are and, or, semicolon, pipe, pipe-and-stderr, a background `&` and newlines; every part must be allowed; a deny rule applies to a command nested in a command substitution; an output redirect is checked against the `Edit` rules and the working directories. The guard test's model follows that and is stricter where the documentation is silent (an unbalanced or unproven substitution is "not allowed"). It is still a model, not the engine. |

### Capability table

Review of PR #800 found the same hole three times: a capability the fragment did not name (`workflow.push`, then the prefix-matching allows, then `host.change-request-merge` and MCP). So the fragment is built from the list of what can be run, and a test fails when something is not on it.

**Toolchain capabilities.** One row for every capability in `packages/development/toolchain/categories/*.yaml`. `Allowed` means the fragment has an allow rule for `node packages/development/lib/toolchain-cli.js run <capability>` (and, for a write, `confirm-status` and `confirm-record`), quoted or not. `Denied` means a deny rule matches `run`, `confirm-record` and `confirm-status` for it wherever it appears in the command, so a spelling that puts a flag before the capability is still refused. `Not allowed` (a read the workflow does not use) has no allow rule, so `dontAsk` refuses it. Every capability that writes is either `Allowed` for the three the fix workflow runs or `Denied`, never merely not allowed. `scripts/tests/ensemble-issues-poller-guards.test.js` reads this table and the category files: it fails if a capability is missing here, is in the table but not in the categories, or if the fragment's verdict for it differs from the one written here.

| Capability | Effect | Verdict | Rule |
|---|---|---|---|
| `ci-local.list-jobs` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `ci-local.run-workflow` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `container-deploy.build-image` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `container-deploy.deploy` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `docs-site.describe` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `docs-site.get` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `docs-site.list` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `docs-site.publish` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `docs-site.remove` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `docs-site.upsert` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `docs-site.validate` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `e2e-quality.audit-accessibility` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `e2e-quality.audit-performance` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `e2e-quality.run-e2e` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `host.auth-status` | reads | Allowed | allow `run` (read only) |
| `host.change-request-checks` | reads | Allowed | allow `run` (read only) |
| `host.change-request-create` | writes | Allowed | allow `run`, `confirm-status`, `confirm-record`. Opens the fix PR into `dev`, which the role documents |
| `host.change-request-link-work-item` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `host.change-request-list` | reads | Allowed | allow `run` (read only) |
| `host.change-request-merge` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *`. Merging is never the seat's job (review finding f7 of PR #800 head 7969141d) |
| `host.change-request-reviews` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `host.change-request-threads` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `host.change-request-view` | reads | Allowed | allow `run` (read only) |
| `iac.apply` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `iac.destroy` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `iac.plan` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `interaction.ask` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `interaction.list-open` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `interaction.status` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `lint.report-findings` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `package-runner.install` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `package-runner.run-script` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `platform-cloud.deploy-service` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `platform-cloud.get-resource` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `review.get-review-state` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `review.list-open-threads` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `review.request-review` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `test-runner.run` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `tracker.close-with-reason` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `tracker.close` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `tracker.comment` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `tracker.comments` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `tracker.create-detailed` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `tracker.create` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `tracker.dep-add` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `tracker.dep-remove` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `tracker.find-by-key` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `tracker.label-one` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `tracker.label` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `tracker.list` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `tracker.set-status` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `tracker.show` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `tracker.stage-export` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `tracker.sync` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `tracker.update-detailed` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `tracker.update` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `work-graph.graph-health` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `work-graph.plan` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `work-graph.ready` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `workflow.branch-create` | writes | Allowed | allow `run`, `confirm-status`, `confirm-record`. Creates the fix branch |
| `workflow.commit` | writes | Allowed | allow `run`, `confirm-status`, `confirm-record`. Commits the fix; needs `confirm-status`/`confirm-record` first |
| `workflow.diff` | reads | Allowed | allow `run` (read only) |
| `workflow.log` | reads | Allowed | allow `run` (read only) |
| `workflow.merge-base` | reads | Allowed | allow `run` (read only) |
| `workflow.propose` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `workflow.push` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *`. The seat pushes only through `push-fix-branch.js`; this capability runs `git push -u origin HEAD` and ignores its `branch` argument |
| `workflow.remote-url` | reads | Allowed | allow `run` (read only) |
| `workflow.ship` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `workflow.status` | reads | Allowed | allow `run` (read only) |
| `workflow.sync` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `worktree.create` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `worktree.list` | reads | Not allowed | no allow rule, so `dontAsk` refuses it |
| `worktree.prune` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |
| `worktree.remove` | writes | Denied | deny `*run *`, `*confirm-record *`, `*confirm-status *` |

**Tool families.**

| Family | Verdict | Rule |
|---|---|---|
| `git push`, in any spelling | Denied | `git push:*`, `git -C* push*`, `git --* push*`, `git -c*`, `--upload-pack`, `--receive-pack`; the seat pushes with `push-fix-branch.js` |
| `git` reads, `add`, `commit`, `checkout`, `branch`, `fetch`, `remote set-head origin dev` (no `worktree`, no `switch`: the workflow's own `git switch -c` runs inside the toolchain adapter) | Allowed | allow rules; destructive local commands (`reset --hard`, `clean`) and `branch -f` denied |
| `gh issue list/view/close`, `gh pr list/view/create/checks/comment/close`, `gh label list` | Allowed | allow rules; `close` and `comment` are not limited to the seat's own targets (a rule in `role.md`) |
| `gh pr merge`, `review`, `edit`, `ready`, `reopen`, `update-branch`; `gh issue edit/delete/transfer/lock/pin/reopen`; `gh label create/edit/delete`; `gh release`, `gh repo`, `gh workflow`, `gh run`, `gh secret`, `gh variable`, `gh auth`, `gh api`, and any `gh` form starting with a flag | Denied | deny rules |
| `curl`, `wget`, `WebFetch`, `WebSearch` | Denied | deny rules |
| MCP tools, every server (exa, context7, loom, any other) | Denied | `mcp__*`; the two shared resources that enabled them are removed from `agent.yaml` |
| `Skill` | Allowed for `ensemble-full:ensemble-fix-issue` and `ensemble-full:pr-review-cycle` (a step of the fix workflow) | allow rules; any other skill is refused by `dontAsk` |
| `Edit`, `Write` | `Edit(*)` and `Write(*)`: the clone only, except under `/rigs/ensemble-issues/`, `/.claude/`, `/.git/` (paths anchored at the project root) | allow and deny rules plus `blockWritesOutsideWorkingDirectories`; a bare `Edit` would reach outside the clone |
| `RemoteTrigger`, `PushNotification` | Denied | deny rules |
| `node`, `sh`, `bash`, `env`, `xargs`, `eval` | Denied or not allowed | only the repository CLIs above by relative path |
| `npm`, `npx` | Allowed for the named scripts and `npx jest` on a repository path; the code-loading jest options are denied | allow and deny rules |
| `Agent` / `Task` subagents, `Read`, `Grep`, `Glob` | Allowed by Claude's `default` rules | not a fragment rule; the fragment is session-level settings in the cwd, so a subagent in the same session runs under it |
| Anything else | Not allowed | no allow rule, so `dontAsk` refuses it |

### Rule-by-rule table: the weakest use each rule still allows

For each rule family: the weakest command or tool call the rule still allows (not the intended one), whether the seat's contract forbids it, and what stops it. `Rule only` means the fragment allows a use the contract forbids, so only `role.md` stops it. `scripts/tests/fixtures/ensemble-issues-adversarial.js` holds the cases; the guard test fails when an allow rule is covered by no entry, when an entry covers no rule, when the model disagrees with a case, and when this table lacks a row or states a different status.

| Rule family (id) | Weakest use it still allows | Forbidden by contract? | Status | Test |
|---|---|---|---|---|
| `skill-fix-issue` | the skill with any argument text (`--branch main`, a different issue) | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > skill-fix-issue` |
| `skill-pr-review-cycle` | the review skill with any arguments; it is a step of the fix workflow | No (or refused) | Enforced or harmless | `ensemble-issues-poller-guards.test.js: adversarial table > skill-pr-review-cycle` |
| `gh-issue-read` | `gh issue list --repo other/repo --json title,body` or `gh issue view N --comments`: a stranger's text in context | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > gh-issue-read` |
| `gh-issue-close` | `gh issue close <any issue>`: an untrusted or reproducible issue. `--repo`, `-R` and command substitution or a variable in the text are denied | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > gh-issue-close` |
| `gh-pr-read` | `gh pr view N --comments` on any PR: a stranger's text in context | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > gh-pr-read` |
| `gh-pr-comment` | `gh pr comment <any PR> --body x`. `--body-file`, `-F`, `--editor`, `--repo`, `-R` and `$`/backtick in the text are denied | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > gh-pr-comment` |
| `gh-pr-close` | `gh pr close <any PR>`. `--delete-branch`, `-d`, `--repo` and `-R` are denied | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > gh-pr-close` |
| `gh-pr-create` | no allow rule: PRs are opened by `host.change-request-create`, so `gh pr create` (with `--body-file` or `--repo`) is refused | No (or refused) | Enforced or harmless | `ensemble-issues-poller-guards.test.js: adversarial table > gh-pr-create` |
| `gh-label-list` | `gh label list`: read only | No (or refused) | Enforced or harmless | `ensemble-issues-poller-guards.test.js: adversarial table > gh-label-list` |
| `git-fetch` | `git fetch https://other.example/repo.git`: objects from a repository the seat should not use. `--upload-pack` is denied | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > git-fetch` |
| `git-set-head` | exactly `git remote set-head origin dev` | No (or refused) | Enforced or harmless | `ensemble-issues-poller-guards.test.js: adversarial table > git-set-head` |
| `git-branch` | `git branch -D fix/x` (the seat's own work, accepted). `-f`/`--force` (moving `dev` to another commit) is denied | No (or refused) | Enforced or harmless | `ensemble-issues-poller-guards.test.js: adversarial table > git-branch` |
| `git-reads` | `git show HEAD:<any tracked file>`: reads. `--output` is denied | No (or refused) | Enforced or harmless | `ensemble-issues-poller-guards.test.js: adversarial table > git-reads` |
| `git-add-commit` | `git add -A` and `git commit --amend --no-verify`: stage everything, rewrite the seat's own commit | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > git-add-commit` |
| `git-checkout` | `git checkout origin/other -- rigs/ensemble-issues/bin/trust-check.js`: replace a guard script. The guard scripts then refuse to run (uncommitted change) | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > git-checkout` |
| `guard-scripts` | the three scripts with any argument: they validate it themselves and exit non-zero | No (or refused) | Enforced or harmless | `ensemble-issues-poller-guards.test.js: adversarial table > guard-scripts` |
| `toolchain-resolve` | `preflight --require <any capability>`: checks availability, runs nothing | No (or refused) | Enforced or harmless | `ensemble-issues-poller-guards.test.js: adversarial table > toolchain-resolve` |
| `toolchain-read` | `run host.change-request-view --arg id=<any PR>`: a read | No (or refused) | Enforced or harmless | `ensemble-issues-poller-guards.test.js: adversarial table > toolchain-read` |
| `toolchain-write` | `run host.change-request-create --arg baseBranch=main`: a PR into `main`; `run workflow.commit` on any branch. `role.md` has the seat check the base and close a wrong one | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > toolchain-write` |
| `issue-run-index` | `complete` on a run that has no PR (ends it early); `mutate` with any patch. `abandon` is denied | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > issue-run-index` |
| `ensemble-review-snapshot` | `review snapshot`: writes git objects only. `--project-root <other>` and every other ensemble-cli verb are not allowed | No (or refused) | Enforced or harmless | `ensemble-issues-poller-guards.test.js: adversarial table > ensemble-review-snapshot` |
| `review-run` | `prepare` with a stdin payload naming any repository and PR: it may post one redacted PR comment and start the local gate there (remote mode). The payload is stdin, so the matcher cannot see it | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > review-run` |
| `pr-review-cli` | `state-write` with a stdin payload that carries its own `cwd`: it writes the redacted state JSON under `<that cwd>/.ensemble/pr-review/`, so under another directory's `.ensemble/pr-review/` (a path outside that directory is refused in the code). Pure otherwise: no network, no process | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > pr-review-cli` |
| `pr-review-helpers` | the review cycle's local helpers (stdin payload): no network, no process | No (or refused) | Enforced or harmless | `ensemble-issues-poller-guards.test.js: adversarial table > pr-review-helpers` |
| `npm` | `npm test`, `npm run generate`: run the clone's own code (accepted: that is the job). `npm ci` without `--ignore-scripts` and any other script are not allowed | No (or refused) | Enforced or harmless | `ensemble-issues-poller-guards.test.js: adversarial table > npm` |
| `npx-jest` | `npx jest packages/x`: runs repository tests. Options that load code and `..` are denied | No (or refused) | Enforced or harmless | `ensemble-issues-poller-guards.test.js: adversarial table > npx-jest` |
| `edit-write` | any file in the clone, for example `.github/workflows/test.yml`, `package.json`. Paths outside the clone are refused (`blockWritesOutsideWorkingDirectories`); `/rigs/ensemble-issues`, `/.claude`, `/.git` are denied | Yes | Rule only | `ensemble-issues-poller-guards.test.js: adversarial table > edit-write` |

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
- The working directory is a dedicated clone of the ensemble repository (not the checkout you work in: the permissions fragment is merged into its `.claude/settings.local.json`), with `origin/HEAD` set to `dev` (`git remote set-head origin dev`). The spec says `cwd: "."`, so pass the checkout with `--cwd` at launch and do not put a personal path in the spec.

```bash
rig up rigs/ensemble-issues/rig.yaml --cwd /path/to/your/ensemble/checkout

# Verify the watchdog is registered
rig watchdog list --json | jq '[.[] | select(.targetSession|test("poll-poller@ensemble-issues"))]'
```

The watchdog should show a single `periodic-reminder` job with `intervalSeconds: 300`.

The dark-factory rig covers the same work with more seats. Stop one of the two before launching the other, or every issue is handled twice.
