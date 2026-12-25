// DO NOT EDIT - generated from packages/agent-core/src/lifecycle-hooks/index.ts by scripts/generate-bead-hooks-lib.js
"use strict";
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
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.revokeKeyedTrust = exports.recordKeyedTrust = exports.listKeyedTrust = exports.isKeyedTrusted = exports.commandTrustKey = exports.COMMAND_KEY_MARKER = void 0;
__exportStar(require("./types"), exports);
__exportStar(require("./config"), exports);
__exportStar(require("./payload"), exports);
__exportStar(require("./prompt-runner"), exports);
__exportStar(require("./run-tracker"), exports);
__exportStar(require("./shell-runner"), exports);
__exportStar(require("./dispatch"), exports);
__exportStar(require("./trust-store"), exports);
__exportStar(require("./capabilities"), exports);
var trust_store_io_1 = require("./trust-store-io");
Object.defineProperty(exports, "COMMAND_KEY_MARKER", { enumerable: true, get: function () { return trust_store_io_1.COMMAND_KEY_MARKER; } });
Object.defineProperty(exports, "commandTrustKey", { enumerable: true, get: function () { return trust_store_io_1.commandTrustKey; } });
Object.defineProperty(exports, "isKeyedTrusted", { enumerable: true, get: function () { return trust_store_io_1.isKeyedTrusted; } });
Object.defineProperty(exports, "listKeyedTrust", { enumerable: true, get: function () { return trust_store_io_1.listKeyedTrust; } });
Object.defineProperty(exports, "recordKeyedTrust", { enumerable: true, get: function () { return trust_store_io_1.recordKeyedTrust; } });
Object.defineProperty(exports, "revokeKeyedTrust", { enumerable: true, get: function () { return trust_store_io_1.revokeKeyedTrust; } });
