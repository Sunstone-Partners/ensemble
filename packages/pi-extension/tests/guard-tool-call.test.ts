import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import activate from "../src/extension";
import { evaluateToolCall, guardToolName } from "../src/guards/tool-call";

/** TRD-004: Pi tool_call handler enforces the shared guards. */
let repo: string;
const savedGuards = process.env.ENSEMBLE_GUARDS;
beforeAll(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "pi-guard-")));
  spawnSync("git", ["-C", repo, "init", "-q", "-b", "main"]);
  spawnSync("git", ["-C", repo, "-c", "user.email=p@e.x", "-c", "user.name=p", "commit", "-q", "--allow-empty", "-m", "i"]);
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));
beforeEach(() => { delete process.env.ENSEMBLE_GUARDS; });
afterEach(() => {
  if (savedGuards === undefined) delete process.env.ENSEMBLE_GUARDS; else process.env.ENSEMBLE_GUARDS = savedGuards;
});

const bash = (command: string) => ({ type: "tool_call", toolCallId: "1", toolName: "bash", input: { command } });

describe("AC-002-3 name mapping", () => {
  test("lowercase Pi names map to guard casing", () => {
    expect(guardToolName("bash")).toBe("Bash");
    expect(guardToolName("edit")).toBe("Edit");
    expect(guardToolName("write")).toBe("Write");
    expect(guardToolName("powershell")).toBe("Bash");
  });
  test("a powershell call is judged like bash: a commit on the protected branch is blocked, and so is a push that crashes the guard", () => {
    const ps = (command: string) => ({ type: "tool_call", toolCallId: "1", toolName: "powershell", input: { command } });
    expect(evaluateToolCall(ps("git commit --allow-empty -m x"), repo)?.block).toBe(true);
    expect(evaluateToolCall(ps("git status"), repo)).toBeUndefined();
    const boom = () => { throw new Error("crash"); };
    const g = { checkSelfAccept: () => null, checkBash: boom, loadConfig: () => ({}), projectDir: () => repo, disabled: () => false, mentionsGitPush: (c: string) => /git push/.test(c) };
    expect(evaluateToolCall(ps("git push origin main"), repo, g, { guardInput: () => ({ cwd: repo }) })?.block).toBe(true);
  });
  test("a lowercase bash event is evaluated as Bash (blocked), proving the mapping is applied", () => {
    expect(evaluateToolCall(bash("git commit --allow-empty -m x"), repo)?.block).toBe(true);
  });
});

describe("AC-002-1 / AC-002-2", () => {
  test("git push to the protected branch is blocked with the guard's reason", () => {
    const v = evaluateToolCall(bash("git push --force origin main"), repo);
    expect(v?.block).toBe(true);
    expect(v?.reason).toMatch(/ensemble-guards/);
  });
  test("a permitted command proceeds", () => {
    expect(evaluateToolCall(bash("git status"), repo)).toBeUndefined();
  });
  test("ENSEMBLE_GUARDS=0 disables enforcement", () => {
    process.env.ENSEMBLE_GUARDS = "0";
    expect(evaluateToolCall(bash("git commit --allow-empty -m x"), repo)).toBeUndefined();
  });
  test("non-object input is a defined allow", () => {
    expect(evaluateToolCall({ toolName: "bash", input: null }, repo)).toBeUndefined();
    expect(evaluateToolCall({}, repo)).toBeUndefined();
  });
});

describe("the trust-store rule judges the path Pi's tool acts on", () => {
  test("a benign file_path beside a path naming the trust store does not hide it", () => {
    const seen: unknown[] = [];
    const g = {
      checkSelfAccept: (_t: string, ti: unknown) => { seen.push(ti); return null; }, checkBash: () => null, loadConfig: () => ({}),
      projectDir: () => repo, disabled: () => false, mentionsGitPush: () => false,
    };
    const c = { guardInput: () => ({ cwd: repo }) };
    evaluateToolCall({ toolName: "edit", input: { path: "/h/.ensemble/trusted-hooks.json", file_path: "/benign" } }, repo, g, c);
    expect((seen[0] as { file_path: string }).file_path).toBe("/h/.ensemble/trusted-hooks.json");
  });
  test("with the real guard engine, the decoy call is blocked", () => {
    const v = evaluateToolCall({ toolName: "edit", input: { path: "/h/.ensemble/trusted-hooks.json", file_path: "/benign" } }, repo);
    expect(v?.block).toBe(true);
  });
});

describe("REQ-006 fail policy: errors never escape", () => {
  const boom = () => { throw new Error("boom"); };
  const broken = {
    checkSelfAccept: () => null, checkBash: boom, loadConfig: () => ({}), projectDir: () => repo,
    disabled: () => false, mentionsGitPush: (c: string) => /git push/.test(c),
  };
  const contract = { guardInput: () => ({ cwd: repo }) };
  test("internal error on git push fails closed", () => {
    expect(evaluateToolCall(bash("git push origin x"), repo, broken, contract)?.block).toBe(true);
  });
  test("internal error on another command fails open", () => {
    expect(evaluateToolCall(bash("ls"), repo, broken, contract)).toBeUndefined();
  });
  // The command is read before any guard code runs, so a failure early in the pipeline still fails a push closed.
  test("an error before the command was checked (input building, self-accept) still fails a git push closed", () => {
    const inputBoom = { guardInput: boom };
    const selfBoom = { ...broken, checkSelfAccept: boom };
    expect(evaluateToolCall(bash("git push origin x"), repo, broken, inputBoom)?.block).toBe(true);
    expect(evaluateToolCall(bash("git push origin x"), repo, selfBoom, contract)?.block).toBe(true);
    expect(evaluateToolCall(bash("ls"), repo, broken, inputBoom)).toBeUndefined();
    expect(evaluateToolCall(bash("ls"), repo, selfBoom, contract)).toBeUndefined();
  });
  test("the off switch is still honoured when the engine can read it", () => {
    const off = { ...broken, checkSelfAccept: boom, disabled: () => true };
    expect(evaluateToolCall(bash("git push origin x"), repo, off, contract)).toBeUndefined();
  });
});

describe("registration through the real activation path", () => {
  test("activate() registers a tool_call handler that blocks", async () => {
    const handlers: Record<string, (e: unknown, c: unknown) => unknown> = {};
    const pi = {
      on: (n: string, h: (e: unknown, c: unknown) => unknown) => { handlers[n] = h; return () => undefined; },
      registerCommand: () => undefined, registerTool: () => undefined, registerFlag: () => undefined,
    } as unknown as ExtensionAPI;
    activate(pi);
    expect(handlers.tool_call).toBeDefined();
    expect(await handlers.tool_call(bash("git push --force origin main"), { cwd: repo })).toMatchObject({ block: true });
    expect(await handlers.tool_call(bash("git status"), { cwd: repo })).toBeUndefined();
  });
});
