@AGENTS.md

## Claude Code

- Hooks in `.claude/settings.json` enforce the no-attribution, no-push-to-main, no-merge and no-publish rules, block edits to secrets and generated files, lint each edited file, and run `npm run check` + `npm test` before you stop. If a hook blocks you, fix the cause; don't work around it.
- Path-scoped rules in `.claude/rules/` load when you touch `src/pi/`, `src/view/`, `src/webview/` or `package.json`.
- Skills: `/release` (version bump and publish), `/vscode-qa` (verify in real VS Code), `/pr-handoff` (before saying a PR is ready), `/dependency-update` (bumps and advisories).
- Show proof (command output, screenshots or video) when you claim something works.
