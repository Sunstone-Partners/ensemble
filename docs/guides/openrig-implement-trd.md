# Implementing a TRD on OpenRig (no beads)

A project that sets `tracker: openrig` and `work-graph: openrig` in `.ensemble/toolchain.yaml` runs `implement-trd-tasks`,
`implement-bead`, `beads-build` and `beads-build-wave` with no `.beads/` directory and no `br` or `bv` on PATH. The adapter
is `adapter-tracker-openrig` (see its `SKILL.md`); this guide records how the engine maps onto it and what is proven.

## How a TRD maps

- An `epic` create makes, or reuses, the OpenRig mission named after the TRD title. The mission name is remembered in
  `ENSEMBLE_OPENRIG_MISSION` or, when that is unset, in `.ensemble/openrig-mission`, so a later session lands in the same mission.
- The epic, each phase story and each task are slices. The epic and the stories carry the labels `kind:epic` and `kind:story`.
- An edge of type `blocks` is the slice's `execution.depends_on`. Any other edge type is ignored. As in beads, the story and the
  epic are blocked by their children, so they become ready only after every task under them is closed.

## Bead lifecycle events (`bead-observer.js`)

The toolchain runner observes the mutating capability names (`tracker.create`, `set-status`, `close`, `close-with-reason`,
`update`, ...), keyed by the `[trd:<slug>:...]` title prefix the scaffold writes. The adapter takes no part, so creating or
closing a slice raises the same event as creating or closing a bead. The observer is unchanged. Not run here: a hooks
consumer of those events in a live session.

## How resume finds an existing graph

`implement scaffold` lists the tracker and matches by title prefix (the openrig adapter has no `find-by-key`). The adapter's
`list` returns every slice of the current mission, closed ones included, so a second `scaffold` reports `created 0, reused N`.
A remembered mission that no longer exists lists as empty and the epic create makes it again.

## What the skills do without beads

The four skills create and drive the graph only through `tracker.*` and `work-graph.*` capabilities; they name `.beads/`
only as paths to ignore in a dirty-tree check, and the beads-stage step is skipped when `tracker.stage-export` is
unavailable. Running the helpers they call against a project with no beads found two defects, both fixed here:

- `trd-cli beads-label` (the preflight label backfill) and every other caller that holds a loaded adapter manifest failed with
  "manifest uses ${ADAPTER_DIR} but the caller supplied no adapter directory". A manifest loaded by `loadAdapter` now remembers
  its directory and the runner expands the token from it.
- `lib/handoff.js` ran `br list` directly. When the project's tracker is not beads it now reads `tracker.list` from the adapter.

## What is proven, and what is not

`tests/openrig-end-to-end.test.js` runs the real `ensemble implement scaffold`, `toolchain-cli` and `handoff` in separate
processes against a stand-in `rig` (state in files; its answers are checked against JSON recorded from rig 0.8.5) with `br`
and `bv` absent: a two-task TRD becomes four slices and four edges, only task 1 is ready, after task 1 closes a new process
scaffolds nothing again and only task 2 is ready, and closing the rest leaves every slice done. Not run: the whole
`implement-trd-tasks` command, which delegates to builder agents and needs live agents.
