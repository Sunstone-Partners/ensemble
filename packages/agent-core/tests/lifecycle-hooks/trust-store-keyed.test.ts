/**
 * Tests for the keyed trust store API (TRD-024-TEST, REQ-008, AC-008-4).
 * Real temporary directories; the store is always at an explicit path.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  commandTrustKey,
  isKeyedTrusted,
  listKeyedTrust,
  recordKeyedTrust,
  revokeKeyedTrust,
} from "../../src/lifecycle-hooks/trust-store-io";
import { isTrusted, recordTrust } from "../../src/lifecycle-hooks/trust-store";

const created: string[] = [];
afterEach(() => {
  for (const dir of created.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(label: string): string {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), `keyed-trust-${label}-`)),
  );
  created.push(dir);
  return dir;
}

describe("keyed trust records", () => {
  it("records, checks, lists and revokes (AC-008-4)", () => {
    const project = tempDir("project");
    const storePath = path.join(
      tempDir("home"),
      ".ensemble",
      "trusted-hooks.json",
    );
    const dod = commandTrustKey(project, "dod");
    const check = commandTrustKey(project, "check:lint");

    recordKeyedTrust(dod, "sha256:a", { storePath });
    recordKeyedTrust(check, "sha256:b", { storePath });
    expect(isKeyedTrusted(dod, "sha256:a", { storePath })).toBe(true);
    expect(isKeyedTrusted(dod, "sha256:other", { storePath })).toBe(false);
    expect(listKeyedTrust({ storePath }).map((r) => r.id)).toEqual([
      "check:lint",
      "dod",
    ]);

    expect(revokeKeyedTrust(dod, { storePath })).toBe(true);
    expect(isKeyedTrusted(dod, "sha256:a", { storePath })).toBe(false);
    expect(isKeyedTrusted(check, "sha256:b", { storePath })).toBe(true);
    expect(revokeKeyedTrust(dod, { storePath })).toBe(false);
    expect(listKeyedTrust({ storePath }).map((r) => r.key)).toEqual([check]);
  });

  it("applies the containment check to the real project path, not the key", () => {
    const project = tempDir("project");
    const insideStore = path.join(project, "store.json");
    const key = commandTrustKey(project, "dod");
    expect(() =>
      recordKeyedTrust(key, "sha256:a", { storePath: insideStore }),
    ).toThrow(/outside the repository/);
    expect(isKeyedTrusted(key, "sha256:a", { storePath: insideStore })).toBe(
      false,
    );

    // A store that merely shares the key's text prefix is not inside the project.
    const home = tempDir("home");
    const storePath = path.join(home, "s.json");
    recordKeyedTrust(key, "sha256:a", { storePath });
    expect(isKeyedTrusted(key, "sha256:a", { storePath })).toBe(true);

    // A symlinked project path resolves to the same real path for the containment check.
    const link = path.join(home, "link");
    fs.symlinkSync(project, link);
    expect(() =>
      recordKeyedTrust(commandTrustKey(link, "dod"), "sha256:a", {
        storePath: insideStore,
      }),
    ).toThrow(/outside the repository/);
  });

  it("splits a key at its first marker, so an id may contain the marker", () => {
    const project = tempDir("project");
    const storePath = path.join(tempDir("home"), "s.json");
    const key = commandTrustKey(project, "check:a::ensemble-command::b");
    recordKeyedTrust(key, "sha256:a", { storePath });
    expect(listKeyedTrust({ storePath })[0]).toMatchObject({
      project,
      id: "check:a::ensemble-command::b",
    });
  });

  it("refuses to revoke through a store inside the project", () => {
    const project = tempDir("project");
    const storePath = path.join(project, "s.json");
    const key = commandTrustKey(project, "dod");
    fs.writeFileSync(
      storePath,
      JSON.stringify({
        version: 1,
        projects: { [key]: { digest: "d", trusted_at: "t" } },
      }),
    );
    expect(() => revokeKeyedTrust(key, { storePath })).toThrow(
      /outside the repository/,
    );
  });

  it("rejects malformed keys", () => {
    const storePath = path.join(tempDir("home"), "s.json");
    expect(() =>
      recordKeyedTrust("not-a-key", "sha256:a", { storePath }),
    ).toThrow();
    expect(isKeyedTrusted("not-a-key", "sha256:a", { storePath })).toBe(false);
    expect(revokeKeyedTrust("not-a-key", { storePath })).toBe(false);
  });

  it("leaves lifecycle-hook records unchanged when keyed records are written and revoked", () => {
    const project = tempDir("project");
    const storePath = path.join(tempDir("home"), "s.json");
    recordTrust(project, "sha256:hooks", {
      storePath,
      now: () => new Date("2026-01-01T00:00:00Z"),
    });
    const before = JSON.parse(fs.readFileSync(storePath, "utf8")).projects[
      project
    ];

    const key = commandTrustKey(project, "dod");
    recordKeyedTrust(key, "sha256:cmd", { storePath });
    expect(
      JSON.parse(fs.readFileSync(storePath, "utf8")).projects[project],
    ).toEqual(before);
    expect(isTrusted(project, "sha256:hooks", { storePath })).toBe(true);
    expect(listKeyedTrust({ storePath })).toHaveLength(1);

    revokeKeyedTrust(key, { storePath });
    expect(
      JSON.parse(fs.readFileSync(storePath, "utf8")).projects[project],
    ).toEqual(before);

    // And the old code writing a hook record keeps the keyed one.
    recordKeyedTrust(key, "sha256:cmd", { storePath });
    recordTrust(project, "sha256:hooks2", { storePath });
    expect(isKeyedTrusted(key, "sha256:cmd", { storePath })).toBe(true);
  });

  it("lists nothing for a missing or corrupted store", () => {
    const dir = tempDir("home");
    expect(listKeyedTrust({ storePath: path.join(dir, "none.json") })).toEqual(
      [],
    );
    fs.writeFileSync(path.join(dir, "bad.json"), "{nope");
    expect(listKeyedTrust({ storePath: path.join(dir, "bad.json") })).toEqual(
      [],
    );
  });

  it("records how an acceptance was granted, and survives a re-read", () => {
    const project = tempDir("project");
    const storePath = path.join(tempDir("home"), "s.json");
    const key = commandTrustKey(project, "dod");

    recordKeyedTrust(key, "sha256:a", { storePath, via: "terminal" });
    recordKeyedTrust(key, "sha256:b", { storePath, via: "digest" });
    const raw = JSON.parse(fs.readFileSync(storePath, "utf8")).projects[key];
    expect(raw.via).toBe("digest");
    expect(listKeyedTrust({ storePath })[0].via).toBe("digest");
    // The digest check is unaffected by the audit field.
    expect(isKeyedTrusted(key, "sha256:b", { storePath })).toBe(true);
    expect(isKeyedTrusted(key, "sha256:a", { storePath })).toBe(false);
  });

  it("leaves via absent when not given, and reads older records without it", () => {
    const project = tempDir("project");
    const storePath = path.join(tempDir("home"), "s.json");
    const key = commandTrustKey(project, "dod");

    recordKeyedTrust(key, "sha256:a", { storePath });
    const raw = JSON.parse(fs.readFileSync(storePath, "utf8")).projects[key];
    expect("via" in raw).toBe(false);
    expect(listKeyedTrust({ storePath })[0].via).toBeUndefined();
  });

  it("keeps a record it does not recognise via for, and still trusts it", () => {
    const project = tempDir("project");
    const storePath = path.join(tempDir("home"), "s.json");
    const key = commandTrustKey(project, "dod");
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(
      storePath,
      JSON.stringify({
        version: 1,
        projects: { [key]: { digest: "sha256:a", trusted_at: "t", via: "agent" } },
      }),
    );
    expect(isKeyedTrusted(key, "sha256:a", { storePath })).toBe(true);
    // A rewrite drops the unrecognised value rather than carrying it forward.
    recordKeyedTrust(key, "sha256:a", { storePath, via: "terminal" });
    expect(listKeyedTrust({ storePath })[0].via).toBe("terminal");
  });
});
