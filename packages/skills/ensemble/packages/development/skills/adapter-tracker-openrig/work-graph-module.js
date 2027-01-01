'use strict';

/**
 * In-process `work-graph.plan` and `work-graph.graph-health` for the OpenRig adapter
 * (OPR.99.0.1 slice 1). `rig scope` has no plan or health command and `rig scope mission graph`
 * reads the advisory `depends_on`, not `execution.depends_on`, so both are computed here from the
 * slices' own edges with the shared pure scan (`lib/toolchain/work-graph-scan.js`), exactly as the
 * kata adapter does. `work-graph.ready` is an argv capability (`openrig-scope.js ready`).
 *
 * `ctx.fetchItems()` (async, returns normalized items) is injectable for tests; otherwise the
 * items are read through `openrig-scope.js`, which calls `rig scope`.
 */

const { isPlanned } = require('./openrig-scope.js');

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

/**
 * Resolve a toolchain library by layout: monorepo (`packages/development`), Pi (`vendor/lib` beside
 * `skills/`), or Codex (`skills/vendor/lib`). Throws a coded LIB_NOT_FOUND error if none resolve.
 */
function requireToolchainLib(name) {
  const candidates = [
    `../../lib/toolchain/${name}`,
    `../../vendor/lib/toolchain/${name}`,
    `../vendor/lib/toolchain/${name}`,
  ];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch (e) {
      const missing = e && e.code === 'MODULE_NOT_FOUND' && typeof e.message === 'string' && e.message.includes(candidate);
      if (!missing) throw e;
    }
  }
  const err = new Error(`toolchain library '${name}' not found (tried ${candidates.join(', ')})`);
  err.code = 'LIB_NOT_FOUND';
  throw err;
}

const HANDLED = new Set(['work-graph.plan', 'work-graph.graph-health']);

/**
 * The items `work-graph.plan` and `work-graph.graph-health` scan: the schedulable set, by the same rule `ready` uses
 * (`isPlanned` in openrig-scope.js, which also says what a blocked slice means to every entry point).
 * A closed dependency is satisfied: drop it so it is neither an edge nor a dangling finding. An unreadable item (its
 * dependency edges are unknown) and a blocked one (rig scope's blocked bucket: somebody said it cannot move) are left out
 * of the plan, so a slice that depends on either is reported as a dangling edge (and left out of the plan's order, which
 * the shared scan does for any item with a dangling edge) instead of the unavailable one being scheduled as if it were
 * free work.
 */
function openItemsOnly(items) {
  const closed = new Set(items.filter((i) => i.status === 'closed').map((i) => i.id));
  return items
    .filter(isPlanned)
    .map((i) => ({ ...i, dependencies: (i.dependencies || []).filter((d) => !closed.has(d.id)) }));
}

function defaultFetchItems(ctx) {
  const { makeBackend } = require('./openrig-scope.js');
  const env = ctx.env || process.env;
  const missionName = env.ENSEMBLE_OPENRIG_MISSION || '';
  // `scope` names a mission, as it does for work-graph.ready; without it the project's current mission is planned.
  // `rig scope` runs in the caller's project directory (`ctx.cwd`), not the process's own, as the kata adapter module does.
  return async (args) => makeBackend(env, undefined, ctx.cwd).allItems((args && args.scope) || missionName);
}

async function run(capability, args, ctx = {}) {
  if (!HANDLED.has(capability)) {
    return fail('NOT_ALLOWED', `openrig work-graph module does not handle '${capability}'`);
  }
  try {
    const fetchItems = typeof ctx.fetchItems === 'function' ? ctx.fetchItems : defaultFetchItems(ctx);
    const items = await fetchItems(args || {});
    if (!Array.isArray(items)) return fail('BAD_OUTPUT', 'openrig item list is not an array');

    const { scanWorkGraph, isGraphHealthy } = requireToolchainLib('work-graph-scan');
    const scan = scanWorkGraph(openItemsOnly(items));
    const orderingSource = (ctx.manifest && ctx.manifest.adapter) || 'openrig';
    if (capability === 'work-graph.plan') {
      return {
        ok: true,
        capability,
        data: { items: scan.ordered, orderingSource, dependencyAware: true, findings: scan.findings },
      };
    }
    const health = isGraphHealthy(scan);
    return {
      ok: true,
      capability,
      data: { status: health.status, findings: health.findings, orderingSource, dependencyAware: true },
    };
  } catch (error) {
    const code = error && error.code === 'LIB_NOT_FOUND' ? 'LIB_NOT_FOUND' : 'MODULE_FAILED';
    return fail(code, error && error.message ? error.message : String(error));
  }
}

module.exports = { openItemsOnly, run };
