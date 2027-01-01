---
name: adapter-interaction-openrig-queue
description: "Operator-feedback adapter for the `interaction` category. Posts a decision request to the OpenRig queue so a planning command's HALT is visible to someone not watching the terminal. Loaded by the toolchain resolver, not invoked by name."
---

# OpenRig Queue Interaction Adapter

This is the adapter for the `interaction` category when a project selects
`interaction: openrig-queue`. It is a skill directory, not a command: the
toolchain resolver (`packages/development/lib/toolchain/adapters.js#loadAdapter`)
loads its `adapter.yaml` manifest and runs its capabilities through
`packages/development/lib/toolchain/runner.js#runCapability`.

Backing tool: [`rig`](https://github.com/mvschwarz/openrig), the OpenRig CLI. The
queue is the delivery mechanism; this adapter adds no notification system of its
own.

## Why this exists

A planning command reaches a decision only a human can make — which architecture,
whether a requirement is real, what to do about a conflict. Ensemble's existing
answer is to write an inline `[NEEDS CLARIFICATION: ...]` marker into the
document and HALT.

That is correct and it stays correct. Its weakness is delivery: the marker is
visible to whoever reads the document, and invisible to everyone else. A command
run by an unattended seat halts, and nobody notices for a day.

This adapter gives the same halt a second audience.

## Vocabulary

- `interaction.ask`: post a decision request to the operator's queue
  (`rig queue create --human-intent decision --gate human ...`); returns without
  waiting for an answer
- `interaction.status`: report whether one previously asked question has been
  answered (`rig queue show <qitemId> --full`); reads `humanAnswers`, never
  invents one
- `interaction.list-open`: every question currently awaiting a decision
  (`rig queue list --state <filter> --all-rigs --limit 1000 --json`, with `filter` set
  to `pending`), across every rig, in the order the queue returns them

## What the adapter does

`interaction.ask` posts one queue row addressed to the operator:

```bash
rig queue create \
  --destination <operator-session> \
  --human-intent decision \
  --gate human \
  --tags clarification,<command-name> \
  --summary "<the question in one line>" \
  --body-file <path under ~/.omp/, never /tmp>
```

The body names the document, the section the question came from, the marker text
verbatim, and the options the command was weighing. Then the command HALTS,
marker and all, exactly as it would without this adapter.

`--body-file`, never `--body`: a multi-line body passed inline is corrupted. Write
the file under `~/.omp/<task-dir>/`.

### The queue's own human-decision semantics

OpenRig's queue already models "this row needs a person to decide":

| Flag | Effect |
|---|---|
| `--human-intent decision` | the row is a **decision request**, not an informational update. It marks the question as a person's, and shows in *Needs you*. |
| `--human-intent update` | a quiet informational delivery. **Never** an approval request. |
| `--gate human` | tags the row `gate:human`, which the idle-gate watchdog reads. |

`decision` and `gate:human` are not decoration. `update` rows are deliberately
*not* approval requests, so posting a clarification with `--human-intent update`
would make it invisible to the operator's approval flow. Use `decision`.

### There is no `ok` field

`rig queue create` returns the row object, not an envelope. It has `qitemId`,
`destinationSession`, `summary`, `humanIntent`, `humanAnswers`, `humanQuestions`,
`state` and `tags` — and no `ok`. The adapter therefore treats a present
`qitemId` as delivery and a missing one as failure. The CLI may print a
warning to stderr alongside the JSON; check the returned id before assuming the row
is stored.

## What the adapter must never do

- **Never answer the question.** `interaction.status` reports an answer a human
  gave. Nothing here invents one, picks a default, or infers intent.
- **Never resolve a marker.** Removing or replacing a `[NEEDS CLARIFICATION]` is a
  human act on the document. The adapter may announce one; it may not clear one.
- **Never wait.** `interaction.ask` returns once the row is posted. A command that
  blocks on a human answer holds a session open for an unbounded time, which is
  the failure mode `--foreman` exists to avoid.
- **Never sign as another sender.** `rig queue create` attributes a row to
  `OPENRIG_SESSION_NAME`. If it is unset, `interaction.ask` fails with
  `MISSING_ENV` and posts nothing (`requireEnv` in the manifest, enforced by the
  runner). Do not supply a session name, and do not work around an unsigned row by
  posting anyway — a receiving seat that refuses an unsigned row is behaving
  correctly.

### What is enforced, and what is trusted

Enforced by the manifest and runner: the fixed `rig queue` argv (no shell, and a
value starting with `-` is rejected, so an input cannot add a flag); the allowlist
(`rig queue create|show|list`, `whoami`, `--version` only, so no `queue update`, no
answering, no document edit); the 60 s bound on every call; `OPENRIG_SESSION_NAME`
on `interaction.ask`; and `NO_TRANSPORT` when nothing is selected.

**Decision: `destination`, `bodyFile`, `tags` and `summary` are trusted from the
calling command.** The adapter does not check that `bodyFile` is under `~/.omp/` or
that `destination` is the operator. Those are rules for the command that calls
`ask`. The contract's inputs have no pattern mechanism, "the operator" is a
per-project session name the adapter cannot know, and the caller is the command the
user already ran. A wrong value sends a row to the wrong seat or quotes a file the
caller could already read; it runs nothing. Revisit if an untrusted party can ever
supply these inputs.

What a calling command does with a result (halt on the marker, never treat a missing
answer as consent) is that command's obligation; the adapter cannot enforce it.

## Resuming

A command that halted on a clarification can be re-run. Before re-asking, it
calls `interaction.status`:

```bash
rig queue show <qitemId> --full
```

If the operator has answered in the row, the command reads the answer from the
row and proceeds. If not, it re-posts and halts again. It does not treat a
missing answer as consent.

## Selection

```yaml
# .ensemble/toolchain.yaml
interaction: openrig-queue
```

With no entry, `resolveCategory('interaction')` finds nothing in project config,
user config, environment or detection, and the shipped default declares the
category with a null value, so it resolves to a null adapter. `toolchain-cli run
interaction.ask`, `preflight`, `confirm-status` and `confirm-record` then return
`NO_TRANSPORT` (`ok: false`), not a crash. A command reads that as "nothing will
announce this", writes its marker and halts with no announcement.

That is the right default. Announcing to a queue nobody reads is worse than not
announcing, because the document looks delivered when it is not.

## Relationship to `--foreman`

These are orthogonal and compose:

| | Operator answers | Adapter announces |
|---|---|---|
| default | in the terminal, via `ask` | no |
| `--foreman` | nobody — auto-pick, or write the marker | no |
| `interaction: openrig-queue` | in the queue, asynchronously | yes |
| `--foreman` + adapter | nobody, but the halt is announced | yes |

`--foreman` decides *who answers*. The adapter decides *where a question is
posted*. Running both means a non-interactive command whose halt still reaches a
person.
