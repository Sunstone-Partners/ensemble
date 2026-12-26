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
  const hostile = call({ get toolName() { throw new Error("getter"); }, input: {} });
  if (hostile.threw) v.push("AC-006-3: hostile input must not escape");
  return v;
}

const sub = (s: string, from: string, to: string) => {
  if (!s.includes(from)) throw new Error("mutation anchor missing: " + from);
  return s.replace(from, to);
};
const MUTANTS: Array<[string, (s: string) => string, RegExp]> = [
  ["catch rethrows: exception escapes", (s) => sub(s, "  } catch {\n    if (g &&", "  } catch (e) {\n    throw e;\n    if (g &&"), /ordinary command|fail closed|hostile/],
  ["git push no longer fails closed", (s) => sub(s, "if (g && typeof command === \"string\" && !safeDisabled(g) && safeGitPush(g, command)) {", "if (false) {"), /git push must fail closed/],
  ["every internal error blocks", (s) => sub(s, "typeof command === \"string\" && !safeDisabled(g) && safeGitPush(g, command)) {", "true) {"), /ordinary command/],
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
