import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

/** The verb's source file; the command is registered only in a checkout that has it. */
export const PLUGIN_SYNC_SOURCE = "packages/development/lib/plugin-sync.js";
export const PLUGIN_SYNC_COMMAND = "ensemble-plugin-sync";

/** Runs `ensemble <args>` in `cwd` and resolves with its exit code and output; never rejects. */
export type RunEnsemble = (args: string[], cwd: string) => Promise<{ code: number; stdout: string; stderr: string }>;

const defaultRun: RunEnsemble = (args, cwd) =>
  new Promise((done) => {
    execFile("ensemble", args, { cwd, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const exit = (err as NodeJS.ErrnoException | null)?.code;
      const code = err ? (typeof exit === "number" ? exit : 1) : 0;
      done({ code, stdout: String(stdout), stderr: err && !stderr ? String(err.message) : String(stderr) });
    });
  });

/**
 * Turns the CLI's JSON envelope (or the failure text) into one message for the person. The sync
 * logic and the classification live in `ensemble plugin sync`; this only relays what it said.
 */
export function describeSyncResult(result: { code: number; stdout: string; stderr: string }): { message: string; level: "info" | "warning" | "error" } {
  let envelope: any;
  try {
    envelope = JSON.parse(result.stdout);
  } catch {
    return { message: `ensemble plugin sync did not return a result: ${result.stderr.trim() || "no output"}`, level: "error" };
  }
  const data = envelope?.data ?? envelope?.error?.details ?? envelope;
  if (result.code !== 0 || envelope?.ok === false) {
    const why = data?.note || envelope?.error?.message || "the sync did not run";
    return { message: `ensemble plugin sync: ${data?.status ?? envelope?.status ?? "failed"}. ${why}`, level: "warning" };
  }
  const lines = [`ensemble plugin sync: ${data.status}. ${data.note ?? ""}`.trim()];
  if (data.actions?.length) lines.push(`In each Claude Code session, run: ${data.actions.join(" then ")}`);
  if (data.restartClaude) lines.push(`Restart Claude Code sessions: ${(data.reasons ?? []).join("; ") || "a skill was renamed"}.`);
  if (data.restartCodex) lines.push("Restart Codex sessions: files under packages/codex changed.");
  if (data.installDependencies) lines.push("Dependencies changed: run npm ci in the checkout.");
  return { message: lines.join("\n"), level: "info" };
}

/**
 * Registers `/ensemble-plugin-sync [check]`, which runs `ensemble plugin sync --json` (with `--check`
 * when asked, else `--hold` followed by `--ack` once the result has been shown) in the repository and reports the result. It sends no reload to any session: Pi does
 * not load Claude Code plugins, so the command is how a person on Pi keeps a shared checkout current
 * and learns what the other runtimes need.
 *
 * Like the dispatcher commands it is a no-op when the checkout lacks the verb, because this
 * extension loads in every repository the host opens.
 */
export function registerPluginSyncCommand(pi: ExtensionAPI, repoRoot: string, run: RunEnsemble = defaultRun): void {
  if (!existsSync(resolve(repoRoot, PLUGIN_SYNC_SOURCE))) return;
  pi.registerCommand(PLUGIN_SYNC_COMMAND, {
    description: "Fast-forward this plugin checkout to its upstream branch and say which reloads the sessions need (add 'check' to only look)",
    getArgumentCompletions: (prefix: string) =>
      "check".startsWith(prefix.trim().toLowerCase()) ? [{ value: "check", label: "check", description: "Report only: move nothing, record nothing" }] : [],
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const check = args.trim().toLowerCase().split(/\s+/).includes("check");
      // Without --check the sync moves the checkout; --hold keeps it from recording the new commit
      // until the person has been shown the result, so a missed message is repeated by the next run.
      const result = await run(["plugin", "sync", "--json", ...(check ? ["--check"] : ["--hold"])], repoRoot);
      const { message, level } = describeSyncResult(result);
      let shown = false;
      try {
        if (ctx.hasUI) {
          ctx.ui.notify(message, level);
          shown = true;
        }
      } catch {
        // The host's UI failed; the message still reaches the person, on stderr.
      }
      if (!shown) process.stderr.write(`${message}\n`);
      if (!check && result.code === 0) {
        const ack = await run(["plugin", "sync", "--json", "--ack"], repoRoot);
        // The result is already shown; a failed record only means the next run repeats it, but say so.
        if (ack.code !== 0) process.stderr.write(`ensemble plugin sync could not record the sync; the next run will repeat this report. ${(ack.stderr || ack.stdout).trim()}\n`);
      }
    },
  });
}
