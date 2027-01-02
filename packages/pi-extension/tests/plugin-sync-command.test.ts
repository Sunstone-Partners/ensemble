import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PLUGIN_SYNC_COMMAND, PLUGIN_SYNC_SOURCE, describeSyncResult, registerPluginSyncCommand, type RunEnsemble } from "../src/plugin-sync-command";

/**
 * `/ensemble-plugin-sync` on Pi: registered only where the checkout has the verb, runs
 * `ensemble plugin sync --json` (with `--check` on request) and relays the answer. The sync logic
 * itself is proved in packages/development/tests/plugin-sync.test.js.
 */

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function repo(withVerb: boolean): string {
  const root = mkdtempSync(join(tmpdir(), "plugin-sync-cmd-"));
  dirs.push(root);
  if (withVerb) {
    mkdirSync(join(root, "packages/development/lib"), { recursive: true });
    writeFileSync(join(root, PLUGIN_SYNC_SOURCE), "");
  }
  return root;
}

function fakePi() {
  const commands = new Map<string, any>();
  const pi = { registerCommand: (name: string, def: unknown) => commands.set(name, def) } as unknown as ExtensionAPI;
  return { pi, commands };
}

const envelope = (data: object, extra: object = {}) => JSON.stringify({ ok: true, status: "OK", verb: "plugin sync", data, ...extra });

describe("registerPluginSyncCommand", () => {
  it("registers nothing in a repository that lacks the verb", () => {
    const { pi, commands } = fakePi();
    registerPluginSyncCommand(pi, repo(false));
    expect(commands.size).toBe(0);
  });

  it("registers the command, completes 'check', and runs the CLI in the repository", async () => {
    const root = repo(true);
    const { pi, commands } = fakePi();
    const calls: Array<{ args: string[]; cwd: string }> = [];
    const run: RunEnsemble = async (args, cwd) => {
      calls.push({ args, cwd });
      return { code: 0, stdout: envelope({ status: "UNCHANGED", note: "Nothing changed since the last sync.", actions: [] }), stderr: "" };
    };
    registerPluginSyncCommand(pi, root, run);
    const cmd = commands.get(PLUGIN_SYNC_COMMAND);
    expect(cmd.getArgumentCompletions("ch").map((c: any) => c.value)).toEqual(["check"]);
    expect(cmd.getArgumentCompletions("zz")).toEqual([]);

    const notes: string[] = [];
    const ctx = { hasUI: true, ui: { notify: (m: string) => notes.push(m) } };
    await cmd.handler("", ctx);
    await cmd.handler("check", ctx);
    expect(calls).toEqual([
      { args: ["plugin", "sync", "--json", "--hold"], cwd: root },
      { args: ["plugin", "sync", "--json", "--ack"], cwd: root },
      { args: ["plugin", "sync", "--json", "--check"], cwd: root },
    ]);
    expect(notes[0]).toMatch(/UNCHANGED/);
  });

  it("passes nothing but 'check' through to the CLI", async () => {
    const { pi, commands } = fakePi();
    const calls: string[][] = [];
    registerPluginSyncCommand(pi, repo(true), async (args) => {
      calls.push(args);
      return { code: 0, stdout: envelope({ status: "UNCHANGED", note: "" }), stderr: "" };
    });
    await commands.get(PLUGIN_SYNC_COMMAND).handler("--remote=--upload-pack=x --branch evil", { hasUI: true, ui: { notify: () => undefined } });
    expect(calls).toEqual([["plugin", "sync", "--json", "--hold"], ["plugin", "sync", "--json", "--ack"]]);
  });

  it("falls back to stderr when there is no UI", async () => {
    const { pi, commands } = fakePi();
    registerPluginSyncCommand(pi, repo(true), async () => ({ code: 0, stdout: envelope({ status: "UNCHANGED", note: "none" }), stderr: "" }));
    const spy = jest.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await commands.get(PLUGIN_SYNC_COMMAND).handler("", { hasUI: false, ui: { notify: () => undefined } });
      expect(spy).toHaveBeenCalledWith(expect.stringMatching(/UNCHANGED/));
    } finally {
      spy.mockRestore();
    }
  });
});

describe("recording the sync only after the result was shown", () => {
  const ok = { code: 0, stdout: envelope({ status: "SYNCED", note: "moved", actions: ["/reload-plugins"] }), stderr: "" };

  it("acks after the notice is delivered, and never acks a check", async () => {
    const { pi, commands } = fakePi();
    const order: string[] = [];
    registerPluginSyncCommand(pi, repo(true), async (args) => (order.push(args.at(-1)!), ok));
    await commands.get(PLUGIN_SYNC_COMMAND).handler("", { hasUI: true, ui: { notify: () => order.push("notify") } });
    expect(order).toEqual(["--hold", "notify", "--ack"]);
    order.length = 0;
    await commands.get(PLUGIN_SYNC_COMMAND).handler("check", { hasUI: true, ui: { notify: () => order.push("notify") } });
    expect(order).toEqual(["--check", "notify"]);
  });

  it("does not ack a run that failed", async () => {
    const { pi, commands } = fakePi();
    const calls: string[] = [];
    registerPluginSyncCommand(pi, repo(true), async (args) => (calls.push(args.at(-1)!), { code: 1, stdout: "", stderr: "boom" }));
    await commands.get(PLUGIN_SYNC_COMMAND).handler("", { hasUI: true, ui: { notify: () => undefined } });
    expect(calls).toEqual(["--hold"]);
  });

  it("says so on stderr when recording the sync fails", async () => {
    const { pi, commands } = fakePi();
    registerPluginSyncCommand(pi, repo(true), async (args) => (args.at(-1) === "--ack" ? { code: 1, stdout: "", stderr: "ack boom" } : ok));
    const spy = jest.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await commands.get(PLUGIN_SYNC_COMMAND).handler("", { hasUI: true, ui: { notify: () => undefined } });
      expect(spy.mock.calls.map((c) => String(c[0])).join("")).toMatch(/could not record.*ack boom/s);
    } finally {
      spy.mockRestore();
    }
  });

  it("falls back to stderr when the UI call throws, and still acks after that delivery", async () => {
    const { pi, commands } = fakePi();
    const calls: string[] = [];
    registerPluginSyncCommand(pi, repo(true), async (args) => (calls.push(args.at(-1)!), ok));
    const spy = jest.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await commands.get(PLUGIN_SYNC_COMMAND).handler("", { hasUI: true, ui: { notify: () => { throw new Error("ui down"); } } });
      expect(spy).toHaveBeenCalled();
      expect(calls).toEqual(["--hold", "--ack"]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("describeSyncResult", () => {
  it("lists the reloads and restarts a sync asks for", () => {
    const out = describeSyncResult({
      code: 0,
      stderr: "",
      stdout: envelope({
        status: "SYNCED",
        note: "Moved a to b; 3 file(s) changed.",
        actions: ["/reload-plugins", "/reload-skills"],
        restartClaude: true,
        reasons: ["skill x was renamed"],
        restartCodex: true,
        installDependencies: true,
      }),
    });
    expect(out.level).toBe("info");
    expect(out.message).toMatch(/\/reload-plugins then \/reload-skills/);
    expect(out.message).toMatch(/Restart Claude Code sessions: skill x was renamed/);
    expect(out.message).toMatch(/Restart Codex/);
    expect(out.message).toMatch(/npm ci/);
  });

  it("reports a refusal as a warning with the report's own status and note", () => {
    const out = describeSyncResult({
      code: 1,
      stderr: "",
      stdout: JSON.stringify({ ok: false, status: "REFUSED", error: { code: "DIRTY", message: "m", details: { status: "DIRTY", note: "uncommitted tracked changes" } } }),
    });
    expect(out.level).toBe("warning");
    expect(out.message).toMatch(/DIRTY.*uncommitted tracked changes/);
  });

  it("reports output that is not JSON (for example no ensemble on PATH) as an error", () => {
    const out = describeSyncResult({ code: 1, stdout: "", stderr: "spawn ensemble ENOENT" });
    expect(out.level).toBe("error");
    expect(out.message).toMatch(/ENOENT/);
  });
});
