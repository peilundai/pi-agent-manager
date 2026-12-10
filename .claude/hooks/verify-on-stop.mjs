#!/usr/bin/env node
// Stop: before Claude finishes, run the npm scripts named in argv (default when none: check test) when code changed
// since the merge-base with origin/main and the result isn't already known.
// Blocks the stop with the failure output; caches a pass in .git so it runs once per state.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

let input;
try { input = JSON.parse(readFileSync(0, "utf8")); } catch { process.exit(0); }
if (input?.stop_hook_active || process.env.CLAUDE_SKIP_VERIFY === "1") process.exit(0);
const cwd = input?.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
const git = (...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
let root;
try { root = git("rev-parse", "--show-toplevel"); } catch { process.exit(0); }
if (!existsSync(resolve(root, "node_modules"))) process.exit(0);

const SCRIPTS = process.argv.slice(2).length ? process.argv.slice(2) : ["check", "test"];
const PATHS = ["src", "test", "scripts", "package.json", "tsconfig.json", "tsconfig.test.json", "eslint.config.mjs", "vitest.config.ts"]
  .filter((p) => existsSync(resolve(root, p)));
let base = "HEAD";
try { base = git("merge-base", "HEAD", "origin/main"); } catch { /* no origin/main: compare with HEAD */ }
const changed = [
  git("diff", "--name-only", base, "--", ...PATHS),
  git("ls-files", "--others", "--exclude-standard", "--", ...PATHS),
].join("\n").trim();
if (!changed) process.exit(0);

const hash = createHash("sha256").update(git("rev-parse", "HEAD")).update(git("diff", "HEAD", "--", ...PATHS));
for (const f of git("ls-files", "--others", "--exclude-standard", "--", ...PATHS).split("\n").filter(Boolean)) {
  try { hash.update(f).update(readFileSync(resolve(root, f))); } catch { /* unreadable: skip */ }
}
const key = hash.digest("hex");
const stamp = resolve(root, git("rev-parse", "--git-dir"), "claude-verify-stamp");
if (existsSync(stamp) && readFileSync(stamp, "utf8") === key) process.exit(0);

for (const script of SCRIPTS) {
  const r = spawnSync("npm", ["run", "--silent", script], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) {
    const tail = `${r.stdout}${r.stderr}`.trim().split("\n").slice(-40).join("\n");
    process.stdout.write(JSON.stringify({ decision: "block", reason: `\`npm run ${script}\` failed. Fix it before finishing:\n${tail}` }));
    process.exit(0);
  }
}
writeFileSync(stamp, key);
process.exit(0);
