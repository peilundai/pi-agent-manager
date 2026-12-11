#!/usr/bin/env node
// PreToolUse(Bash): accident guardrails for rules that must never fail. Best-effort: a string match that
// catches ordinary commands but not deliberate bypasses (eval, $(...), aliases, variables).
// Denies: AI attribution in commits/PRs/comments/releases, agent commit authors,
// pushes to main, force-pushes, tag pushes (they trigger releases), merging,
// and publishing. Prints a PreToolUse deny decision; exits 0 otherwise.
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { homedir } from "node:os";

const deny = (reason) => {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  }));
  process.exit(0);
};
// Deny if the guard itself crashes, so a bug here never lets the call through
// (Claude Code before v2.1.295 ignores onFailure: "block" in settings.json).
process.on("uncaughtException", (e) => deny(`guard-bash: internal error (${e?.message ?? e}); blocked to be safe`));

let input;
try { input = JSON.parse(readFileSync(0, "utf8")); } catch { deny("guard-bash: could not parse hook input"); }
const cmd = String(input?.tool_input?.command ?? "");
const cwd = input?.cwd || process.cwd();
if (!cmd.trim()) process.exit(0);

// Split into simple segments at &&, ||, ;, newline and |, but only outside quotes,
// so text inside a commit message or PR body (`git commit -m "fix; git push origin main"`) is not a command.
const splitOutsideQuotes = (s) => {
  const out = []; let cur = ""; let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === "\\" && q === '"' && i + 1 < s.length) cur += s[++i]; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    const two = s.slice(i, i + 2);
    if (two === "&&" || two === "||") { out.push(cur); cur = ""; i++; continue; }
    // Braces inside a git revision such as HEAD@{0} or @{u} are not grouping braces.
    const revBrace = (c === "{" && s[i - 1] === "@") || (c === "}" && /@\{[^{}]*$/.test(cur));
    if (c === ";" || c === "\n" || c === "|" || c === "&" || c === "(" || c === ")" || ((c === "{" || c === "}") && !revBrace)) { out.push(cur); cur = ""; continue; }
    cur += c;
  }
  out.push(cur);
  // Unterminated quote (e.g. an apostrophe in a heredoc body): fall back to the naive split,
  // which can over-block but never lets a later command slip through unseen.
  if (q) return s.split(/&&|\|\||;|\n|\|/).map((x) => x.trim()).filter(Boolean);
  return out.map((x) => x.trim()).filter(Boolean);
};
const segments = splitOutsideQuotes(cmd);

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

const currentBranch = (at = { cwd, gitDir: null }) => {
  const env = at.gitDir ? { ...process.env, GIT_DIR: at.gitDir } : process.env;
  try { return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: at.cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { return ""; }
};

// Split shell words, keeping quoted strings together.
const words = (s) => (s.match(/"(?:\\.|[^"\\])*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^["']|["']$/g, ""));
// Executable name without a path or a Windows suffix: "/usr/bin/git" -> "git", "gh.exe" -> "gh".
const exeName = (w) => w.split(/[\\/]/).pop().replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();
const GIT_GLOBAL_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);

// Locate `git ... push` inside a segment, allowing global options (git -C x -c k=v push)
// and wrappers (bash -c '...', sh -c, xargs, env, sudo, nohup). Returns the words after `push`.
const pushArgs = (seg) => {
  const w = words(seg);
  for (let i = 0; i < w.length; i++) {
    if (exeName(w[i]) !== "git") continue;
    let j = i + 1;
    const repo = { dirs: [], gitDir: null, workTree: null };
    let matching = false;
    while (j < w.length && w[j].startsWith("-")) {
      const a = w[j];
      // `git -c push.default=matching push` pushes every branch that exists on both sides, main included.
      if (a === "-c" && /^push\.default=matching$/i.test(w[j + 1] ?? "")) matching = true;
      const eq = a.indexOf("=");
      const [name, inline] = a.startsWith("--") && eq > 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, null];
      if (name === "-C" || name === "--git-dir" || name === "--work-tree") {
        const v = inline ?? w[j + 1];
        if (name === "-C") repo.dirs.push(v);
        else if (name === "--git-dir") repo.gitDir = v;
        else repo.workTree = v;
        j += inline === null ? 2 : 1;
        continue;
      }
      j += GIT_GLOBAL_WITH_VALUE.has(a) ? 2 : 1;
    }
    if (w[j] === "push") return { args: w.slice(j + 1), repo, matching };
    // `git subtree push [-P <prefix>] <remote> <ref>` pushes too; drop the prefix so <remote> <ref> remain.
    if (w[j] === "subtree" && w.slice(j + 1).includes("push")) {
      const rest = w.slice(j + 1);
      const args = [];
      for (let k = 0; k < rest.length; k++) {
        if (rest[k] === "push") continue;
        if (rest[k] === "-P" || rest[k] === "--prefix") { k++; continue; }
        args.push(rest[k]);
      }
      return { args, repo, matching };
    }
  }
  return null;
};

// Directory the push runs in: the shell cwd after any earlier `cd`, then git's own -C chain.
// Other directory changes (pushd, subshells, variables) are not tracked; the guard is best-effort.
const isDirChange = (seg) => /^(cd|pushd)\s/.test(seg.trim());
const applyCd = (base, seg) => {
  const w = words(seg.trim());
  if (w[0] !== "cd" || w.length < 2 || w[1] === "-") return base;
  const d = literalDir(base, w[1]);
  return d && existsSync(d) ? d : base;
};
// A directory argument we can resolve literally; null if it depends on the shell (variables, $(...), ~user).
const literalDir = (base, t) => {
  if (t == null || /[$`]/.test(t) || /^~[^/]/.test(t)) return null;
  return resolve(base, t === "~" || t.startsWith("~/") ? homedir() + t.slice(1) : t);
};
// Where the push runs, plus whether that location is known. If a `cd`/`-C`/`--work-tree`/`--git-dir`
// target can't be resolved, the check also looks at the session cwd and denies if either is on main.
const pushDir = (base, repo) => {
  let d = base; let known = base === cwd || existsSync(base);
  for (const c of [...repo.dirs, repo.workTree]) {
    if (c == null) continue;
    const n = literalDir(d, c);
    if (n === null) { known = false; continue; }
    d = n;
  }
  if (!existsSync(d)) known = false;
  const g = repo.gitDir ? literalDir(d, repo.gitDir) : null;
  if (repo.gitDir && g === null) known = false;
  return { cwd: d, gitDir: g, known };
};

// Wrappers that run a command string: check the inner string as its own command list.
const innerCommands = segments.flatMap((seg) => {
  const w = words(seg);
  const out = [];
  for (let i = 0; i < w.length - 1; i++) {
    if (/^(bash|sh|zsh|dash)$/.test(w[i].split("/").pop()) && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(w[i + 1])) out.push(w[i + 2] ?? "");
  }
  return out;
}).flatMap((inner) => splitOutsideQuotes(inner));
// Remove quoted spans so words inside messages aren't mistaken for commands.
const stripQuoted = (s) => s.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, " ");

const allSegments = [...segments, ...innerCommands];

let shellCwd = cwd;
for (const seg of allSegments) {
  if (isDirChange(seg)) { shellCwd = applyCd(shellCwd, seg); continue; }
  // 2. Pushes.
  const push = pushArgs(seg);
  if (push) {
    const { args, repo } = push;
    const at = pushDir(shellCwd, repo);
    const isForce = (a) => /^--(force|force-with-lease(=.*)?|force-if-includes|mirror)$/.test(a) || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a);
    const isDelete = (a) => a === "--delete" || /^-[a-zA-Z]*d[a-zA-Z]*$/.test(a);
    if (args.some(isForce) || args.some(isDelete) || args.some((a) => /^\+/.test(a)) || args.some((a) => /^:\S/.test(a))) {
      deny("Blocked: force-push, mirror or remote-branch delete. Only the maintainer does this.");
    }
    // Version tags: only an exact vX.Y.Z ref (optionally refs/tags/...), never a branch like v1.2.3-fix.
    const isVersionTag = (a) => /^\+?((refs\/tags\/)?v\d+\.\d+\.\d+|[^:]*:refs\/tags\/v\d+\.\d+\.\d+)$/.test(a);
    if (args.some((a) => /^(--tags|--follow-tags)$/.test(a)) || args.some(isVersionTag)) {
      deny("Blocked: pushing a version tag starts the release workflow. Releases happen when the maintainer merges a release PR.");
    }
    const positional = [];
    let remoteViaOption = false;
    for (let i = 0; i < args.length; i++) {
      if (/^--repo=/.test(args[i])) { remoteViaOption = true; continue; }
      if (args[i] === "--repo") { remoteViaOption = true; i++; continue; }
      if (/^(-o|--push-option|--receive-pack|--exec)$/.test(args[i])) { i++; continue; }
      if (args[i].startsWith("-")) continue;
      positional.push(args[i]);
    }
    // Without --repo the first positional is the remote; with --repo every positional is a refspec.
    const refspecs = remoteViaOption ? positional : positional.slice(1);
    // Destination of a refspec: the part after ':' if any, else the whole refspec; '+' = force.
    const destination = (r) => r.replace(/^\+/, "").split(":").pop();
    // A wildcard destination (refs/heads/*:refs/heads/*, *:*) updates every branch, including main.
    const targetsMain = refspecs.some((r) => {
      const d = destination(r);
      if (/^(refs\/heads\/)?(main|master)$/.test(d)) return true;
      if (/^refs\/tags\//.test(d) || !d.includes("*")) return false;
      // Wildcard branch destination: matches main only if its glob can match "main" or "refs/heads/main".
      const rx = new RegExp("^" + d.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
      return rx.test("main") || rx.test("refs/heads/main") || rx.test("master") || rx.test("refs/heads/master");
    });
    const pushesAllBranches = args.some((a) => /^--(all|branches)$/.test(a));
    // A bare ':' refspec, or push.default=matching with no refspec, pushes every matching branch.
    const pushesMatching = refspecs.includes(":") || refspecs.includes("+:") || (push.matching && refspecs.length === 0);
    const onMain = (where = at) => {
      const b = currentBranch(where);
      const env = where.gitDir ? { ...process.env, GIT_DIR: where.gitDir } : process.env;
      if (b !== "HEAD") return b;
      // Detached HEAD: on main if HEAD is the tip of a local or remote main/master.
      for (const ref of ["refs/heads/main", "refs/heads/master", "refs/remotes/origin/main", "refs/remotes/origin/master"]) {
        try {
          if (execFileSync("git", ["rev-parse", "--verify", "-q", ref], { cwd: where.cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() ===
              execFileSync("git", ["rev-parse", "HEAD"], { cwd: where.cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()) return "main";
        } catch { /* ref missing */ }
      }
      return "";
    };
    // HEAD synonyms git accepts: @, @{0}, HEAD~0, HEAD^0.
    const isHeadSynonym = (r) => /^(HEAD|@)(~0|\^0)?$|^HEAD@\{0\}$|^@\{0\}$/.test(r);
    const pushesCurrentUpstream = refspecs.some((r) => r === "@{u}" || r === "@{upstream}");
    const bare = refspecs.length === 0 || refspecs.some(isHeadSynonym) || pushesCurrentUpstream || pushesAllBranches;
    const isMain = (b) => ["main", "master"].includes(b);
    const bareOnMain = bare && (isMain(onMain()) || (!at.known && isMain(onMain({ cwd, gitDir: null }))));
    if (targetsMain || pushesAllBranches || pushesMatching || bareOnMain) deny("Blocked: never push to main. Push a feature branch and open a pull request.");
  }
  const GH_API = /\bgh(?:\.(?:exe|cmd|bat))?\s+api\b/;
  // 3. Merging and approving belong to the maintainer (quoted text is a message, not a command).
  const unquoted = stripQuoted(seg);
  if (/\bgh(?:\.(?:exe|cmd|bat))?\b(?:\s+-{1,2}[\w-]+(?:=\S+)?(?:\s+(?!pr\b|issue\b|release\b|api\b|workflow\b|repo\b)\S+)?)*\s+pr\s+merge\b/.test(unquoted)) deny("Blocked: the maintainer merges pull requests. Hand over the PR with proof instead.");
  if (/\bgh(?:\.(?:exe|cmd|bat))?\b.*\bpr\s+review\b/.test(unquoted) && /(?:^|\s)(?:--approve|-[a-zA-Z]*a)(?:[=\s]|$)/.test(unquoted)) deny("Blocked: approving reviews is the maintainer's call.");
  // 4. Publishing.
  if (/\b(vsce|ovsx)\s+(publish|unpublish)\b|\bnpm\s+(publish|unpublish)\b/.test(unquoted)) {
    deny("Blocked: publishing runs only from the release workflow after the maintainer merges a release PR.");
  }
  if (/\bgh(?:\.(?:exe|cmd|bat))?\b.*\brelease\s+(create|delete|edit|upload)\b/.test(unquoted)) {
    deny("Blocked: releases are created by .github/workflows/release.yml, not by hand.");
  }
  // REST equivalents: PUT /repos/{o}/{r}/pulls/N/merge, and a review submitted with event=APPROVE.
  if (GH_API.test(unquoted) && /\/pulls\/\d+\/merge\b/.test(unquoted)) {
    deny("Blocked: the maintainer merges pull requests. Hand over the PR with proof instead.");
  }
  if (GH_API.test(unquoted) && /\/pulls\/\d+\/reviews\b/.test(seg) && /event(=|\s+)["']?APPROVE/i.test(seg)) {
    deny("Blocked: approving reviews is the maintainer's call.");
  }
  // GraphQL: mergePullRequest / enablePullRequestAutoMerge merge a PR; an approving review uses event: APPROVE.
  // The mutation is usually inside a quoted query string, so match the raw segment.
  if (GH_API.test(unquoted) && /\bgraphql\b/.test(unquoted)) {
    if (/\b(mergePullRequest|enablePullRequestAutoMerge)\b/.test(seg)) {
      deny("Blocked: the maintainer merges pull requests. Hand over the PR with proof instead.");
    }
    if (/\bAPPROVE\b/.test(seg) && /\b(addPullRequestReview|submitPullRequestReview)\b/.test(seg)) {
      deny("Blocked: approving reviews is the maintainer's call.");
    }
  }
  // Workflow names can be quoted (`gh workflow run "release.yml"`), so compare argument contents without quotes.
  if (/\bgh(?:\.(?:exe|cmd|bat))?\b.*\bworkflow\s+run\b/.test(unquoted) && words(seg).some((w) => /(^|\/)release(\.ya?ml)?$/.test(w))) {
    deny("Blocked: releases are created by .github/workflows/release.yml, not by hand.");
  }
}
process.exit(0);
