# Toolchain configuration (`.ensemble/toolchain.yaml`)

`.ensemble/toolchain.yaml` pins which adapter Ensemble uses for each toolchain category in one project. Without it Ensemble detects a provider where it can (for example `host` follows the git remote) and otherwise uses the shipped default. Writing a value here makes the choice explicit and stable.

The file is optional and a project need not set every category. A user-level file uses the same format. Its location is `$XDG_CONFIG_HOME/ensemble/toolchain.yaml` when `XDG_CONFIG_HOME` is set, else `~/.config/ensemble/toolchain.yaml` when `~/.config` exists, else `~/.ensemble/toolchain.yaml`. A repository may keep `.ensemble/toolchain.yaml` out of git (for example through `.git/info/exclude`), so check whether your checkout tracks it.

## Resolution order

For each category the first hit wins:

```text
project config > user config > env-compat > detection > shipped default
```

1. **Project config**: `.ensemble/toolchain.yaml` in the repository.
2. **User config**: the user-level file described above.
3. **Env-compat**: older environment variables that still select an adapter. Today `host` reads `ENSEMBLE_PR_BACKEND` and `workflow` reads `ENSEMBLE_BRANCHING_STRATEGY`.
4. **Detection**: signals such as the git remote host.
5. **Shipped default**: `packages/development/toolchain/toolchain.default.yaml`.

Example: a repository has a GitHub remote and the user's file sets `workflow: git-town`.

| Setting | Result for `host` | Result for `workflow` |
|---|---|---|
| Nothing set | `github` (detected from the remote) | `plain-git` (default) |
| `ENSEMBLE_BRANCHING_STRATEGY=plain-git`, user file `workflow: git-town` | `github` | `git-town` (user config beats env-compat) |
| Project file `workflow: plain-git`, same user file and env | `github` | `plain-git` (project config beats both) |

See what actually resolved, with each category's source:

```bash
ensemble tool explain
```

## Categories

| Key | Controls | Shipped default |
|---|---|---|
| `host` | Source host and pull-request backend | `github` (also `azure-devops`) |
| `workflow` | Branching and commit workflow | `plain-git` (also `git-town`) |
| `worktree` | Git worktree creation | `plain-git` |
| `tracker` | Issue and task tracker | `beads` (also `jira`, `azure-boards`, `kata`, `openrig`) |
| `work-graph` | Dependency ordering of work items | `auto` (see below) |
| `ci-local` | Running CI locally | `act` |
| `review` | Automated code review | `coderabbit` |
| `lint` | Lint reporting | `reviewdog` |
| `test-runner` | Running tests | `default` (`dotnet` is opt-in) |
| `e2e-quality` | End-to-end and quality checks | `playwright` |
| `container-deploy` | Container build and deploy | `docker-kubectl` |
| `iac` | Infrastructure as code | `terraform` |
| `platform-cloud` | Cloud platform | `aws` |
| `package-runner` | Package manager and scripts | `npm` |
| `docs-site` | Documentation site | `folder` |
| `interaction` | Where a command asks a person a question | unset (see below) |

Each category's capabilities are defined in `packages/development/toolchain/categories/<category>.yaml`.

### `work-graph: auto`

`auto` is not an adapter. At resolve time it is expanded to the work-graph capability of the current `tracker` adapter, so changing `tracker` changes the work graph with it. Set a real adapter id only to use a different work-graph adapter from the tracker.

### `interaction`

The shipped default is null, which a file cannot express: the schema requires a string, so a bare `interaction:` is rejected. Omit the key and commands that need a human decision write their `[NEEDS CLARIFICATION]` marker and halt. Set `interaction: openrig-queue` to post those questions to the OpenRig queue.

## Finding valid adapter IDs

Adapters ship as `adapter-*` skills. Each one's `adapter.yaml` has a `categories:` block naming the categories it serves, and the adapter id is the value to write here. `ensemble tool explain` shows only the adapter each category resolved to, not the others available. To enumerate them, read the `categories:` blocks of the installed `adapter-*/adapter.yaml` files. In this repository they are spread over several packages, so search them all: `ls packages/*/skills/adapter-*/adapter.yaml` (for example `host-github` and `workflow-git-town` are not under `packages/development`). A wrong id in most categories fails with an error that lists the shipped ids for that category (see below).

## A bad value passes schema validation

The config schema (`packages/development/toolchain/schemas/toolchain-config-schema.json`) sets `additionalProperties: false`, which rejects an unknown category name. It does **not** check the value: every category takes any string, so a typo passes schema validation. What happens next depends on the category:

- **Most categories** (everything except `tracker`, `host` and `work-graph`): `ensemble tool explain` (and `resolve`) fail at once with `UNKNOWN_ADAPTER` when a project or user file names an adapter that does not ship. The message lists the shipped ids for that category.
- **`tracker` and `work-graph`**: `explain` fails at once with `NOT_INSTALLED`, because the work graph (`auto` by default) loads the tracker adapter. The message lists the places searched but not the valid ids, so check the id against the adapter list above.
- **`host`**: the guard skips it, so `explain` reports a misspelt `host` as resolved, and the mistake surfaces only when the adapter is loaded, as `NOT_INSTALLED`. Check the id against the adapter list above.

After editing the file, run `ensemble tool explain`: it catches a bad value in every category but `host`.

## Related

- Schema: `packages/development/toolchain/schemas/toolchain-config-schema.json`
- Capability contracts: `packages/development/toolchain/categories/*.yaml`
- Shipped defaults: `packages/development/toolchain/toolchain.default.yaml`
- Writing an adapter: [adapter-authoring.md](adapter-authoring.md)
- Environment variables: [environment-variables.md](environment-variables.md)
