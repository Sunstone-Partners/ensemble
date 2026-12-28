import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import activate from "../src/extension";

/**
 * TRD-004-TEST (AC-002-1, AC-002-2, AC-002-3): entry-point proof. Everything enters through `activate(fakePi)`,
 * the function Pi calls on load. The fake host behaves as Pi does for `tool_call`: it runs the registered handlers
 * and executes the tool ONLY when no handler returned `{ block: true }`; a throwing handler fails open. "Blocked"
 * is read from a real side effect (a real remote that does or does not receive the push), never from a mock.
 */
type Handler = (e: unknown, c: unknown) => unknown;
let root: string, work: string, remote: string;
const saved = process.env.ENSEMBLE_GUARDS;
const git = (cwd: string, ...a: string[]) =>
  spawnSync("git", ["-C", cwd, "-c", "user.email=p@e.x", "-c", "user.name=p", ...a], { encoding: "utf8" });

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "pi-guard-ep-")));
  remote = join(root, "remote.git");
  work = join(root, "work");
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  spawnSync("git", ["init", "-q", "-b", "main", work]);
  git(work, "commit", "-q", "--allow-empty", "-m", "i");
  git(work, "remote", "add", "origin", remote);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => { delete process.env.ENSEMBLE_GUARDS; });
afterEach(() => { if (saved === undefined) delete process.env.ENSEMBLE_GUARDS; else process.env.ENSEMBLE_GUARDS = saved; });

function loadHost() {
  const handlers: Record<string, Handler[]> = {};
  const pi = {
    on: (n: string, h: Handler) => { (handlers[n] ??= []).push(h); return () => undefined; },
    registerCommand: () => undefined, registerTool: () => undefined, registerFlag: () => undefined,
  } as unknown as ExtensionAPI;
  activate(pi);
  /** Pi's tool path: tool_call handlers first, execute only if none blocked. */
  return async (toolName: string, input: Record<string, unknown>) => {
    for (const h of handlers.tool_call ?? []) {
      let r: any;
      try { r = await h({ type: "tool_call", toolCallId: "1", toolName, input }, { cwd: work }); } catch { r = undefined; }
      if (r?.block) return { executed: false, reason: String(r.reason) };
    }
    if (toolName === "bash") spawnSync("bash", ["-c", String(input.command)], { cwd: work });
    if (toolName === "write") writeFileSync(String(input.path), String(input.content));
    return { executed: true, reason: "" };
  };
}
const remoteHasMain = () => git(remote, "rev-parse", "--verify", "-q", "refs/heads/main").status === 0;

describe("Pi entry point enforces the guard", () => {
  test("AC-002-1: git push to the protected branch does not execute and the reason is surfaced", async () => {
    const call = loadHost();
    const r = await call("bash", { command: "git push origin main" });
    expect(r.executed).toBe(false);
    expect(r.reason).toMatch(/ensemble-guards/);
    expect(remoteHasMain()).toBe(false);
  });
  test("AC-002-2: a permitted command runs unimpeded", async () => {
    const call = loadHost();
    const marker = join(work, "marker.txt");
    const r = await call("bash", { command: "touch marker.txt" });
    expect(r.executed).toBe(true);
    expect(existsSync(marker)).toBe(true);
  });
  test("AC-002-3: lowercase `bash` is evaluated as the guard's `Bash` (not passed through raw)", async () => {
    const { guardToolName } = require("../src/guards/tool-call") as { guardToolName: (n: unknown) => string };
    expect(guardToolName("bash")).toBe("Bash");
    expect(guardToolName("powershell")).toBe("Bash");
    expect(guardToolName("edit")).toBe("Edit");
    expect(guardToolName("write")).toBe("Write");
    expect(guardToolName("read")).toBe("read"); // an unmapped name passes through unchanged
    expect(guardToolName(undefined)).toBe("");
    const call = loadHost();
    // Only a Bash-evaluated call can be denied here; a raw lowercase name makes the guard skip it.
    expect((await call("bash", { command: "git push origin main" })).executed).toBe(false);
    expect(remoteHasMain()).toBe(false);
  });
});
