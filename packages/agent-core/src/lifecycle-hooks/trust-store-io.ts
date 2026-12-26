/**
 * Trust-store file I/O (TRD-024, REQ-008).
 *
 * This module imports only Node builtins, so it can be copied as generated
 * CommonJS into packages that cannot depend on `agent-core`. It holds what the
 * lifecycle-hook trust store (`trust-store.ts`) needs to read and write
 * `~/.ensemble/trusted-hooks.json`, and the keyed functions used for other
 * kinds of record, such as an accepted repository command.
 *
 * The store is a JSON file:
 *
 *   { "version": 1, "projects": { "<key>": { "digest": "sha256:...", "trusted_at": "<ISO 8601>", "via": "terminal" | "digest" } } }
 *
 * A lifecycle-hook record is keyed by the project's real path. A keyed record
 * is keyed `<real path>::ensemble-command::<id>`. Both live in `projects`, and
 * every write keeps the records it does not touch, so neither kind disturbs the
 * other. The repository-containment check (a store inside the project is
 * refused) always uses the real path of the project, never the whole key.
 */

import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** Format of the store file. A store of any other version is unusable. */
const STORE_VERSION = 1;

/** Separates the project's real path from the id in a keyed record. */
export const COMMAND_KEY_MARKER = "::ensemble-command::";

export interface TrustEntry {
  digest: string;
  trusted_at: string;
  /**
   * How the acceptance was granted, recorded for audit: `"terminal"` when a
   * human confirmed it at a TTY, `"digest"` when granted non-interactively with
   * an explicit digest. Absent on records written before this field existed.
   */
  via?: "terminal" | "digest";
}

/** The store's records, by key. */
export type TrustRecords = Map<string, TrustEntry>;

export interface TrustCheckOptions {
  /** The trust store file. Defaults to `defaultTrustStorePath()`. Never taken from the project; a path inside the project is refused. */
  storePath?: string;
}

export interface RecordTrustOptions extends TrustCheckOptions {
  /** Clock for `trusted_at`; injected so tests are deterministic. */
  now?: () => Date;
  /** How the acceptance was granted, recorded in the store for audit. */
  via?: "terminal" | "digest";
}

/** One accepted command, as listed. */
export interface KeyedTrustRecord {
  key: string;
  /** The project's real path, as written in the key. */
  project: string;
  id: string;
  digest: string;
  trusted_at: string;
  /** How the acceptance was granted; absent on older records. */
  via?: "terminal" | "digest";
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `<home>/.ensemble/trusted-hooks.json`; `homeDir` defaults to the current user's home directory. */
export function defaultTrustStorePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".ensemble", "trusted-hooks.json");
}

/** `target` relative to `base` with `/` separators, or undefined when `target` lies outside `base`. */
export function relativeWithin(
  base: string,
  target: string,
): string | undefined {
  const relative = path.relative(base, target);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    return undefined;
  return relative.split(path.sep).join("/");
}

/**
 * Real path of `target`: symlinks are resolved in the part that exists, and
 * the part that does not exist yet is kept as written. `target` must be absolute.
 */
function realPathAllowingMissing(target: string): string {
  const missing: string[] = [];
  let current = target;
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...missing);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const parent = path.dirname(current);
      if ((code !== "ENOENT" && code !== "ENOTDIR") || parent === current)
        throw error;
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Where a project's record lives: the project's real path, which keys the
 * record, and the store file's absolute path. Throws when the store lies
 * inside the project, where the repository could have written it (AC-022-7),
 * and when the project does not exist.
 */
export function locateStore(
  projectRoot: string,
  options: TrustCheckOptions,
): { project: string; storePath: string } {
  const storePath = path.resolve(options.storePath ?? defaultTrustStorePath());
  const project = fs.realpathSync(projectRoot);
  if (
    relativeWithin(project, realPathAllowingMissing(storePath)) !== undefined
  ) {
    throw new Error(
      `The trust store must be outside the repository: ${storePath} lies inside ${project}, ` +
        "and a repository could ship a file at that path to grant itself trust.",
    );
  }
  return { project, storePath };
}

/**
 * Read the store's records. Returns undefined when the store is missing,
 * unreadable, not JSON or not a version-1 store; entries of the wrong shape
 * are left out.
 */
export function readTrustRecords(storePath: string): TrustRecords | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
  } catch {
    return undefined;
  }
  if (
    !isRecordObject(parsed) ||
    parsed.version !== STORE_VERSION ||
    !isRecordObject(parsed.projects)
  )
    return undefined;

  const records: TrustRecords = new Map();
  for (const [key, entry] of Object.entries(parsed.projects)) {
    if (
      isRecordObject(entry) &&
      typeof entry.digest === "string" &&
      typeof entry.trusted_at === "string"
    ) {
      const via =
        entry.via === "terminal" || entry.via === "digest" ? entry.via : undefined;
      records.set(
        key,
        via === undefined
          ? { digest: entry.digest, trusted_at: entry.trusted_at }
          : { digest: entry.digest, trusted_at: entry.trusted_at, via },
      );
    }
  }
  return records;
}

/**
 * Write the store atomically: a temporary file in the same directory, flushed,
 * then renamed over the store. The directory is created owner-only when it
 * does not exist and the file is owner-only. A failed write removes its
 * temporary file and leaves the previous store as it was.
 */
export function writeTrustRecords(
  storePath: string,
  records: TrustRecords,
): void {
  const dir = path.dirname(storePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(
    dir,
    `.${path.basename(storePath)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  const body = `${JSON.stringify({ version: STORE_VERSION, projects: Object.fromEntries(records) }, null, 2)}\n`;

  // "wx" fails on any existing path, symlink included, so nothing is written through one.
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, body);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, storePath);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

/** The key of an accepted command: `<project real path>::ensemble-command::<id>`. `projectRealPath` must already be a real path (the caller resolves it); the id may contain any text, since the key splits at its first marker. */
export function commandTrustKey(projectRealPath: string, id: string): string {
  return `${projectRealPath}${COMMAND_KEY_MARKER}${id}`;
}

/** Split a keyed record's key into project and id, or undefined when it is not one. */
function splitCommandKey(
  key: string,
): { project: string; id: string } | undefined {
  const at = key.indexOf(COMMAND_KEY_MARKER);
  if (at <= 0) return undefined;
  const id = key.slice(at + COMMAND_KEY_MARKER.length);
  return id === "" ? undefined : { project: key.slice(0, at), id };
}

/**
 * Locate the store for a keyed record. The containment check uses the real
 * path of the key's project part, not the key. Throws for a key that is not a
 * command key, a project that does not exist, and a store inside the project.
 */
function locateKeyed(
  key: string,
  options: TrustCheckOptions,
): { storePath: string } {
  const parts = splitCommandKey(key);
  if (parts === undefined) throw new Error(`Not a command trust key: ${key}`);
  return { storePath: locateStore(parts.project, options).storePath };
}

/**
 * Record `digest` under `key`, replacing that key's earlier record and keeping
 * every other record, lifecycle-hook records included. Call it only after the
 * user has confirmed. A corrupted store is treated as empty and rewritten.
 * Throws when the key is malformed, the project does not exist, the store lies
 * inside the project, or the store cannot be written.
 */
export function recordKeyedTrust(
  key: string,
  digest: string,
  options: RecordTrustOptions = {},
): void {
  const { storePath } = locateKeyed(key, options);
  const records: TrustRecords = readTrustRecords(storePath) ?? new Map();
  records.set(
    key,
    options.via === undefined
      ? { digest, trusted_at: (options.now?.() ?? new Date()).toISOString() }
      : {
          digest,
          trusted_at: (options.now?.() ?? new Date()).toISOString(),
          via: options.via,
        },
  );
  writeTrustRecords(storePath, records);
}

/** True only when the store holds a record for `key` with exactly `digest`. Never throws. */
export function isKeyedTrusted(
  key: string,
  digest: string,
  options: TrustCheckOptions = {},
): boolean {
  try {
    const { storePath } = locateKeyed(key, options);
    const record = readTrustRecords(storePath)?.get(key);
    return record !== undefined && record.digest === digest;
  } catch {
    return false;
  }
}

/**
 * Every accepted command in the store, sorted by key. Lifecycle-hook records
 * are not included. Returns an empty list when the store cannot be read.
 */
export function listKeyedTrust(
  options: TrustCheckOptions = {},
): KeyedTrustRecord[] {
  const storePath = path.resolve(options.storePath ?? defaultTrustStorePath());
  const records = readTrustRecords(storePath);
  if (records === undefined) return [];
  const listed: KeyedTrustRecord[] = [];
  for (const [key, entry] of records) {
    const parts = splitCommandKey(key);
    if (parts !== undefined)
      listed.push({
        key,
        ...parts,
        digest: entry.digest,
        trusted_at: entry.trusted_at,
        ...(entry.via === undefined ? {} : { via: entry.via }),
      });
  }
  return listed.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
}

/**
 * Remove the record for `key`, leaving every other record as it was. Returns
 * true when a record was removed and false when there was none (the store is
 * then not written). Revoking needs no project on disk, so a record for a
 * deleted repository can still be revoked. Only command keys can be revoked
 * here: a lifecycle-hook record is never touched. Throws when the store lies
 * inside the project it names or cannot be written.
 */
export function revokeKeyedTrust(
  key: string,
  options: TrustCheckOptions = {},
): boolean {
  const parts = splitCommandKey(key);
  if (parts === undefined) return false;
  const storePath = path.resolve(options.storePath ?? defaultTrustStorePath());
  const records = readTrustRecords(storePath);
  if (records === undefined || !records.has(key)) return false;
  // The project may be gone, so its real path is resolved as far as it exists.
  if (
    relativeWithin(
      realPathAllowingMissing(path.resolve(parts.project)),
      realPathAllowingMissing(storePath),
    ) !== undefined
  ) {
    throw new Error(
      `The trust store must be outside the repository: ${storePath} lies inside ${parts.project}.`,
    );
  }
  records.delete(key);
  writeTrustRecords(storePath, records);
  return true;
}
