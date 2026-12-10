---
name: pr-handoff
description: Final gate before telling the maintainer a PR is ready to merge - every bot and human review comment fixed or answered, all checks green, Conventional Commit title, no AI attribution, and proof attached. Use when finishing a task that ends in a PR, when CI finishes, when a review round lands, or when asked "is it ready" or to hand a PR over.
argument-hint: "[PR number]"
---
# PR handoff

You never merge. You hand over a PR that needs nothing but a click.

## Steps

1. Identify the PR: `$ARGUMENTS`, or `gh pr view --json number,url,headRefOid`.
2. Checks: `gh pr checks <n> --watch --fail-fast`. On a failure, read the log (`gh run view <id> --log-failed`), fix the root cause, push, repeat. Don't retry flaky tests blindly; say if something is flaky.
3. Reviews: list every comment, including the Claude Code Review bot's inline comments:
   - `gh api repos/{owner}/{repo}/pulls/<n>/comments --paginate`
   - `gh api repos/{owner}/{repo}/issues/<n>/comments --paginate`
   - `gh pr view <n> --json reviews,reviewDecision`
   For each: fix it in code, or reply in the thread with why not. A new push triggers a new bot review; loop until a round adds no new findings.
4. Title and body: title passes Conventional Commits (`pr-title` check). Body says what changed, why, how it was tested, with no "Generated with" footer or co-author lines.
5. Mergeability: `gh pr view <n> --json mergeStateStatus,mergeable` must be `CLEAN`/`MERGEABLE`. Rebase on `main` if behind (normal push only, no force-push to shared branches unless the maintainer agreed).
6. Proof: for user-visible changes, attach `/vscode-qa` evidence. For everything else, quote the decisive test output.

## Handoff message

Lead with "PR #N is ready to merge" plus the link, then short bullets: **Checks** (count, all green), **Reviews** (n fixed, n answered), **Verified** (what you ran or saw), **After merge** (release needed or not).

## Gotchas

- `mergeStateStatus: BLOCKED` with green checks usually means an unresolved review thread.
- Dependabot PRs skip the Claude review workflow; don't wait for it.
- Squash merge uses the PR title as the commit message; fix the title, not the commits.
