#!/usr/bin/env node
// PreToolUse(Edit|Write|MultiEdit|NotebookEdit): never touch secrets or generated files.
import { readFileSync } from "node:fs";
import { relative, resolve, basename } from "node:path";

const deny = (reason) => {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  }));
  process.exit(0);
};
// Deny if the guard itself crashes, so a bug here never lets the call through
// (Claude Code before v2.1.295 ignores onFailure: "block" in settings.json).
process.on("uncaughtException", (e) => deny(`guard-files: internal error (${e?.message ?? e}); blocked to be safe`));
let input;
try { input = JSON.parse(readFileSync(0, "utf8")); } catch { deny("guard-files: could not parse hook input"); }
const raw = input?.tool_input?.file_path ?? input?.tool_input?.notebook_path;
if (!raw) process.exit(0);
// Project root: CLAUDE_PROJECT_DIR is the session's project root even after a `cd` into a
// subdirectory; the hook's `cwd` follows the shell and may be a subdirectory.
const root = process.env.CLAUDE_PROJECT_DIR || input?.cwd || process.cwd();
const abs = resolve(root, raw);
const rel = relative(root, abs).split("\\").join("/");
const name = basename(abs);

const SECRET = [
  /^\.env(\..+)?$/, /\.(pem|key|p12|pfx|keystore)$/i, /^id_(rsa|ed25519|ecdsa)/, /^\.npmrc$/, /^\.netrc$/,
  /^credentials?(\.json)?$/i, /secrets?\.(json|ya?ml|env)$/i,
];
if (name !== ".env.example" && SECRET.some((re) => re.test(name))) {
  deny(`Blocked: ${rel} looks like a secret or credential file. Ask the maintainer to change it.`);
}
if (rel === ".claude/settings.local.json") deny("Blocked: .claude/settings.local.json is the maintainer's local config.");

const GENERATED = [
  [/^(dist|coverage|out|\.test-out|node_modules|test-results|playwright-report|release)\//, "is build or test output; change the source and rebuild"],
  [/\.vsix$/, "is a packaged build; run the package script instead"],
  [/^package-lock\.json$/, "is generated; change dependencies with npm (npm install / npm version) instead"],
  [/^THIRD_PARTY_NOTICES\.md$/, "is generated; run `npm run notices`"],
  [/^\.git\//, "is git internals"],
];
for (const [re, why] of GENERATED) if (re.test(rel)) deny(`Blocked: ${rel} ${why}.`);
process.exit(0);
