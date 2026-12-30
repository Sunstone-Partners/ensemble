---
name: adapter-tracker-openrig
description: 'OpenRig tracker and work-graph adapter: missions are TRDs, slices are tasks, backed by `rig scope`. Explicitly selected only, never auto-detected; loaded by the toolchain resolver, not invoked by name.'
---

# OpenRig Tracker Adapter

Adapter (`adapter: openrig`) for the toolchain `tracker` and `work-graph` categories, backed by
`rig scope` (OpenRig missions and slices): planning and implementation with no `.beads/` directory
and no `br` or `bv`. The resolver loads `adapter.yaml` and runs capabilities through `lib/toolchain/runner.js`.

Selection is explicit only: `toolchain.default.yaml` keeps `tracker: beads` and `detect: []` is
empty. A project selects it with:

```yaml
# .ensemble/toolchain.yaml
tracker: openrig
work-graph: openrig
```

## Model

| Ensemble | OpenRig |
| --- | --- |
| TRD | a mission |
| task | a slice (id = the slice dot-ID, e.g. `OPR.99.0.1.3`; unchanged when the slice closes) |
| dependency | `execution.depends_on` in the slice's `slice.yaml` |
| closed | written as `rig scope slice close --in-place` (status `done`, never moved to `closed/`). Read as closed by the rig indexer's rule (`sliceStatusBucket`, rig 0.8.5; tested against the installed rig): the lowercased, trimmed status is `promoted` or contains `done`, `ship` or `close` (`shipped-pending`, `almost-done`, every `closed-*`), a `stage` of `retired` or `superseded`, or the slice is under `<mission>/closed/`. It is rig's substring match, so `disclosed` is finished to both |
| blocked | the `status:` word `blocked`, `parked-with-evidence` or any word containing `block` or `park` (rig scope's blocked bucket), never written. Unavailable work, neither free nor done, everywhere: `tracker.show` and `list` report it as `in_progress` through the toolchain (the CLI prints `blocked`; the manifest `statusMap` maps it, as beads maps `deferred` to `open`), the default `list` omits it (`list blocked` and `all` show it), `ready` never offers it, `plan` and `graph-health` do not schedule it, it never satisfies a dependency, and a slice waiting on it gets a dangling-edge finding (`graph-health` is `unhealthy`; `plan` returns the same finding in `findings` and leaves that slice out of `items`). `set-status in_progress` refuses it (`INVALID_ARG`); `open` and `closed` work |
| in_progress | `status: in_progress` in `tracker.json`, or the frontmatter word `in-flight`. Not offered by `work-graph.ready`; still planned. The `set-status` claim is an advisory marker, not a lock |

`tracker.*` capabilities are argv: `node ${ADAPTER_DIR}/openrig-scope.js <verb>`, which calls
`rig scope ... --json`. `work-graph.plan` and `graph-health` run in-process in `work-graph-module.js`;
`work-graph.ready` is `openrig-scope.js ready`.

## Vocabulary

| Capability | Backing |
| --- | --- |
| `tracker.show` / `list` | `rig scope slice ls --state all` + `slice show` |
| `tracker.create` | `rig scope slice create <mission> <slug>`; mission from `ENSEMBLE_OPENRIG_MISSION` |
| `tracker.update` | `title`, `description`, `priority` and `owner` in the slice's `tracker.json`; any other field fails with `INVALID_ARG`. `null` (or an empty description, priority or owner) clears the field back to the slice's own; an empty title is refused |
| `tracker.close` / `close-with-reason` | `rig scope slice close --in-place --reason <word>`. `close` is `delivered`. `close-with-reason` takes free text, so only a lead-in picks another outcome: the whole reason is, or starts with `<word>:`, one of `delivered`, `wontfix` (also `dropped`, `won't fix`), `deferred`, `superseded`, `stale`; any other text is `delivered`. A closed slice cannot be reopened, so write `wontfix:` etc. when the work was not done. The full reason and commit go in the closure note |
| `tracker.comment` / `comments` | the `## Comments` section of PROGRESS.md (`slice progress --add --section Comments`) |
| `tracker.dep-add` / `dep-remove` | read-modify-write of `execution.depends_on` via `slice set --execution-depends-on` |
| `tracker.label` / `label-one` | `labels` in the slice's `tracker.json` (`rig scope` has no label verb). `tracker.label` takes comma-separated `ids` and `labels` and adds every label to every id (an unknown id changes nothing); `label-one` takes one of each |
| `tracker.set-status` | `closed` closes in place; `in_progress` is `status: in_progress` in `tracker.json`; `open` clears it; claiming a blocked slice is refused |
| `tracker.sync` | answered natively `{status: synced}` (every write is a file write) |
| `tracker.stage-export` | answered natively `{text: "", status: unavailable}` |
| `work-graph.ready` | open slices whose every dependency is closed, in slice order; a slice claimed with `set-status in_progress` is not offered again |
| `work-graph.plan` / `graph-health` | shared `scanWorkGraph` over the slices' edges; `scope` names the mission, as for `ready`. Closed slices are satisfied; unreadable and blocked ones are left out |

## Errors

A coded error leaves `node openrig-scope.js <verb>` as its exit code (message on stderr), and `exitCodeNames` in `adapter.yaml` names the codes. Through the toolchain runner `error.code` stays `TOOL_FAILED` (the runner's code for every non-zero exit); the message reads `exit <n> (<name>): <message>` and the error carries `exitCode` and `exitName`, which is what a caller reads. In-process callers get `ScopeError.code`.

| Code | Exit | Raised for |
| --- | --- | --- |
| `INVALID_ARG` | 3 | an unknown verb, a missing or refused argument, a `tracker.update` field it does not keep, a self or cross-mission dependency, `set-status` reopening a closed slice or claiming a blocked one |
| `NOT_FOUND` | 4 | an id no slice has |
| `UNREADABLE` | 5 | a `slice.yaml` whose `execution.depends_on` cannot be read, or an invalid `tracker.json` |
| `LOCKED` | 6 | a `tracker.json` lock a live writer held for the whole wait |
| `BAD_OUTPUT` | 7 | `rig scope` printed something that is not JSON |

Exit 1 is any other failure, including an error `rig` reported: its own words, no `exitName`. Success exits 0 with one JSON line.

## Environment (names only)

`ENSEMBLE_OPENRIG_BIN` (the rig binary, default `rig`), `ENSEMBLE_OPENRIG_WORKSPACE` (passed as
`rig scope --workspace`), `OPENRIG_WORK_ROOT` (read by rig), `ENSEMBLE_OPENRIG_MISSION` (the
mission `create` writes into and the default scope of list, ready and plan).

## Known limits

- `tracker.create` needs `ENSEMBLE_OPENRIG_MISSION`; the contract has no mission input. The mission is the TRD: `implement-trd` (slice 4) creates the mission for the TRD and sets this variable, so each TRD task becomes a slice in it.
- Dependencies are optional: with none recorded, `ready` is every open slice in slice order, and `plan` is that order.
- `mission graph` is not used: it reads the advisory `depends_on`, not `execution.depends_on`.
- Labels, the in-progress marker, type, priority, owner, a changed title or description and comments live in the slice's own files (visible in git diffs). SPEC.md is never written: a plan-approved slice locks it. The adapter's state is `tracker.json`, written whole to a temp file and renamed under `tracker.json.lock`. A label in SPEC.md frontmatter is still shown, merged with those in `tracker.json`.
- `rig scope slice ls` omits closed slices by default; the adapter always passes `--state all`.
- Dependencies are within one mission: `ready` and `plan` read one mission at a time, so an edge to another mission would never be satisfied. `dep-add` refuses a cross-mission edge (`INVALID_ARG`); one written by hand is reported by `plan` as dangling and keeps its slice out of `ready`.
- A description set at `create` or `update` is stored in `tracker.json` and read back exactly; without one, `show` gives the `## Intent` section of SPEC.md.
- `work-graph.plan` returns `items` in dependency order plus `orderingSource`, `dependencyAware` and `findings`; beads returns bv's first track and omits those three, so callers read `data.items` only. `work-graph.ready` returns every ready slice, where beads returns the first track.
- Absent optional capabilities: `tracker.create-detailed`, `update-detailed` and `find-by-key`; callers that gate on them (findings-as-beads, external-key dedupe) are off, and no error says so.
- Listing a mission of N slices is N+1 `rig` calls (one `slice show` each): fine for a TRD's few dozen tasks.
- `tracker.json` writes are locked per slice. A lock is taken over only when over 30 s old and its owner pid is gone, so a live holder is never robbed; that holds for writers on one machine, not for seats on different hosts sharing a file system.
- An unreadable `slice.yaml` (any error but "not found") is never read as "no dependencies": the item carries an `unreadable` message, `ready` and `plan` leave it out (a slice depending on it is reported as dangling), and `show`, `dep-add` and `dep-remove` fail with `UNREADABLE`. No `slice.yaml` at all means no edges. `execution.depends_on` is read as an inline list (`[a, "b"]`, `[]`), `null`, `~` or a block list (LF or CRLF; blank and comment lines allowed). Anything else is unreadable: a scalar or mapping value, a bare `depends_on:`, a non-list line under it, an item that is not one plain id, an empty or unclosed inline entry, a tab in the indentation, a duplicate `execution:` or `depends_on:`, or a `depends_on` with no `execution:` block.
- Every `rig` command the adapter runs is checked in CI against `rig scope ... --help` text captured from rig 0.8.5 (`tests/fixtures/openrig-scope/help`); capture a new command's help there first.
- `dep-add` and `dep-remove` write the whole edge list back without a lock, so simultaneous edits to one slice's edges can lose one. If `create`'s `tracker.json` write fails after the slice is made, no id is returned and a retry makes a second slice.
