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

function load(src: string): Evaluate {
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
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
  return v;
}

const sub = (s: string, from: string, to: string) => {
  if (!s.includes(from)) throw new Error("mutation anchor missing: " + from);
  return s.replace(from, to);
};
const MUTANTS: Array<[string, (s: string) => string, RegExp]> = [
  ["catch rethrows: exception escapes", (s) => sub(s, "  } catch {\n", "  } catch (e) {\n    throw e;\n"), /ordinary command|fail closed|hostile/],
  // The adapter has two catch blocks: the one around reading the event (first) and the main one that holds the git push
  // fail-closed policy. `sub` replaces only the first match, so the main catch is anchored by the comment that opens it.
  ["main catch rethrows: a guard crash escapes", (s) => sub(s, "  } catch {\n    // With no guard engine", "  } catch (e) {\n    throw e;\n    // With no guard engine"), /ordinary command|fail closed|hostile/],
  ["git push no longer fails closed", (s) => sub(s, "if (command && (g ? !safeDisabled(g) && safeGitPush(g, command) : !off && GIT_PUSH.test(command))) {", "if (false) {"), /git push must fail closed/],
  ["every internal error blocks", (s) => sub(s, "command && (g ? !safeDisabled(g) && safeGitPush(g, command) : !off && GIT_PUSH.test(command))) {", "true) {"), /ordinary command/],
  ["command read only after the guard code ran (the old order)", (s) => sub(sub(s, "command = typeof rawCommand === \"string\" ? rawCommand : \"\";", "command = \"\";"), "if (!command) return undefined;\n    const res", "const late = (toolInput as { command?: unknown }).command;\n    if (typeof late !== \"string\" || !late) return undefined;\n    command = late;\n    const res"), /before the command check/],
];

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
