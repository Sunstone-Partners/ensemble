# ensemble-guards

Hooks that enforce rules prompts only request. An internal error (a crash, a timeout, a guard that cannot start) allows an ordinary call (exit 0), with two exceptions that fail closed: a write to the trust store, and a command that mentions `git commit` or `git push`. The OpenCode and Pi adapters apply the same policy when their guard call fails.

| Rule | Enforces |
|---|---|
| `protected-branch` | `git commit`/`push` on main, master, production (including after `git checkout`/`switch` earlier in the same command); force push to them |
| `bypass-flags` | `--no-verify`, `--no-gpg-sign` on git commands |
| `br-close-reason` | `br close` without non-empty `--reason` |
| `config-protection` | `Edit`/`Write`/`MultiEdit` that weakens lint, format, type-check or test config: rules turned off, `strict` flags disabled, coverage thresholds lowered or removed, new ignore/exclude entries (`.eslintrc*`, `eslint.config.*`, `biome.json`, `.prettierrc*`, `tsconfig*.json`, `ruff.toml`, `.rubocop.yml`, jest/vitest/nyc/pytest configs). Fix the code instead. Disable with `{"disable": ["config-protection"]}`. |
| `sensitive-paths` | `Edit`/`Write`/`MultiEdit` on secrets and keys (`.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `credentials`, `credentials.json|yaml|toml|...`) is blocked; on `.github/workflows/**` and `**/migrations/**` it asks the user to confirm. `.env.example` and `*.pub` are never matched. Override lists with `"sensitivePaths": {"deny": [...], "ask": [...]}` (an array means `deny`; each given list replaces its default). Disable with `{"disable": ["sensitive-paths"]}`. |
| `destructive-commands` | `rm -r` on a path outside the project/worktree (temp directories allowed), `git reset --hard`, `git clean -f` (not `-n`), `git checkout -- .` / `git checkout .` / `git restore .`, and `DROP`/`TRUNCATE` SQL sent to `psql`, `mysql`, `sqlite3` and similar clients. Disable with `{"disable": ["destructive-commands"]}`. |
| `project-rules` | Rules you define in `.ensemble/guards.json` under `"rules"` (see below). Pattern rules block or warn on matching `Bash` commands, `Edit`/`Write`/`MultiEdit` paths and user prompts. Each is disabled with `{"disable": ["project-rule:<id>"]}`; `"project-rules"` disables all. |
| `dod` | Stop/SubagentStop: an unaccepted Definition-of-Done command is not run — a visible warning is printed and the stop proceeds (exit 0). Opt-in. |
| `trust-self-accept` | An agent accepting a command for itself or writing the trust store (`~/.ensemble/trusted-hooks.json`). Not disableable: neither a repository `disable` entry nor `ENSEMBLE_GUARDS=0` applies. On Codex the hook matches `Bash` only, so a file write there is not seen. |

Configure `.ensemble/guards.json`:

```json
{ "protectedBranches": ["main"], "disable": ["bypass-flags"],
  "dod": { "command": "npm test", "timeoutSec": 300 } }
```

`protectedBranches` replaces the default list (main, master, production) wholesale; list every branch you want protected.

A `git push` whose remote/refspec contains an unresolved shell expansion (`$VAR`, `${VAR}`, `$(...)`, backticks, `{a,b}` / `{a..b}` braces) is blocked under `protected-branch`, because it cannot be proven not to target a protected branch; spell the branch literally. Commands nesting more than 200 substitution / `bash -c` / `eval` bodies, exceeding 1 MB of analyzed text, or longer than 1 MB while mentioning `git push`, are blocked for the same reason.

Push-adjacent text fails closed (`protected-branch`): reserved words and function bodies (`do`, `then`, `{`, `f(){`) are stripped so the inner `git` is analyzed; and a command is blocked when (a) `git ... push` appears as separate words under a command that is not git and not an inert printer (`echo`, `grep`, `man`, `cat`...), e.g. `timeout 5 git push`, or (b) the text mentions `git ... push` and is fed to a shell, `xargs`, `eval` or `source` through stdin, a here-string, a process substitution or an expansion (`echo 'git push ...' | sh`). Quoted mentions (`git commit -m "git push"`, `grep "git push" docs/`) and `bash script.sh` stay allowed. If the hook itself errors on text mentioning git push, it blocks instead of failing open.

The shell/`xargs`/`eval`/`source` gate is scoped: the `git ... push` text must be in the same pipeline / command-list segment as the consumer (an `eval "$x"` whose value may come from an earlier assignment checks the whole command). `xargs` targeting `wc`, `grep`, `echo`, `cat`, `head`, `sort`, `ls`, ... is data-only and allowed; `xargs sh -c`, `xargs bash -c`, `xargs git` and any shell reading a pipe still block. `git send-pack` / `git http-push` get the same protected-ref analysis as `git push`; wrappers (`timeout`, `nice`, `ionice`, `stdbuf`, `setsid`, `watch`, `caffeinate`, `script`...) are skipped and any `sh|bash|zsh|dash|ksh -c` payload is analyzed wherever it appears.

## Project-defined rules

Declare your own rules in `.ensemble/guards.json`; the hook enforces them deterministically (`/ensemble:guard-rule "don't touch generated files"` drafts one for you and saves it on approval).

```json
{ "rules": [
  { "id": "no-generated", "event": "PreToolUse",
    "match": { "tool": "Edit|Write|MultiEdit", "path": "^src/generated/" },
    "action": "block", "message": "Generated files: change the generator instead." },
  { "id": "no-prod-prompt", "event": "UserPromptSubmit",
    "match": { "prompt": "deploy to prod" }, "action": "warn", "message": "Prod deploys go through CI." }
] }
```

- `event`: `PreToolUse` (default; `Bash`, `Edit`, `Write`, `MultiEdit`) or `UserPromptSubmit`. `match.tool` is a tool name or `A|B` list; `match.command` (Bash command), `match.path` (edited file relative to the project, `/` separators) and `match.prompt` are JavaScript regular expressions, case-sensitive; all given fields must match. `action` is `block` (default) or `warn` (the call proceeds; the message is shown to you and the agent). `message` is required.
- A pure pattern rule runs no command and needs no trust step. A rule may add `"run": "<command>"` (optional `timeoutSec`, default 3, max 7; all rules together get a 5 s budget, under the 10 s hook limit): it runs only after the pattern matched and the rule fires when it exits non-zero. It is **not run** until you review and trust it in your own terminal, using the exact line the skipped-rule warning prints (trust id `check:guard-<id>`). Changing the command asks again.
- Safety: patterns come from a repository file, so they are limited to 200 characters, no backreferences, no repeated group containing `+`, `*`, `{n,}` or `|`, at most 4 unbounded quantifiers; matching runs under a 100 ms limit per pattern on two 64 KB windows (head and tail). When a block rule cannot be decided (a pattern hits the time limit, or the text is longer than both windows cover) it is treated as a match, so padding a command cannot evade it; the message says so. An invalid or unsafe rule is ignored with a visible warning, the rest still apply. A malformed `guards.json` never blocks anything.
- Every block message names the switch: `{"disable": ["project-rule:<id>"]}`, or `ENSEMBLE_GUARDS=0`. Built-in rules are evaluated first.
- Limits: the hook is registered for `Bash`, `Edit`, `Write` and `MultiEdit` only; other tools (Read, MCP tools) and Bash redirects that write files (`echo > f`) are not matched by `path`. A rule can be removed by editing `guards.json`: protect that file with a `path` rule or code review if that matters.

## Command acceptance (`dod`) and the trust store

The `dod` rule guards a Definition-of-Done command configured in `.ensemble/guards.json` (for example `{"dod": {"command": "npm test", "timeoutSec": 300}}`). The command does not run on Stop/SubagentStop until **you** accept it on this machine — an agent can never accept it for itself.

- **Accept it yourself**, in your own terminal: `node "<plugin root>/lib/trust-cli.js" accept --project <repo> --id dod`. In an interactive terminal it asks for confirmation; non-interactively, pass `--digest <sha256:...>` computed over the command definition. The accept command is printed in the Stop warning when a command is unaccepted.
- **Acceptance is keyed** to `<realpath>::ensemble-command::<id>` and stored in `~/.ensemble/trusted-hooks.json` (outside the repository). If the command's definition changes afterwards, acceptance is required again.
- **Unaccepted command:** the Stop hook prints a visible `systemMessage` warning naming the accept command, appends a row to `<repo>/.ensemble/state/unverified-checks.jsonl`, and the stop proceeds (exit 0). It never blocks.
- **`trust-self-accept`** blocks an agent from running the accept command or writing the trust store, so an agent cannot self-approve. This rule is not disableable.

The engine close report (`implement-close`) surfaces any unverified checks recorded during the run.

**Runtime coverage.** Tool-call guards (`protected-branch`, `bypass-flags`, `br-close-reason`) are enforced on Claude Code, OpenCode (the plugin API with `tool.execute.before`; not verified on OpenCode 2, see the coverage guide), Pi (once the optional `ensemble-pi-extension` is installed from a checkout; `pi install` of `ensemble-pi` does not install it) and, once installed with `ensemble-codex-install --codex-hooks`, Codex (the Codex package does not ship the guards engine: without it the hook blocks only a command that mentions `git push`, see the guide), each through its own adapter and each shown by its parity suite (mechanism and result per runtime in the guide). The `dod` stop gate is enforced on Claude Code only: Pi is not enforced (no gate runs there, and its stop boundary cannot deny a stop), OpenCode is not enforced (DoD parity deferred), and Codex is not claimed. A runtime is stated as enforcing only where its parity suite demonstrates it. See [`docs/guides/runtime-coverage.md`](../../docs/guides/runtime-coverage.md).

`ENSEMBLE_GUARDS=0` disables all guards except `trust-self-accept`, which is never disabled. Not implemented: test-first guard.
