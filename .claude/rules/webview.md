---
paths:
  - "src/webview/**"
  - "src/shared/**"
  - "test/ui/**"
---
# Webview (React)

- React Compiler lint rules are on. Fix the component; never add disable comments.
- `src/webview/chat-state.ts` is a pure reducer. Live streaming and a `get_messages` snapshot must render the same transcript.
- Validate every host↔webview message through `src/shared/protocol.ts`.
- Keep Pi's attribution comment in `src/webview/theme.css`. Support both `body.vscode-dark` and `body.vscode-light`; high-contrast falls back to VS Code colors.
- Webview changes need `npm run test:ui` (screenshots in both themes).
