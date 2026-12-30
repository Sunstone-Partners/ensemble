---
name: adapter-tracker-openrig
description: 'OpenRig tracker and work-graph adapter: missions are TRDs, slices are tasks, backed by `rig scope`. Explicitly selected only, never auto-detected; loaded by the toolchain resolver, not invoked by name.'
---

# OpenRig Tracker Adapter

Adapter (`adapter: openrig`) for the toolchain `tracker` and `work-graph` categories, backed by
`rig scope` (OpenRig missions and slices). It lets a project run planning and implementation with
no `.beads/` directory and no `br` or `bv` on PATH. It is a skill directory, not a command: the
resolver loads `adapter.yaml` and runs capabilities through `lib/toolchain/runner.js`.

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
| closed | written as `rig scope slice close --in-place` (status `done`; never moved to `closed/`). Read as closed: status `done`, `shipped`, `promoted`, `closed` or any `closed-*` (`closed-wontfix`, `closed-deferred`, `closed-superseded`, `closed-stale`), a `stage` of `retired` or `superseded`, or a slice under `<mission>/closed/` |
| blocked | read from the `status:` word, never written: `blocked`, `parked-with-evidence`, or any word containing `block` or `park` (rig scope's blocked bucket). It means unavailable work, neither free nor done, at every entry point: `tracker.show` and `tracker.list` report it as `in_progress` (the work-item vocabulary has no `blocked`; the beads adapter does the same for `deferred`), the default `list` omits it (`list blocked` and `list all` show it), `work-graph.ready` never offers it, `plan` and `graph-health` do not schedule it, it never satisfies a dependency, and a slice waiting on it gets a `graph-health` dangling-edge finding (`unhealthy`, detail "not present in the scanned scope"; `plan` has no findings field, so that slice is just absent from it). `tracker.set-status in_progress` refuses it (`INVALID_ARG`); `open` and `closed` still work |
| in_progress | `status: in_progress` in `tracker.json`, or the frontmatter word `in-flight`. Not offered by `work-graph.ready`; still planned. The `set-status` claim is an advisory marker, not a lock |

`tracker.*` capabilities must be argv, so they run `node ${ADAPTER_DIR}/openrig-scope.js <verb>`
(same pattern as `adapter-docs-site-folder`), which calls `rig scope ... --json`.
`work-graph.plan` and `work-graph.graph-health` run in-process in `work-graph-module.js`;
`work-graph.ready` is `openrig-scope.js ready`.

## Vocabulary

| Capability | Backing |
| --- | --- |
| `tracker.show` / `list` | `rig scope slice ls --state all` + `slice show` |
| `tracker.create` | `rig scope slice create <mission> <slug>`; mission from `ENSEMBLE_OPENRIG_MISSION` |
| `tracker.update` | `title`, `description`, `priority` and `owner` in the slice's `tracker.json`; any other field fails with `INVALID_ARG`. `null` (or an empty description, priority or owner) clears the field back to the slice's own; an empty title is refused |
| `tracker.close` / `close-with-reason` | `rig scope slice close --in-place --reason <word>`. `close` is `delivered`. `close-with-reason` takes free text, so only an explicit lead-in picks another outcome: the whole reason is, or starts with `<word>:`, one of `delivered`, `wontfix` (also `dropped`, `won't fix`), `deferred`, `superseded`, `stale`; any other text, even one containing those words, is `delivered`. A closed slice cannot be reopened, so say `wontfix:` etc. when the work was not done. The full reason and the commit go in the closure note |
| `tracker.comment` / `comments` | the `## Comments` section of PROGRESS.md (`slice progress --add --section Comments`) |
| `tracker.dep-add` / `dep-remove` | read-modify-write of `execution.depends_on` via `slice set --execution-depends-on` |
| `tracker.label` / `label-one` | `labels` in the slice's `tracker.json` (`rig scope` has no label verb). `tracker.label` takes comma-separated `ids` and `labels` and adds every label to every id (an unknown id changes nothing); `label-one` takes one of each |
| `tracker.set-status` | `closed` closes in place; `in_progress` is `status: in_progress` in `tracker.json`; `open` clears it; claiming a blocked slice is refused |
| `tracker.sync` | answered natively `{status: synced}` (every write is a file write) |
| `tracker.stage-export` | answered natively `{text: "", status: unavailable}` |
| `work-graph.ready` | open slices whose every dependency is closed, in slice order; a slice claimed with `set-status in_progress` is not offered again |
| `work-graph.plan` / `graph-health` | shared `scanWorkGraph` over the slices' edges; `scope` names the mission, as for `ready`. Closed slices are satisfied; unreadable and blocked ones are left out |

## Environment (names only)

`ENSEMBLE_OPENRIG_BIN` (the rig binary, default `rig`), `ENSEMBLE_OPENRIG_WORKSPACE` (passed as
`rig scope --workspace`), `OPENRIG_WORK_ROOT` (read by rig), `ENSEMBLE_OPENRIG_MISSION` (the
mission `create` writes into and the default scope of list, ready and plan).

## Known limits

- A closed task cannot be reopened: `rig scope` has no reopen verb, so `set-status open` on a
  closed item is `INVALID_ARG`.
- `tracker.create` needs `ENSEMBLE_OPENRIG_MISSION`; the contract has no mission input. The mission is the TRD: `implement-trd` (slice 4) creates the mission for the TRD and sets this variable, so each TRD task becomes a slice in it.
- Dependencies are optional. With none recorded, `work-graph.ready` is every open slice in slice order and `work-graph.plan` is that order; recorded `execution.depends_on` edges are honoured, but nothing requires them.
- `mission graph` is not used: it reads the advisory `depends_on`, not `execution.depends_on`.
- Labels, the in-progress marker, type, priority, owner, a changed title or description and comments are stored in the slice's own files, so they are visible in git diffs and survive without a daemon. The adapter never writes SPEC.md: a plan-approved slice locks it (`approved-spec-by`, `locked-artifacts`). Its own state goes to `tracker.json`, written whole to a temp file and renamed under a `tracker.json.lock` file, so two seats cannot lose each other's update. A label written in SPEC.md frontmatter by `rig` or a person is still shown, merged with those in `tracker.json`.
- `rig scope slice ls` omits closed slices by default; the adapter always passes `--state all`.
- Dependencies are within one mission. `rig scope` documents `execution.depends_on` as sibling slice dot-IDs, and `work-graph.ready` and `plan` read one mission at a time, so a dependency on a slice in another mission would never be satisfied (the dependent is never ready). `tracker.dep-add` therefore refuses a cross-mission edge with `INVALID_ARG`; an edge written by hand is reported by `plan` as dangling and keeps its slice out of `ready`.
- An unreadable `slice.yaml` (any error but "not found") is not treated as "no dependencies": the item carries an `unreadable` message, `work-graph.ready` leaves it out, and the verbs that read or write its dependency edges (`show`, `dep-add`, `dep-remove`) fail with `UNREADABLE`. `work-graph.plan` also leaves it out, so a slice that depends on it is reported as dangling. A slice with no `slice.yaml` at all has no edges.
- A description set at `create` or `update` is stored in `tracker.json` and read back exactly (JSON, no escaping). A slice made by `rig scope` shows the `## Intent` section of its SPEC.md when `tracker.json` has none.
- `work-graph.plan` returns `items` in dependency order plus `orderingSource`, `dependencyAware` and `findings`. The beads adapter returns bv's first track (`plan.tracks[0].items`) and omits those three fields, so callers read `data.items` only. `work-graph.ready` returns every ready slice, where beads returns the first track.
- Absent optional capabilities: `tracker.create-detailed`, `update-detailed` and `find-by-key`. Callers that gate on them (findings-as-beads, external-key dedupe) are off with this adapter, and no error says so.
- `readItem` runs `rig scope slice show` once per slice, so listing a mission with N slices is N+1 calls. Fine for a TRD's few dozen tasks.
- `tracker.json` writes are locked per slice. A lock is taken over only when it is over 30 s old and its owner pid no longer exists, so a live holder is never robbed; that test holds for writers on one machine, not for seats on different hosts sharing a file system.
- `slice.yaml` `execution.depends_on` is read as an inline list or a block list (blank and comment lines allowed). Any other form, or an id starting with a dash, marks the slice unreadable rather than dependency-free.
- Every `rig` command the adapter runs is checked in CI against `rig scope ... --help` text captured from rig 0.8.5 (`tests/fixtures/openrig-scope/help`, whose README lists where the adapter and the CLI differ). Capture a new command's help there before the adapter calls it.
- `dep-add` and `dep-remove` write the whole edge list back without a lock, so two seats editing one slice's edges at the same instant can lose one. If `create`'s `tracker.json` write fails after the slice is made, no id is returned and a retry makes a second slice.
