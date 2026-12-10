#!/usr/bin/env node
// PostToolUse(Edit|Write|MultiEdit): ESLint the edited TS/JS file so Claude sees errors right away.
// Exit 2 sends stderr back to Claude; the edit itself already happened.
import { readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { relative, resolve } from "node:path";

let input;
try { input = JSON.parse(readFileSync(0, "utf8")); } catch { process.exit(0); }
const file = input?.tool_input?.file_path;
// CLAUDE_PROJECT_DIR first: it stays the project root after a `cd` into a subdirectory.
const root = process.env.CLAUDE_PROJECT_DIR || input?.cwd || process.cwd();
if (!file || !/\.(ts|tsx|mts|cts|mjs|js)$/.test(file)) process.exit(0);
const abs = resolve(root, file);
const rel = relative(root, abs);
if ((rel === ".." || rel.startsWith("../")) || /(^|\/)(node_modules|dist|coverage)\//.test(rel) || !existsSync(abs)) process.exit(0);
if (!existsSync(resolve(root, "node_modules/.bin/eslint"))) process.exit(0); // deps not installed yet

const r = spawnSync(resolve(root, "node_modules/.bin/eslint"), ["--no-warn-ignored", "--max-warnings=0", rel], { cwd: root, encoding: "utf8" });
if (r.status === 0) process.exit(0);
const out = `${r.stdout}${r.stderr}`.trim().split("\n").slice(-40).join("\n");
process.stderr.write(`ESLint failed on ${rel}. Fix the code; don't disable the rule.\n${out}\n`);
process.exit(2);
