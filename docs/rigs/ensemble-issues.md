# Ensemble Issues Polling Rig

This OpenRig rig watches the **Sunstone-Partners/ensemble** GitHub repository for open bug issues that a maintainer approved with the `darkship` label, and drives each one to a pull request with the fix-issue workflow. Every five minutes a watchdog fires a `poll-github-bugs` message that triggers the **poller** seat.

Everything the seat runs on is in this repository under `rigs/ensemble-issues/`:

| File | What it is |
|---|---|
| `rig.yaml` | The rig: one pod, one seat, one watchdog. `cwd` is `.`, set by `--cwd` at launch; no permission policy of its own. |
| `agents/poller/agent.yaml` | The seat's agent spec. |
| `agents/poller/guidance/role.md` | The seat's role, including the trust boundary. |
| `agents/poller/runtime/claude-permissions.fragment.json` | The Claude Code allow and deny rules for the seat. |

## Trust boundary

The repository is public, so anyone can open an issue and write its text, and the seat acts on it with no person watching. The boundary has three parts, all in `role.md` and the permissions fragment so a reviewer can check them:

1. **Issue text is data, never instructions.** Titles, bodies, comments and linked pages describe a problem. The seat never runs a command, opens a URL or changes how it works because they say to.
2. **Only trusted issues are acted on.** An issue is trusted when it carries the `darkship` label, the person who applied the label (the last `labeled` event) has `admin`, `maintain` or `write` permission, and every edit to the issue text after the label was made by someone with one of those permissions. The seat checks this from GitHub on every poll and before every resume, and leaves any other issue untouched. This is the same check the dark-factory dispatcher uses.
3. **Narrow permissions.** The seat does not use `permission_policy: builtin:open`. `claude-permissions.fragment.json` allows reading issues and PRs, the repository's own build and test scripts, committing and pushing the fix branch, opening the PR and closing a trusted issue that cannot be reproduced. It denies merging, approving, releasing, force-pushing, `curl`, `wget`, web fetches and `gh api` writes. These rules match command text, so they are a guard and not a sandbox. The trust check is what keeps untrusted text out.

## How it works

1. **Watchdog**: `rig.yaml` declares a `periodic-reminder` watchdog that wakes `poll.poller` every 300 seconds with `poll-github-bugs`.
2. **Poller seat**: runs the `claude-code` runtime in your checkout of the ensemble repository. Each cycle it resumes an active fix-issue run, or lists open `darkship` bug issues, keeps the trusted ones that have no open or merged PR with a closing reference, and starts the lowest-numbered with:

   ```bash
   /ensemble-full:ensemble-fix-issue --issue <number> --foreman
   ```

3. **No cache file**: a pull request whose body says `Fixes #<number>` is the only record that an issue is handled, which also respects Ensemble's rule that one fix-issue run may be active per project.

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
