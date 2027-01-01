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
 * A closed dependency is satisfied: drop it so it is neither an edge nor a dangling finding. An unreadable item (its
 * dependency edges are unknown) is left out of the plan, so a slice that depends on it shows as dangling instead of
 * the unreadable one being scheduled as if it had no dependencies.
 */
// Two kinds of slice leave the planned scope, for different reasons:
//   - a closed slice is SATISFIED work: its edges are dropped, so a waiter is neither ordered behind it nor
//     reported dangling;
//   - a blocked slice is unavailable work: it leaves the array too, but the edge to it is KEPT, so the scan
//     reports the waiter as dangling on the blocker rather than scheduling it behind unavailable work.
const SATISFIED = new Set(['closed']);
const UNAVAILABLE = new Set(['blocked']);

function openItemsOnly(items) {
  const satisfied = new Set(items.filter((i) => SATISFIED.has(i.status)).map((i) => i.id));
  return items
    .filter((i) => !SATISFIED.has(i.status) && !UNAVAILABLE.has(i.status) && !i.unreadable)
    .map((i) => ({ ...i, dependencies: (i.dependencies || []).filter((d) => !satisfied.has(d.id)) }));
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
