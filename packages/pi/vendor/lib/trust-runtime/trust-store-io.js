// DO NOT EDIT - generated from packages/agent-core/src/lifecycle-hooks/trust-store-io.ts by scripts/generate-trust-runtime.js (npm run generate)
"use strict";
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
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.COMMAND_KEY_MARKER = void 0;
exports.defaultTrustStorePath = defaultTrustStorePath;
exports.relativeWithin = relativeWithin;
exports.locateStore = locateStore;
exports.readTrustRecords = readTrustRecords;
exports.writeTrustRecords = writeTrustRecords;
exports.commandTrustKey = commandTrustKey;
exports.recordKeyedTrust = recordKeyedTrust;
exports.isKeyedTrusted = isKeyedTrusted;
exports.listKeyedTrust = listKeyedTrust;
exports.revokeKeyedTrust = revokeKeyedTrust;
const node_crypto_1 = require("node:crypto");
const fs = __importStar(require("node:fs"));
const os = __importStar(require("node:os"));
const path = __importStar(require("node:path"));
/** Format of the store file. A store of any other version is unusable. */
const STORE_VERSION = 1;
/** Separates the project's real path from the id in a keyed record. */
exports.COMMAND_KEY_MARKER = "::ensemble-command::";
function isRecordObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** `<home>/.ensemble/trusted-hooks.json`; `homeDir` defaults to the current user's home directory. */
function defaultTrustStorePath(homeDir = os.homedir()) {
    return path.join(homeDir, ".ensemble", "trusted-hooks.json");
}
/** `target` relative to `base` with `/` separators, or undefined when `target` lies outside `base`. */
function relativeWithin(base, target) {
    const relative = path.relative(base, target);
    if (relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative))
        return undefined;
    return relative.split(path.sep).join("/");
}
/**
 * Real path of `target`: symlinks are resolved in the part that exists, and
 * the part that does not exist yet is kept as written. `target` must be absolute.
 */
function realPathAllowingMissing(target) {
    const missing = [];
    let current = target;
    for (;;) {
        try {
            return path.join(fs.realpathSync(current), ...missing);
        }
        catch (error) {
            const code = error.code;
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
function locateStore(projectRoot, options) {
    const storePath = path.resolve(options.storePath ?? defaultTrustStorePath());
    const project = fs.realpathSync(projectRoot);
    if (relativeWithin(project, realPathAllowingMissing(storePath)) !== undefined) {
        throw new Error(`The trust store must be outside the repository: ${storePath} lies inside ${project}, ` +
            "and a repository could ship a file at that path to grant itself trust.");
    }
    return { project, storePath };
}
/**
 * Read the store's records. Returns undefined when the store is missing,
 * unreadable, not JSON or not a version-1 store; entries of the wrong shape
 * are left out.
 */
function readTrustRecords(storePath) {
    let parsed;
    try {
        parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
    }
    catch {
        return undefined;
    }
    if (!isRecordObject(parsed) ||
        parsed.version !== STORE_VERSION ||
        !isRecordObject(parsed.projects))
        return undefined;
    const records = new Map();
    for (const [key, entry] of Object.entries(parsed.projects)) {
        if (isRecordObject(entry) &&
            typeof entry.digest === "string" &&
            typeof entry.trusted_at === "string") {
            const via = entry.via === "terminal" || entry.via === "digest" ? entry.via : undefined;
            records.set(key, via === undefined
                ? { digest: entry.digest, trusted_at: entry.trusted_at }
                : { digest: entry.digest, trusted_at: entry.trusted_at, via });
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
function writeTrustRecords(storePath, records) {
    const dir = path.dirname(storePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = path.join(dir, `.${path.basename(storePath)}.${process.pid}.${(0, node_crypto_1.randomBytes)(6).toString("hex")}.tmp`);
    const body = `${JSON.stringify({ version: STORE_VERSION, projects: Object.fromEntries(records) }, null, 2)}\n`;
    // "wx" fails on any existing path, symlink included, so nothing is written through one.
    const fd = fs.openSync(temp, "wx", 0o600);
    try {
        try {
            fs.writeFileSync(fd, body);
            fs.fsyncSync(fd);
        }
        finally {
            fs.closeSync(fd);
        }
        fs.renameSync(temp, storePath);
    }
    catch (error) {
        fs.rmSync(temp, { force: true });
        throw error;
    }
}
/** The key of an accepted command: `<project real path>::ensemble-command::<id>`. `projectRealPath` must already be a real path (the caller resolves it); the id may contain any text, since the key splits at its first marker. */
function commandTrustKey(projectRealPath, id) {
    return `${projectRealPath}${exports.COMMAND_KEY_MARKER}${id}`;
}
/** Split a keyed record's key into project and id, or undefined when it is not one. */
function splitCommandKey(key) {
    const at = key.indexOf(exports.COMMAND_KEY_MARKER);
    if (at <= 0)
        return undefined;
    const id = key.slice(at + exports.COMMAND_KEY_MARKER.length);
    return id === "" ? undefined : { project: key.slice(0, at), id };
}
/**
 * Locate the store for a keyed record. The containment check uses the real
 * path of the key's project part, not the key. Throws for a key that is not a
 * command key, a project that does not exist, and a store inside the project.
 */
function locateKeyed(key, options) {
    const parts = splitCommandKey(key);
    if (parts === undefined)
        throw new Error(`Not a command trust key: ${key}`);
    return { storePath: locateStore(parts.project, options).storePath };
}
/**
 * Record `digest` under `key`, replacing that key's earlier record and keeping
 * every other record, lifecycle-hook records included. Call it only after the
 * user has confirmed. A corrupted store is treated as empty and rewritten.
 * Throws when the key is malformed, the project does not exist, the store lies
 * inside the project, or the store cannot be written.
 */
function recordKeyedTrust(key, digest, options = {}) {
    const { storePath } = locateKeyed(key, options);
    const records = readTrustRecords(storePath) ?? new Map();
    records.set(key, options.via === undefined
        ? { digest, trusted_at: (options.now?.() ?? new Date()).toISOString() }
        : {
            digest,
            trusted_at: (options.now?.() ?? new Date()).toISOString(),
            via: options.via,
        });
    writeTrustRecords(storePath, records);
}
/** True only when the store holds a record for `key` with exactly `digest`. Never throws. */
function isKeyedTrusted(key, digest, options = {}) {
    try {
        const { storePath } = locateKeyed(key, options);
        const record = readTrustRecords(storePath)?.get(key);
        return record !== undefined && record.digest === digest;
    }
    catch {
        return false;
    }
}
/**
 * Every accepted command in the store, sorted by key. Lifecycle-hook records
 * are not included. Returns an empty list when the store cannot be read.
 */
function listKeyedTrust(options = {}) {
    const storePath = path.resolve(options.storePath ?? defaultTrustStorePath());
    const records = readTrustRecords(storePath);
    if (records === undefined)
        return [];
    const listed = [];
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
function revokeKeyedTrust(key, options = {}) {
    const parts = splitCommandKey(key);
    if (parts === undefined)
        return false;
    const storePath = path.resolve(options.storePath ?? defaultTrustStorePath());
    const records = readTrustRecords(storePath);
    if (records === undefined || !records.has(key))
        return false;
    // The project may be gone, so its real path is resolved as far as it exists.
    if (relativeWithin(realPathAllowingMissing(path.resolve(parts.project)), realPathAllowingMissing(storePath)) !== undefined) {
        throw new Error(`The trust store must be outside the repository: ${storePath} lies inside ${parts.project}.`);
    }
    records.delete(key);
    writeTrustRecords(storePath, records);
    return true;
}
