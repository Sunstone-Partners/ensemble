# ensemble-guards

Hooks that enforce rules prompts only request. An internal error (a crash, a timeout, a guard that cannot start) allows an ordinary call (exit 0), with two exceptions that fail closed: a write to the trust store, and a command that mentions `git commit` or `git push`. The OpenCode and Pi adapters apply the same policy when their guard call fails.

| Rule | Enforces |
|---|---|
| `protected-branch` | `git commit`/`push` on main, master, production (including after `git checkout`/`switch` earlier in the same command); force push to them |
| `bypass-flags` | `--no-verify`, `--no-gpg-sign` on git commands |
| `br-close-reason` | `br close` without non-empty `--reason` |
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

## Command acceptance (`dod`) and the trust store

The `dod` rule guards a Definition-of-Done command configured in `.ensemble/guards.json` (for example `{"dod": {"command": "npm test", "timeoutSec": 300}}`). The command does not run on Stop/SubagentStop until **you** accept it on this machine — an agent can never accept it for itself.

- **Accept it yourself**, in your own terminal: `node "<plugin root>/lib/trust-cli.js" accept --project <repo> --id dod`. In an interactive terminal it asks for confirmation; non-interactively, pass `--digest <sha256:...>` computed over the command definition. The accept command is printed in the Stop warning when a command is unaccepted.
- **Acceptance is keyed** to `<realpath>::ensemble-command::<id>` and stored in `~/.ensemble/trusted-hooks.json` (outside the repository). If the command's definition changes afterwards, acceptance is required again.
- **Unaccepted command:** the Stop hook prints a visible `systemMessage` warning naming the accept command, appends a row to `<repo>/.ensemble/state/unverified-checks.jsonl`, and the stop proceeds (exit 0). It never blocks.
- **`trust-self-accept`** blocks an agent from running the accept command or writing the trust store, so an agent cannot self-approve. This rule is not disableable.

The engine close report (`implement-close`) surfaces any unverified checks recorded during the run.

**Runtime coverage.** Tool-call guards (`protected-branch`, `bypass-flags`, `br-close-reason`) are enforced on Claude Code, OpenCode (the plugin API with `tool.execute.before`; not verified on OpenCode 2, see the coverage guide), Pi (once the optional `ensemble-pi-extension` is installed from a checkout; `pi install` of `ensemble-pi` does not install it) and, once installed with `ensemble-codex-install --codex-hooks`, Codex (the Codex package does not ship the guards engine: without it the hook blocks only a command that mentions `git push`, see the guide), each through its own adapter and each shown by its parity suite (mechanism and result per runtime in the guide). The `dod` stop gate is enforced on Claude Code only: Pi is not enforced (no gate runs there, and its stop boundary cannot deny a stop), OpenCode is not enforced (DoD parity deferred), and Codex is not claimed. A runtime is stated as enforcing only where its parity suite demonstrates it. See [`docs/guides/runtime-coverage.md`](../../docs/guides/runtime-coverage.md).

`ENSEMBLE_GUARDS=0` disables all guards except `trust-self-accept`, which is never disabled. Not implemented: test-first guard.
