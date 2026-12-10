---
paths:
  - "src/view/**"
  - "src/extension.ts"
---
# Views: editor tabs, terminal tabs, side bar

- Terminal mode applies only when `piAgentManager.defaultLocation` is `editor` and `piAgentManager.tabMode` is `terminal`; the side bar always uses the chat UI.
- Pi terminals are `isTransient`; `TerminalAgents.restore()` reopens saved ones from `workspaceState` (`piAgentManager.terminalAgents`) with `pi --session-id <uuid>`. Keep terminals closed with `TerminalExitReason.Shutdown`; drop ones the user closed.
- Never type into a Pi terminal that is still starting; keystrokes sent during shell or Pi startup are lost.
- Tabs that disappear during window close or reload are not user closes; don't clear their state.
- Placement of new tabs goes through `agentViewColumn()` in `src/view/agent-placement.ts`.
- Any behavior change here needs real-VS-Code verification: run `/vscode-qa`.
