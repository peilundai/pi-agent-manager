#!/usr/bin/env node
// PreToolUse(Bash): deterministic guardrails for rules that must never fail.
// Denies: AI attribution in commits/PRs/comments/releases, agent commit authors,
// pushes to main, force-pushes, tag pushes (they trigger releases), merging,
// and publishing. Prints a PreToolUse deny decision; exits 0 otherwise.
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const deny = (reason) => {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  }));
  process.exit(0);
};

let input;
try { input = JSON.parse(readFileSync(0, "utf8")); } catch { deny("guard-bash: could not parse hook input"); }
const cmd = String(input?.tool_input?.command ?? "");
const cwd = input?.cwd || process.cwd();
if (!cmd.trim()) process.exit(0);

// Split into simple segments so `cd x && git push` is checked per command.
const segments = cmd.split(/&&|\|\||;|\n|\|/).map((s) => s.trim()).filter(Boolean);

// 1. Attribution: scan any command that writes to git or GitHub, plus message files it references.
const WRITES = /\bgit\s+(commit|tag|notes|merge|rebase)\b|\bgh\s+(pr|issue|release|api|gist)\b/;
const ATTRIBUTION = [
  /co-authored-by:[^\n]*(claude|anthropic|cursor|codex|copilot|openai|grok|devin|aider|gemini)/i,
  /noreply@anthropic\.com/i,
  /generated\s+(with|by)\s+\[?\s*(claude|cursor|codex|copilot|grok|gemini|ai\b)/i,
  /claude\.ai\/code\/session_/i,
  /\u{1F916}/u,
];
if (WRITES.test(cmd)) {
  let text = cmd;
  for (const m of cmd.matchAll(/(?:^|\s)(?:-F|--file|--body-file|--notes-file)[=\s]+("[^"]+"|'[^']+'|\S+)/g)) {
    const p = resolve(cwd, m[1].replace(/^["']|["']$/g, ""));
    if (m[1] !== "-" && existsSync(p)) { try { text += "\n" + readFileSync(p, "utf8"); } catch { /* unreadable: skip */ } }
  }
  const hit = ATTRIBUTION.find((re) => re.test(text));
  if (hit) deny("Blocked: AI attribution found (co-author trailer, 'Generated with', session link or robot emoji). Remove it; commits, PRs, comments and release notes carry no AI attribution.");
  if (/--author[=\s]+["']?[^"'\n]*(claude|anthropic|noreply@anthropic)/i.test(cmd) ||
      /GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL)=["']?[^"'\s]*(claude|anthropic)/i.test(cmd)) {
    deny("Blocked: commits must be authored by the human owner, not an agent identity.");
  }
}

const currentBranch = () => {
  try { return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { return ""; }
};

for (const seg of segments) {
  // 2. Pushes.
  if (/^(\S+=\S+\s+)*git\s+(-C\s+\S+\s+)?push\b/.test(seg)) {
    const args = seg.replace(/^.*?\bpush\b/, "").trim().split(/\s+/).filter(Boolean);
    if (args.some((a) => /^(-f|--force|--force-with-lease(=.*)?|--force-if-includes|--mirror|--delete|-d)$/.test(a)) || args.some((a) => /^\+/.test(a))) {
      deny("Blocked: force-push, mirror or remote-branch delete. Only the maintainer does this.");
    }
    if (args.some((a) => /^(--tags|--follow-tags)$/.test(a)) || args.some((a) => /(^|:)(refs\/tags\/)?v\d+\.\d+\.\d+/.test(a))) {
      deny("Blocked: pushing a version tag starts the release workflow. Releases happen when the maintainer merges a release PR.");
    }
    const positional = args.filter((a) => !a.startsWith("-"));
    const refspecs = positional.slice(1);
    const targetsMain = refspecs.some((r) => /(^|:)(refs\/heads\/)?(main|master)$/.test(r));
    const onMain = () => ["main", "master"].includes(currentBranch());
    const bare = (refspecs.length === 0 || refspecs.some((r) => /^HEAD(:|$)/.test(r) && !r.includes(":"))) && onMain();
    if (targetsMain || bare) deny("Blocked: never push to main. Push a feature branch and open a pull request.");
  }
  // 3. Merging and approving belong to the maintainer.
  if (/\bgh\s+pr\s+merge\b/.test(seg)) deny("Blocked: the maintainer merges pull requests. Hand over the PR with proof instead.");
  if (/\bgh\s+pr\s+review\b.*--approve\b/.test(seg)) deny("Blocked: approving reviews is the maintainer's call.");
  // 4. Publishing.
  if (/\b(vsce|ovsx)\s+(publish|unpublish)\b|\bnpm\s+(publish|unpublish)\b/.test(seg)) {
    deny("Blocked: publishing runs only from the release workflow after the maintainer merges a release PR.");
  }
  if (/\bgh\s+release\s+(create|delete|edit|upload)\b|\bgh\s+workflow\s+run\b.*\brelease\b/.test(seg)) {
    deny("Blocked: releases are created by .github/workflows/release.yml, not by hand.");
  }
}
process.exit(0);
