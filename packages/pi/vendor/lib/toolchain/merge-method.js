'use strict';

/**
 * The repository's configured merge method (issue #787).
 *
 * `host.change-request-merge` takes an optional `method`. A repository that always merges one
 * way sets it once, in its own `.ensemble/toolchain.yaml`:
 *
 *   adapters:
 *     azure-devops:
 *       mergeMethod: merge    # squash | merge | rebase
 *
 * An explicit `method` wins, then this setting, then the adapter's own default (its base `run`
 * template). It is applied in the runner, so every caller honours it.
 */

const MERGE_CAPABILITY = 'host.change-request-merge';

/**
 * The arguments one capability call runs with, once the configured merge method is applied.
 *
 * A configured method the adapter does not declare in `variants.method` is refused here and
 * never dropped: an adapter with no `method` variants at all would otherwise ignore it and merge
 * with its default strategy.
 *
 * @param {{adapterId: string, capability: string, cap: {variants?: object}, args: Record<string, unknown>, mergeMethod?: string}} input
 * @returns {{args: Record<string, unknown>} | {envelope: {ok:false, error:{code:'NOT_ALLOWED', message:string}}}}
 */
function applyMergeMethod({ adapterId, capability, cap, args, mergeMethod }) {
  if (capability !== MERGE_CAPABILITY || mergeMethod === undefined) return { args };
  if (args.method !== undefined && args.method !== null) return { args };

  const declared = Object.keys((cap.variants && cap.variants.method) || {});
  if (!declared.includes(mergeMethod)) {
    return {
      envelope: {
        ok: false,
        error: {
          code: 'NOT_ALLOWED',
          message:
            `${adapterId}: adapters.${adapterId}.mergeMethod in .ensemble/toolchain.yaml is '${mergeMethod}', ` +
            `which this adapter does not support (supported: ${declared.join(', ') || 'none'})`
        }
      }
    };
  }
  return { args: { ...args, method: mergeMethod } };
}

module.exports = { applyMergeMethod, MERGE_CAPABILITY };
