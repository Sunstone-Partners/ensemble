# Changelog

All notable changes to `@sunstone-partners/ensemble-pi-extension` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `/ensemble-plugin-sync [check]` runs `ensemble plugin sync --json` in a checkout that has the verb and prints the reloads and restarts the sessions need. It registers nowhere else.

### Fixed

- `/ensemble-plugin-sync` now runs the sync with `--hold` and records the new commit with `--ack` only after the result has been shown (on the UI, or stderr if the UI call fails). Before, a missed notice left the next run reporting UNCHANGED and lost the reload and restart instructions. (#849)
- The guard handler also judges Pi's `powershell` tool (input `{ command }`, as `bash`), which it passed through unguarded before.
- Guard enforcement (`src/guards/tool-call.ts`). `activate()` registers a `tool_call` handler in every session that runs the shared guard engine on each tool call and blocks a denied one (a protected-branch push, an edit of the trust store). `ENSEMBLE_GUARDS=0` turns it off (the trust-store rule stays on). An error inside the handler never escapes: a `git push` fails closed, including an error before the command is checked, and any other command is allowed. `tests/guard-containment-mutants.test.ts` holds the containment, with a mutant for each way of losing it.
- Model role check (`src/model-roles.ts`). When an Ensemble agent asks for the OMP tier role `high` or `medium` and `modelRoles` does not set it, the extension now says so loudly instead of OMP staying quiet. It handles OMP's `before_subagent_spawn` event, which carries the model list after OMP has applied `task.agentModelOverrides` and the role expansion, so it reads no settings or agent file and never fires for a configured role or a pinned agent. With a fallback model that resolves, the agent still runs and you get one warning per session. With nothing to fall back to, the spawn is refused with a message naming the missing `modelRoles.<role>` keys, `~/.omp/agent/config.yml` and an example, instead of OMP's "No model selected" and its advice to `/login`. Measured on omp 18.16.0; Pi and older OMP never emit the event and keep the quiet fallback.
- The agent name in the role check's messages, the model a fallback runs on, and the error text of a check that could not run are neutralized before they reach the terminal, the UI or the model: an agent file can name its agent anything, a model catalog can name its models anything, and the notice is written raw. Each is cut (at 80, 120 and 200 characters) and has quotes, backslashes, control characters (ESC, newlines, DEL, the C1 range), format characters (bidi marks, zero-width and tag characters) and line or paragraph separators written as visible `\uXXXX` escapes, so none can inject terminal control sequences or fake lines into the notice. The agent name is also shown in double quotes. An ordinary name such as `code-reviewer` or `anthropic/claude-sonnet-5-5` reads exactly as before.

### Changed

- `activate()` now also registers the guard `tool_call` handler in every session (see Added). The entry below that says `activate()` registers one handler, for `before_subagent_spawn`, describes the release before it.
- Dispatcher completions (`/ensemble-prd <TAB>` and the other five) now read the `## Subcommands` bullets of the dispatcher's skill (`packages/<pkg>/skills/ensemble-<name>/SKILL.md`) instead of `dispatch.subcommands` in its command YAML, which is now only a manifest. `registerDispatcherCommand` takes `skillRelPath` instead of `yamlRelPath` and still registers only when that file exists. `tests/lifecycle-resolve-command.test.ts` compares `DISPATCHER_TARGETS` to the same bullets.
- `activate()` now registers one handler, for `before_subagent_spawn`, in every session, including repositories with no dispatcher skill or hooks file, where it registered nothing before. The handler says nothing unless a spawn asked for an unset tier role. The installed shim's comment and the installer's closing message say so.
