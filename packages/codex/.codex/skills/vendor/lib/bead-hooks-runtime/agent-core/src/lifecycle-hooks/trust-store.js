// DO NOT EDIT - generated from packages/agent-core/src/lifecycle-hooks/trust-store.ts by scripts/generate-bead-hooks-lib.js
"use strict";
/**
 * The user's trust in a project's lifecycle hooks (TRD-019, REQ-022,
 * AC-022-5 to AC-022-8).
 *
 * The host reports a project as trusted by default, so a cloned repository
 * could run its hooks at the first command unless the user has also trusted
 * the hooks explicitly. That decision is a record in a store under the user's
 * home directory, never inside the repository, holding a digest of everything
 * the hooks would run. A change to any of it makes the record stale, and a
 * stale record is no record.
 *
 * What the digest covers (AC-022-6):
 * - the hooks file, `.ensemble/hooks.yaml`, as raw bytes. It carries every
 *   handler's name, type, arguments, timeout and `on_error`, and each
 *   command's selection;
 * - every file the configuration names by path, resolved against the project
 *   root as the shell and prompt runners resolve them: a shell handler's
 *   `command` when it contains a slash (the shell runner's own rule for
 *   telling a file from a PATH lookup) and each prompt handler's `prompt`
 *   file. A named file outside the project counts too; the TRD asks only for
 *   files inside it;
 * - every entry of a shell handler's `args` that, resolved against the project
 *   root, is an existing regular file (symlinks followed). With
 *   `command: node` and `args: [./hooks/audit.js]` the script is the code that
 *   runs, so editing it voids trust. Any other entry (a flag, a plain word, a
 *   directory, a device or pipe, a path that does not exist) adds nothing, and
 *   nothing inside a directory is looked at. Only a whole entry counts:
 *   `--config=./x.json` is a flag, not a path. A file that appears later at a
 *   path an entry already names changes the digest, and so does a file a
 *   handler rewrites itself, so a handler cannot stay trusted while it writes
 *   a file named in its own `args`.
 *
 * Each file is identified by its path relative to the project root, or its
 * absolute path when it lies outside, and a SHA-256 of its bytes. A command or
 * prompt file that cannot be read as a regular file (missing, a directory, a
 * pipe, no permission), and an argument file that is regular but cannot be
 * read, contribute the marker `unreadable` instead, so computing a digest
 * never throws and never waits on a pipe. The entries are sorted by identity
 * and hashed as one JSON document, so no file name can pass as the boundary
 * between two entries.
 *
 * What the digest does not cover, and so what a confirmation cannot vouch for:
 * - a bare command name such as `node`: it is a PATH lookup and cannot be
 *   hashed (the name itself is covered, as text in the hooks file);
 * - a file that only a covered file calls or reads, and a path inside an
 *   argument that is not the whole argument (`--config=./x.json`);
 * - the files as they are when the handler runs: they can change between the
 *   check and the run.
 *
 * The store is a JSON file, `~/.ensemble/trusted-hooks.json` by default:
 *
 *   { "version": 1, "projects": { "<real path>": { "digest": "sha256:...", "trusted_at": "<ISO 8601>" } } }
 *
 * Records are keyed by the project's real path, so a symlink to a project
 * finds the project's record. The store is written atomically and owner-only.
 * Its path comes only from the caller or the home directory, never from the
 * project, and a store path inside the project is refused: `isTrusted` says no
 * without reading it and `recordTrust` throws (AC-022-7). So a project that
 * contains the store, such as one rooted at the home directory itself, can
 * never be trusted.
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
exports.defaultTrustStorePath = void 0;
exports.computeHooksDigest = computeHooksDigest;
exports.recordTrust = recordTrust;
exports.isTrusted = isTrusted;
exports.describeHooksForTrust = describeHooksForTrust;
const node_crypto_1 = require("node:crypto");
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const config_1 = require("./config");
const trust_store_io_1 = require("./trust-store-io");
Object.defineProperty(exports, "defaultTrustStorePath", { enumerable: true, get: function () { return trust_store_io_1.defaultTrustStorePath; } });
/** Names the digest format, so a later change to it cannot produce a digest of this one. */
const DIGEST_DOMAIN = "ensemble-lifecycle-hooks-trust/v1";
/** Stands in for the content hash of a file that cannot be read as a regular file. */
const UNREADABLE = "unreadable";
/** Bytes read per step when hashing, so a file is never held in memory whole. */
const READ_CHUNK_BYTES = 64 * 1024;
/**
 * A token shown as written: it has no whitespace, quote, backslash, list
 * delimiter or control or format character that could blur where it ends.
 */
const PLAIN_TOKEN = /^[^\s"\\,[\]\p{C}]+$/u;
/** What a quoted token escapes: every invisible or line-breaking character except the plain space. */
const INVISIBLE = /[\p{C}\p{Z}]/gu;
/** SHA-256 of a regular file's bytes, as hex; `UNREADABLE` for anything else and for any read error. */
function hashFile(file) {
    let fd;
    try {
        // O_NONBLOCK keeps open() from waiting for a writer when the path is a pipe.
        fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
        if (!fs.fstatSync(fd).isFile())
            return UNREADABLE;
        const hash = (0, node_crypto_1.createHash)("sha256");
        const chunk = Buffer.alloc(READ_CHUNK_BYTES);
        for (;;) {
            const read = fs.readSync(fd, chunk, 0, chunk.length, null);
            if (read === 0)
                break;
            hash.update(chunk.subarray(0, read));
        }
        return hash.digest("hex");
    }
    catch {
        return UNREADABLE;
    }
    finally {
        if (fd !== undefined)
            fs.closeSync(fd);
    }
}
/** True when `file` exists and is a regular file once symlinks are followed. */
function isRegularFile(file) {
    try {
        return fs.statSync(file).isFile();
    }
    catch {
        return false;
    }
}
/**
 * The digest of a project's hooks: the hooks file, every file the
 * configuration names by path and every shell argument that is an existing
 * regular file, as described at the top of this module.
 * Returns `sha256:<hex>`. Never throws for a file it cannot read.
 */
function computeHooksDigest(projectRoot, config) {
    const root = path.resolve(projectRoot);
    const named = [path.resolve(root, config_1.HOOKS_FILE_RELATIVE)];
    for (const handler of Object.values(config.hooks)) {
        if (handler.type === "prompt") {
            named.push(path.resolve(root, handler.prompt));
        }
        else {
            if (handler.command.includes("/"))
                named.push(path.resolve(root, handler.command));
            for (const arg of handler.args) {
                const file = path.resolve(root, arg);
                if (isRegularFile(file))
                    named.push(file);
            }
        }
    }
    const hashes = new Map();
    for (const file of named) {
        const identity = (0, trust_store_io_1.relativeWithin)(root, file) ?? file;
        if (!hashes.has(identity))
            hashes.set(identity, hashFile(file));
    }
    const entries = [...hashes].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
    return `sha256:${(0, node_crypto_1.createHash)("sha256").update(JSON.stringify([DIGEST_DOMAIN, entries])).digest("hex")}`;
}
/**
 * Record that the user trusts `digest` for the project at `projectRoot`,
 * replacing the project's earlier record and keeping the others. Call it only
 * after the user has confirmed (AC-022-8). A store that is corrupted is
 * treated as empty and rewritten.
 *
 * Throws when the store lies inside the project (AC-022-7), when the project
 * does not exist, and when the store cannot be written.
 */
function recordTrust(projectRoot, digest, options = {}) {
    const { project, storePath } = (0, trust_store_io_1.locateStore)(projectRoot, options);
    const records = (0, trust_store_io_1.readTrustRecords)(storePath) ?? new Map();
    records.set(project, { digest, trusted_at: (options.now?.() ?? new Date()).toISOString() });
    (0, trust_store_io_1.writeTrustRecords)(storePath, records);
}
/**
 * True only when the store holds a record for the project's real path whose
 * digest equals `digest`. Everything else is false and nothing throws: no
 * store, an unreadable or corrupted one, a store of another version, an entry
 * of the wrong shape, an unknown project, a project that does not exist, and a
 * store that lies inside the project (which is then not read at all).
 */
function isTrusted(projectRoot, digest, options = {}) {
    try {
        const { project, storePath } = (0, trust_store_io_1.locateStore)(projectRoot, options);
        const record = (0, trust_store_io_1.readTrustRecords)(storePath)?.get(project);
        // Not `record?.digest === digest`: with no record and no digest that is `undefined === undefined`.
        return record !== undefined && record.digest === digest;
    }
    catch {
        return false;
    }
}
/**
 * `text` as one token of a confirmation line. A token that is plain is shown
 * as written. Any other (empty, or holding whitespace, a quote, a backslash,
 * a comma, a bracket or a control or format character) is shown in double
 * quotes with those characters escaped, so it stays one visible token and
 * cannot break the line, move the cursor or hide the text around it.
 */
function showToken(text) {
    if (PLAIN_TOKEN.test(text))
        return text;
    return JSON.stringify(text).replace(INVISIBLE, (ch) => ch === " " ? ch : `\\u{${ch.codePointAt(0)?.toString(16)}}`);
}
/**
 * The lines of the trust confirmation (AC-022-8): one per handler, in the
 * order configured, with its exact executable and arguments or its prompt
 * file, then one per command selection naming the handlers it runs at start
 * and at end. Whitespace-bearing and other unsafe tokens are quoted and
 * escaped (see `showToken`), so every handler is exactly one line.
 *
 *   shell audit: ./scripts/audit.sh arg1 "two words" (timeout 5000ms, on_error continue)
 *   prompt review: ./prompts/review.md (timeout 30000ms, on_error continue)
 *   command ensemble:create-prd: start [audit], end [review, audit]
 */
function describeHooksForTrust(config) {
    const lines = [];
    for (const [name, handler] of Object.entries(config.hooks)) {
        const what = handler.type === "shell" ? [handler.command, ...handler.args].map(showToken).join(" ") : showToken(handler.prompt);
        const limits = `timeout ${handler.timeout_ms}ms, on_error ${handler.on_error}`;
        lines.push(`${handler.type} ${showToken(name)}: ${what} (${limits})`);
    }
    for (const [command, selection] of Object.entries(config.commands)) {
        const start = selection.start.map(showToken).join(", ");
        const end = selection.end.map(showToken).join(", ");
        lines.push(`command ${showToken(command)}: start [${start}], end [${end}]`);
    }
    for (const [event, names] of Object.entries(config.events ?? {})) {
        lines.push(`event ${event}: [${names.map(showToken).join(", ")}]`);
    }
    return lines;
}
