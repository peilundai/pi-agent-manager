---
name: dependency-update
description: Update npm dependencies or clear security advisories (npm audit, Dependabot alerts, a failing Dependabot PR) in this repo, regenerate third-party notices, and open a build(deps) PR. Use when asked to bump, upgrade or patch dependencies, fix a vulnerable package, or rescue a Dependabot PR.
argument-hint: "[package names | 'audit' | Dependabot PR number]"
---
# Dependency update

1. Branch from `main` (`build/deps-<short-name>`). For a Dependabot PR, check out its branch instead.
2. See what's wrong: `npm audit --omit=dev` (shipped code) and `npm audit` (dev tooling), `npm outdated`.
3. Change versions with npm only (`npm install <pkg>@<range>`, `npm update <pkg>`). For a transitive fix, prefer upgrading the direct parent; use `overrides` in `package.json` only as a last resort and say why.
4. Read the changelog of every major bump and list breaking changes that touch this code.
5. Run `npm run notices`, then `npm run check`, `npm test`, `npm run test:e2e`. For `@earendil-works/pi-coding-agent` bumps also run `npm run test:ui` and `/vscode-qa`.
6. Run `npm run package && npm run verify:package` so the VSIX still contains only runtime files.
7. Title: `build(deps): …` for runtime, `build(deps-dev): …` for dev-only. Body: what moved, advisories fixed (IDs), breaking changes, test output. Then `/pr-handoff`.

## Gotchas

- Never hand-edit `package-lock.json` or `THIRD_PARTY_NOTICES.md`; a hook blocks it.
- The pinned Pi CLI version is part of the e2e contract; a minor bump can change RPC events. Check `src/pi/rpc-types.ts` against its changelog.
- `npm audit fix --force` can jump majors; don't use it.
