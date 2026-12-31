import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { registerDispatcherCommand } from "./dispatcher-commands";
import { registerGuardToolCall } from "./guards/tool-call";
import { registerLifecycleHooks } from "./lifecycle/adapter";
import { registerModelRoleCheck } from "./model-roles";
import { registerPluginSyncCommand } from "./plugin-sync-command";

/**
 * Walks up from `startDir` looking for a `.git` directory to find the
 * repo root. Falls back to `startDir` if none is found (e.g. a repo
 * checked out without its .git, or a sandboxed/shallow environment).
 */
function resolveRepoRoot(startDir: string): string {
  let current = startDir;
  for (;;) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return startDir;
    current = parent;
  }
}

/**
 * Registers native Pi/OMP completion for the six markdown-prompt
 * dispatcher commands (prd/trd/issue/feature/reqnroll/standards). Each registration is a
 * no-op in any repo that doesn't have the corresponding dispatcher skill -- see
 * registerDispatcherCommand's own doc comment -- so this extension
 * loading globally in every session never pollutes an unrelated
 * repo's command list.
 *
 * It registers `/ensemble-plugin-sync` where the checkout has the verb, and the command lifecycle
 * hooks adapter, which is likewise
 * inert unless the repo has an `.ensemble/hooks.yaml`.
 *
 * Unlike those, two handlers register in every session, because Ensemble
 * agents and the guards apply in any repository. The model-role check says
 * nothing unless a spawn asked for a tier role (`high`, `medium`) that the
 * user has not set; see model-roles.ts. The guard `tool_call` handler runs the
 * shared guard engine on each tool call and blocks a denied one (a protected
 * branch push, a trust-store edit); see guards/tool-call.ts.
 */
function activate(pi: ExtensionAPI): void {
  const repoRoot = resolveRepoRoot(process.cwd());

  registerDispatcherCommand(pi, repoRoot, {
    name: "ensemble-prd",
    skillRelPath: "packages/product/skills/ensemble-prd/SKILL.md",
    forwardTo: "ensemble:prd",
    description: "Dispatch to a PRD-management subcommand (create, refine, ...)",
  });
  registerDispatcherCommand(pi, repoRoot, {
    name: "ensemble-trd",
    skillRelPath: "packages/development/skills/ensemble-trd/SKILL.md",
    forwardTo: "ensemble:trd",
    description: "Dispatch to a TRD-management subcommand (create, refine, analyze, ...)",
  });
  registerDispatcherCommand(pi, repoRoot, {
    name: "ensemble-issue",
    skillRelPath: "packages/development/skills/ensemble-issue/SKILL.md",
    forwardTo: "ensemble:issue",
    description: "Dispatch to an issue-management subcommand by keyword (fix, list, resume, status, abandon)",
  });
  registerDispatcherCommand(pi, repoRoot, {
    name: "ensemble-feature",
    skillRelPath: "packages/development/skills/ensemble-feature/SKILL.md",
    forwardTo: "ensemble:feature",
    description: "Dispatch to the feature-lifecycle workflow by keyword (new, resume, status, abandon)",
  });
  registerDispatcherCommand(pi, repoRoot, {
    name: "ensemble-reqnroll",
    skillRelPath: "packages/product/skills/ensemble-reqnroll/SKILL.md",
    forwardTo: "ensemble:reqnroll",
    description: "Dispatch to a PRD-to-Reqnroll acceptance-test subcommand by keyword (features, feature-drift, bindings, binding-drift, tdd)",
  });
  registerDispatcherCommand(pi, repoRoot, {
    name: "ensemble-standards",
    skillRelPath: "packages/core/skills/ensemble-standards/SKILL.md",
    forwardTo: "ensemble:standards",
    description: "Dispatch to a coding-standards subcommand by keyword (discover, inject, fold)",
  });

  registerPluginSyncCommand(pi, repoRoot);
  registerLifecycleHooks(pi, repoRoot);
  registerModelRoleCheck(pi);
  registerGuardToolCall(pi);
}

export default activate;
