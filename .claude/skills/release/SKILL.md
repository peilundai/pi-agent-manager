---
name: release
description: Prepare a release PR for Pi Coding Agent for VS Code (version bump, CHANGELOG, notices) and, after the maintainer merges it, confirm the Release workflow published to the VS Code Marketplace and Open VSX. Use when asked to release, ship, cut, bump the version, or publish a new version.
disable-model-invocation: true
argument-hint: "[patch|minor|X.Y.Z]"
---
# Release

Merging a PR that bumps `package.json` `version` *is* the release: `.github/workflows/release.yml` tags `vX.Y.Z`, publishes to both stores and creates the GitHub Release. You never publish by hand. Full reference: `docs/PUBLISHING.md`.

## Prepare the release PR

1. Start from up-to-date `main` on a branch named `release/X.Y.Z`.
2. Pick the bump from `$ARGUMENTS` (default `patch`; `minor` when `CHANGELOG.md` Unreleased has a `feat`). Run `npm version <bump> --no-git-tag-version` so `package-lock.json` matches.
3. In `CHANGELOG.md`, turn the Unreleased heading into `## X.Y.Z — YYYY-MM-DD` (em dash, matching earlier entries) and make sure every merged user-visible change since the last tag is listed (`git log vPREV..HEAD --oneline`).
4. If dependencies changed since the last tag, run `npm run notices`.
5. Run `npm run check`, `npm run test:coverage`, `npm run test:e2e`, then `npm run package && npm run verify:package`.
6. Smoke-test the VSIX in real VS Code with `/vscode-qa` (open, prompt, edit diff, `@` mention, `/` menu, Alt+L, Esc, Past Chats, light and dark).
7. Open the PR titled `chore(release): X.Y.Z`. Body: changelog section, test output, QA evidence. No AI attribution.
8. Run `/pr-handoff`. Stop there; the maintainer merges.

## After the maintainer merges

1. Watch the Release run: `gh run list --workflow release.yml --limit 1`, then `gh run watch <id> --exit-status`.
2. Confirm the tag and Release: `gh release view vX.Y.Z`.
3. Confirm both stores show X.Y.Z:
   - `npx vsce show peilundai.pi-agent-manager --json | jq -r '.versions[0].version'` (Marketplace can lag a few minutes)
   - `curl -s https://open-vsx.org/api/peilundai/pi-agent-manager | jq -r .version`
4. Report the run link, tag, and both store versions.

## Gotchas

- A re-run of a partially published release is safe: both publish steps use `--skip-duplicate`.
- Open VSX is skipped with a warning when the `OVSX_PAT` secret is missing or expired; Marketplace failure usually means the Trusted Publishing policy no longer matches `release.yml`.
- A tag that already exists on another commit makes the workflow do nothing; bump the version again instead of moving tags.
- Never push a `v*` tag, run `vsce`/`ovsx publish`, or `gh release create`; hooks block these.
- Prefer a fixed patch over `vsce unpublish`, which removes the whole extension.
