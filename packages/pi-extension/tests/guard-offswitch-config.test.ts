import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { evaluateToolCall } from "../src/guards/tool-call";

/** TRD-002-TEST (REQ-007, AC-007-1, AC-007-2): off-switch and project config through the Pi adapter. */
let repo: string;
let elsewhere: string;
const saved = { g: process.env.ENSEMBLE_GUARDS, c: process.env.CLAUDE_PROJECT_DIR };
beforeAll(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "pi-offcfg-")));
  elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "pi-offcfg-host-")));
  const git = (...a: string[]) => spawnSync("git", ["-C", repo, ...a]);
  git("init", "-q", "-b", "main");
  git("-c", "user.email=p@e.x", "-c", "user.name=p", "commit", "-q", "--allow-empty", "-m", "i");
  git("checkout", "-q", "-b", "release-x"); // protected only by the project config
  mkdirSync(join(repo, ".ensemble"));
  writeFileSync(join(repo, ".ensemble", "guards.json"), JSON.stringify({ protectedBranches: ["release-x"] }));
});
afterAll(() => { rmSync(repo, { recursive: true, force: true }); rmSync(elsewhere, { recursive: true, force: true }); });
beforeEach(() => { delete process.env.ENSEMBLE_GUARDS; delete process.env.CLAUDE_PROJECT_DIR; });
afterEach(() => {
  if (saved.g === undefined) delete process.env.ENSEMBLE_GUARDS; else process.env.ENSEMBLE_GUARDS = saved.g;
  if (saved.c === undefined) delete process.env.CLAUDE_PROJECT_DIR; else process.env.CLAUDE_PROJECT_DIR = saved.c;
});

const commit = { toolName: "bash", input: { command: "git commit --allow-empty -m x" } };

describe("Pi adapter: REQ-007", () => {
  test("AC-007-2: a guards.json rule is read from the event cwd and blocks", () => {
    expect(evaluateToolCall(commit, repo)?.block).toBe(true);
  });
  test("AC-007-2: a subdirectory cwd still resolves the repo config", () => {
    mkdirSync(join(repo, "sub"), { recursive: true });
    expect(evaluateToolCall(commit, join(repo, "sub"))?.block).toBe(true);
  });
  test("AC-007-2 mutant: a cwd outside the repo cannot see the rule (test can fail)", () => {
    expect(evaluateToolCall(commit, elsewhere)).toBeUndefined();
  });
  test("AC-007-1: ENSEMBLE_GUARDS=0 allows the command", () => {
    process.env.ENSEMBLE_GUARDS = "0";
    expect(evaluateToolCall(commit, repo)).toBeUndefined();
  });
  test("AC-007-1: any other value does not disable", () => {
    process.env.ENSEMBLE_GUARDS = "1";
    expect(evaluateToolCall(commit, repo)?.block).toBe(true);
  });
});
