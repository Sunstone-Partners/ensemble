import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Guard enforcement for Pi (TRD-004, REQ-002). Registers a `tool_call` handler that
 * translates the Pi event into the guard's Claude-shaped stdin contract, runs the shared
 * engine in-process (packages/guards/lib/guards.js, unchanged), and denies by RETURNING
 * `{ block: true, reason }`. A throw fails OPEN on Pi (the host reports it through onError
 * and runs the tool), so every internal error is caught here: it is allowed, except for a
 * command that mentions `git push`, which fails closed (REQ-006).
 *
 * The literal require paths below let the extension bundle (bun build) inline the engine.
 */
interface Guards {
  checkSelfAccept(toolName: string, toolInput: unknown): { message: string } | null;
  checkBash(command: string, cfg: unknown, cwd: string): { message: string } | null;
  loadConfig(dir: string): unknown;
  projectDir(input: unknown): string;
  disabled(): boolean;
  mentionsGitPush(command: string): boolean;
}
interface Contract {
  guardInput(a: { toolName?: string; toolInput?: unknown; cwd?: string; sessionId?: string }): unknown;
}

/** Pi's lowercase tool names mapped to the casing the guard compares against. */
const TOOL_NAMES: Record<string, string> = { bash: "Bash", edit: "Edit", write: "Write" };

export function guardToolName(piName: unknown): string {
  return typeof piName === "string" ? (TOOL_NAMES[piName] ?? piName) : "";
}

export interface GuardVerdict {
  block: true;
  reason: string;
}

export function evaluateToolCall(
  event: { toolName?: unknown; input?: unknown },
  cwd: string,
  guards?: Guards,
  contract?: Contract,
): GuardVerdict | undefined {
  let command: string | undefined;
  let g: Guards | undefined = guards;
  try {
    g = guards ?? (require("../../../guards/lib/guards") as Guards);
    const c = contract ?? (require("../../../guards/lib/adapter-contract") as Contract);
    const toolName = guardToolName(event?.toolName);
    const toolInput = event?.input && typeof event.input === "object" ? event.input : {};
    const input = c.guardInput({ toolName, toolInput, cwd }) as { cwd: string };
    const self = g.checkSelfAccept(toolName, toolInput);
    if (self) return { block: true, reason: self.message };
    if (g.disabled() || toolName !== "Bash") return undefined;
    const cmd = (toolInput as { command?: unknown }).command;
    if (typeof cmd !== "string" || !cmd) return undefined;
    command = cmd;
    const res = g.checkBash(cmd, g.loadConfig(g.projectDir(input)), input.cwd);
    return res ? { block: true, reason: res.message } : undefined;
  } catch {
    if (g && typeof command === "string" && !safeDisabled(g) && safeGitPush(g, command)) {
      return {
        block: true,
        reason:
          "ensemble-guards [protected-branch]: internal error while analyzing a command that mentions git push; blocked (fail closed). Run the git command directly.",
      };
    }
    return undefined;
  }
}

function safeDisabled(g: Guards): boolean {
  try { return g.disabled(); } catch { return false; }
}
function safeGitPush(g: Guards, command: string): boolean {
  try { return g.mentionsGitPush(command); } catch { return /\bgit\b[\s\S]*\bpush\b/.test(command); }
}

export function registerGuardToolCall(pi: ExtensionAPI): void {
  pi.on("tool_call", (event, ctx) => {
    const cwd = (ctx as { cwd?: unknown } | undefined)?.cwd;
    return evaluateToolCall(event, typeof cwd === "string" && cwd ? cwd : process.cwd());
  });
}
