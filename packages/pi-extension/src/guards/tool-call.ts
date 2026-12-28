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

/**
 * Pi's lowercase tool names mapped to the casing the guard compares against. `powershell` is Pi's optional Windows shell
 * tool; its input is the same `{ command }` as `bash` (PowerShellToolInput = BashToolInput in @earendil-works/pi-coding-agent
 * 0.87.1), so it is judged as a shell command.
 */
const TOOL_NAMES: Record<string, string> = { bash: "Bash", powershell: "Bash", edit: "Edit", write: "Write" };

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
  let g: Guards | undefined = guards;
  // The command is read before anything that can throw (loading the guard engine, building its input, the
  // self-accept check), so a failure in any of those still reaches the fail-closed branch below.
  let toolName = "";
  let toolInput: object = {};
  let command = "";
  let trustStore = false;
  try {
    toolName = guardToolName(event?.toolName);
    toolInput = event?.input && typeof event.input === "object" ? event.input : {};
    const rawCommand = toolName === "Bash" ? (toolInput as { command?: unknown }).command : undefined;
    command = typeof rawCommand === "string" ? rawCommand : "";
    trustStore = namesTrustStore(toolInput, command);
  } catch {
    return undefined; // an event that cannot be read has no command to check, and must never escape
  }
  try {
    g = guards ?? (require("../../../guards/lib/guards") as Guards);
    const c = contract ?? (require("../../../guards/lib/adapter-contract") as Contract);
    const input = c.guardInput({ toolName, toolInput, cwd }) as { cwd: string };
    // Pi's edit and write tools act on `path`, so it wins over any `file_path` the call also carries: a decoy there
    // must not hide the real target from the (not disableable) trust-store rule.
    const pathKey = (toolInput as { path?: unknown }).path;
    const self = g.checkSelfAccept(toolName, typeof pathKey === "string" ? { ...toolInput, file_path: pathKey } : toolInput);
    if (self) return { block: true, reason: self.message };
    if (g.disabled() || toolName !== "Bash") return undefined;
    if (!command) return undefined;
    const res = g.checkBash(command, g.loadConfig(g.projectDir(input)), input.cwd);
    return res ? { block: true, reason: res.message } : undefined;
  } catch {
    // The trust-store rule is not disableable, so neither the off switch nor a guard engine that failed lifts it.
    if (trustStore) {
      return {
        block: true,
        reason:
          "ensemble-guards [trust-self-accept]: internal error while checking a call that names the trust store; blocked (fail closed).",
      };
    }
    // With no guard engine (it could not be loaded) the config cannot be read, so a push or a commit fails closed; the
    // environment off switch (ENSEMBLE_GUARDS=0, the one the engine's disabled() reads) is still honoured.
    const off = process.env.ENSEMBLE_GUARDS === "0";
    if (command && (g ? !safeDisabled(g) && (safeGitPush(g, command) || GIT_COMMIT.test(command)) : !off && (GIT_PUSH.test(command) || GIT_COMMIT.test(command)))) {
      return {
        block: true,
        reason:
          "ensemble-guards [protected-branch]: internal error while analyzing a command that mentions git push or git commit; blocked (fail closed). Run the git command directly.",
      };
    }
    return undefined;
  }
}

const GIT_PUSH = /\bgit\b[\s\S]*\bpush\b/;
const GIT_COMMIT = /\bgit\b[\s\S]*\bcommit\b/;
const TRUST_STORE = /trusted-hook/i;

/** True when the call's target path, or its shell command, names the trust store. Never throws. */
function namesTrustStore(input: object, command: string): boolean {
  const o = input as Record<string, unknown>;
  const paths = [o.path, o.file_path, o.filePath, o.notebook_path];
  return TRUST_STORE.test(command) || paths.some((p) => typeof p === "string" && TRUST_STORE.test(p));
}

function safeDisabled(g: Guards): boolean {
  try { return g.disabled(); } catch { return false; }
}
function safeGitPush(g: Guards, command: string): boolean {
  try { return g.mentionsGitPush(command); } catch { return GIT_PUSH.test(command); }
}

export function registerGuardToolCall(pi: ExtensionAPI): void {
  pi.on("tool_call", (event, ctx) => {
    const cwd = (ctx as { cwd?: unknown } | undefined)?.cwd;
    return evaluateToolCall(event, typeof cwd === "string" && cwd ? cwd : process.cwd());
  });
}
