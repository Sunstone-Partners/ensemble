import { readFileSync } from "node:fs";
import { join } from "node:path";
import Module from "node:module";
import ts from "typescript";

/**
 * TRD-007-TEST (REQ-006, AC-006-1..3) for Pi: a crashing guard is injected behind the tool_call evaluator. The
 * battery passes on the real adapter and goes RED on every mutant that removes containment. Mutants are
 * in-memory edits of the real source, transpiled and loaded under the real file path.
 */
const FILE = join(__dirname, "..", "src", "guards", "tool-call.ts");
const SRC = readFileSync(FILE, "utf8");

type Evaluate = (e: unknown, cwd: string, g?: unknown, c?: unknown) => { block?: boolean } | undefined;

/** Points the adapter's `require` of the guard engine at a module that does not exist, as when the engine is not
 *  installed beside the extension. The engine stays loadable for every other test. */
function withoutEngine(src: string): string {
  const out = src.replace(/require\("(\.\.\/\.\.\/\.\.\/guards\/lib\/[a-z-]+)"\)/g, 'require("$1-missing")');
  if (out === src) throw new Error("engine require anchor missing");
  return out;
}

function load(src: string, env?: Record<string, string>): Evaluate {
  // The adapter is compiled in the host realm, where `process.env` is not the test's copy: give it its own.
  const prefix = env ? `const process = { env: ${JSON.stringify(env)} };\n` : "";
  const js = prefix + ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const M = Module as unknown as { new (id: string): any; _nodeModulePaths(d: string): string[] };
  const m = new M(FILE);
  m.filename = FILE;
  m.paths = M._nodeModulePaths(join(FILE, ".."));
  m._compile(js, FILE);
  return m.exports.evaluateToolCall;
}

const boom = () => { throw new Error("injected guard crash"); };
const crashing = {
  checkSelfAccept: () => null, checkBash: boom, loadConfig: () => ({}), projectDir: () => "/",
  disabled: () => false, mentionsGitPush: (c: string) => /git push/.test(c),
};
const contract = { guardInput: () => ({ cwd: "/" }) };
const bash = (command: string) => ({ toolName: "bash", input: { command } });

function battery(src: string): string[] {
  const v: string[] = [];
  const evaluate = load(src);
  const call = (e: unknown) => { try { return { r: evaluate(e, "/", crashing, contract), threw: false }; } catch { return { r: undefined, threw: true }; } };
  const ok = call(bash("ls -la"));
  if (ok.threw || ok.r !== undefined) v.push("AC-006-1/3: ordinary command must be allowed with no escape");
  const push = call(bash("git push origin main"));
  if (push.threw || push.r?.block !== true) v.push("AC-006-2: git push must fail closed");
  // The crash comes before the command was checked (the contract fails first): a push must still fail closed.
  const early = (() => { try { return { r: evaluate(bash("git push origin main"), "/", crashing, { guardInput: boom }), threw: false }; } catch { return { r: undefined, threw: true }; } })();
  if (early.threw || early.r?.block !== true) v.push("AC-006-2: git push must fail closed when the crash is before the command check");
  const hostile = call({ get toolName() { throw new Error("getter"); }, input: {} });
  if (hostile.threw) v.push("AC-006-3: hostile input must not escape");
  // The trust-store rule is not disableable, so a crash in the check itself must not let a write to the store through.
  const selfCrash = { ...crashing, checkSelfAccept: boom };
  const store = join("/home/u", ".ensemble", "trusted-" + "hooks.json");
  const guarded = (e: unknown, g: unknown = selfCrash) => { try { return { r: evaluate(e, "/", g, contract), threw: false }; } catch { return { r: undefined, threw: true }; } };
  for (const [tool, input] of [["write", { path: store, content: "{}" }], ["edit", { path: store, edits: [] }], ["bash", { command: `echo {} > ${store}` }]] as const) {
    const w = guarded({ toolName: tool, input });
    if (w.threw || w.r?.block !== true) v.push(`trust store: a crashing guard must block a ${tool} of the trust store`);
  }
  const offStore = (() => { const ev = load(src, { ENSEMBLE_GUARDS: "0" }); try { return ev({ toolName: "write", input: { path: store } }, "/", { ...selfCrash, disabled: () => true }, contract); } catch { return undefined; } })();
  if ((offStore as { block?: boolean } | undefined)?.block !== true) v.push("trust store: the off switch must not lift the fail-closed block");
  const plain = guarded({ toolName: "write", input: { path: "/work/a.txt", content: "x" } });
  if (plain.threw || plain.r !== undefined) v.push("ordinary command: a crashing guard must not block an ordinary file write");
  const commit = guarded(bash("git commit -m x"), crashing);
  if (commit.threw || commit.r?.block !== true) v.push("git push must fail closed for git commit too");
  return v;
}

/** The branch taken when the guard engine cannot be loaded: no engine is passed, so the adapter's own regex and the
 *  ENSEMBLE_GUARDS=0 switch decide. */
function noEngineBattery(src: string): string[] {
  const v: string[] = [];
  const run = (command: string, guardsEnv?: string) => {
    const evaluate = load(withoutEngine(src), guardsEnv === undefined ? {} : { ENSEMBLE_GUARDS: guardsEnv });
    try { return { r: evaluate(bash(command), "/"), threw: false }; } catch { return { r: undefined, threw: true }; }
  };
  const ordinary = run("ls -la");
  if (ordinary.threw || ordinary.r !== undefined) v.push("no engine: an ordinary command must be allowed with no escape");
  for (const cmd of ["git push origin main", "git -C /repo push --force", "git\tpush"]) {
    const push = run(cmd);
    if (push.threw || push.r?.block !== true) v.push(`no engine: ${JSON.stringify(cmd)} must fail closed`);
  }
  const storeCall = (guardsEnv?: string) => {
    const evaluate = load(withoutEngine(src), guardsEnv === undefined ? {} : { ENSEMBLE_GUARDS: guardsEnv });
    try { return evaluate({ toolName: "write", input: { path: join("/home/u", ".ensemble", "trusted-" + "hooks.json") } }, "/"); } catch { return undefined; }
  };
  if (storeCall()?.block !== true) v.push("no engine: a write to the trust store must fail closed");
  if (storeCall("0")?.block !== true) v.push("no engine: the off switch must not lift the trust store block");
  const commitNoEngine = run("git commit -m x");
  if (commitNoEngine.threw || commitNoEngine.r?.block !== true) v.push("no engine: git commit must fail closed");
  const off = run("git push origin main", "0");
  if (off.threw || off.r !== undefined) v.push("no engine: ENSEMBLE_GUARDS=0 must still be honoured");
  const notOff = run("git push origin main", "1");
  if (notOff.threw || notOff.r?.block !== true) v.push("no engine: only ENSEMBLE_GUARDS=0 turns the guard off");
  return v;
}

const sub = (s: string, from: string, to: string) => {
  if (!s.includes(from)) throw new Error("mutation anchor missing: " + from);
  return s.replace(from, to);
};
const MUTANTS: Array<[string, (s: string) => string, RegExp]> = [
  ["catch rethrows: exception escapes", (s) => sub(s, "  } catch {\n", "  } catch (e) {\n    throw e;\n"), /ordinary command|fail closed|hostile/],
  // The adapter has two catch blocks: the one around reading the event (first) and the main one that holds the fail-closed policy
  // fail-closed policy. `sub` replaces only the first match, so the main catch is anchored by the comment that opens it.
  ["main catch rethrows: a guard crash escapes", (s) => sub(s, "  } catch {\n    // The trust-store rule", "  } catch (e) {\n    throw e;\n    // The trust-store rule"), /ordinary command|fail closed|hostile/],
  ["git push no longer fails closed", (s) => sub(s, "if (command && (g ? !safeDisabled(g) && (safeGitPush(g, command) || GIT_COMMIT.test(command)) : !off && (GIT_PUSH.test(command) || GIT_COMMIT.test(command)))) {", "if (false) {"), /git push must fail closed/],
  ["the trust store no longer fails closed", (s) => sub(s, "if (trustStore) {", "if (false) {"), /trust store/],
  ["every internal error blocks", (s) => sub(s, "command && (g ? !safeDisabled(g) && (safeGitPush(g, command) || GIT_COMMIT.test(command)) : !off && (GIT_PUSH.test(command) || GIT_COMMIT.test(command)))) {", "true) {"), /ordinary command/],
  ["command read only after the guard code ran (the old order)", (s) => sub(sub(s, "command = typeof rawCommand === \"string\" ? rawCommand : \"\";", "command = \"\";"), "if (!command) return undefined;\n    const res", "const late = (toolInput as { command?: unknown }).command;\n    if (typeof late !== \"string\" || !late) return undefined;\n    command = late;\n    const res"), /before the command check/],
];

const NO_ENGINE_MUTANTS: Array<[string, (s: string) => string, RegExp]> = [
  ["the publish-command regex never matches", (s) => sub(s, "const GIT_PUSH = /\\bgit\\b[\\s\\S]*\\bpush\\b/;", "const GIT_PUSH = /^$/;"), /must fail closed/],
  ["the publish-command regex matches every command", (s) => sub(s, "const GIT_PUSH = /\\bgit\\b[\\s\\S]*\\bpush\\b/;", "const GIT_PUSH = /[\\s\\S]*/;"), /ordinary command/],
  ["ENSEMBLE_GUARDS=0 is ignored", (s) => sub(s, 'const off = process.env.ENSEMBLE_GUARDS === "0";', "const off = false;"), /ENSEMBLE_GUARDS=0 must still be honoured/],
  ["any ENSEMBLE_GUARDS value turns the guard off", (s) => sub(s, 'const off = process.env.ENSEMBLE_GUARDS === "0";', "const off = process.env.ENSEMBLE_GUARDS !== undefined;"), /only ENSEMBLE_GUARDS=0/],
];

describe("Pi guard containment without an engine", () => {
  test("the real adapter holds containment when the engine cannot be loaded", () => {
    expect(noEngineBattery(SRC)).toEqual([]);
  });
  test.each(NO_ENGINE_MUTANTS)("mutant \"%s\" turns the no-engine battery red", (_n, mutate, expected) => {
    const mutated = mutate(SRC);
    expect(mutated).not.toBe(SRC);
    const violations = noEngineBattery(mutated);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.join("\n")).toMatch(expected);
  });
});

describe("Pi guard containment is falsifiable", () => {
  test("the real adapter holds containment", () => {
    expect(battery(SRC)).toEqual([]);
  });
  test.each(MUTANTS)("mutant \"%s\" turns the battery red", (_n, mutate, expected) => {
    const mutated = mutate(SRC);
    expect(mutated).not.toBe(SRC);
    const violations = battery(mutated);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.join("\n")).toMatch(expected);
  });
});
