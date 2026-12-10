---
name: vscode-qa
description: Verify a change to Pi Coding Agent for VS Code in a real, official VS Code (not Cursor) with the real pi CLI against the mock LLM, recording screenshots or video as evidence. Use when you changed anything user-visible (tabs, terminal mode, reload/restore, webview, commands, settings) or before calling a PR or release verified.
argument-hint: "[PR number or branch] [checks to run]"
---
# Real VS Code QA

Unit and e2e tests use a mocked `vscode`. This skill proves the feature in the real editor.

## Setup (isolated, never the maintainer's own profile)

1. Build the branch under test in a separate worktree (`git worktree add /tmp/qa-<pr> <ref>`), then `npm ci && npm run package` there. Never test from the main checkout's dirty tree.
2. Start the mock OpenAI-compatible LLM (`startMockLlm` pattern in `test/e2e/support/mock-llm.ts`, e.g. a tiny `npx tsx` launcher) and point the real pi CLI (`node_modules/.bin/pi`) at it with a temporary `HOME`, as `test/e2e/support/pi-env.ts` does.
3. Launch official VS Code with throwaway dirs:
   `code --user-data-dir /tmp/qa-<pr>/data --extensions-dir /tmp/qa-<pr>/ext --install-extension <vsix>`, then open a small sample workspace. On a headless Linux box run it under Xvfb and record with ffmpeg (`-f x11grab`).

## Run the checks

1. Write the checks as a numbered list before starting, from the PR description or `$ARGUMENTS`. Always include: the default chat mode still works, and no extension errors.
2. For each check, act like a user (command palette, settings UI, keybindings) and capture a screenshot at the decisive moment.
3. For reload/restore features, use **Developer: Reload Window** and confirm each tab comes back with its own session (send a prompt before and after).
4. Collect logs: the extension's output channel log under the user-data `logs/` dir must have no `[error]` lines.

## Report

Write `qa-<pr>-report.md` with: commit SHA tested, VS Code and pi versions, and for each check **PASS/FAIL**, what you did, what you saw, and the evidence file. List nits separately from failures. Put the automated test results (`check`, `test`, `test:e2e`) at the end.

## Gotchas

- Never launch Cursor or the maintainer's normal VS Code profile; always use `--user-data-dir`.
- Keystrokes sent to a Pi terminal during shell or Pi startup are lost; wait for Pi's prompt before typing.
- Terminal mode needs `defaultLocation: editor` plus `tabMode: terminal`; the side bar ignores `tabMode`.
- VS Code restores a webview tab only when it is shown; click each restored tab before judging it.
- Mock LLM replies are deterministic; quote the mock's request log as proof the prompt reached Pi.
