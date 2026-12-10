---
paths:
  - "src/pi/**"
  - "src/relay.ts"
  - "test/e2e/**"
---
# Pi RPC, relay and environment

- Split Pi stdout strictly on LF (`src/pi/jsonl.ts`), never with `readline`: U+2028/U+2029 inside JSON must survive.
- Treat `agent_settled` as the end of a run, not `agent_end`; retries, compaction and queued messages follow `agent_end`.
- Spawn Pi only through `buildPiInvocation()` so Windows `.cmd` shims work.
- Pass config and Pi's environment to the relay on stdin, never on its command line.
- Keep request ids scoped per relay connection; control records use the `relay.*` prefix.
- Never log secret values or post them to the webview. Never read the login shell's stderr in the env probe.
- Sanitize every Pi event through `src/pi/sanitize.ts` before it reaches the webview.
- Changes here need `npm run test:e2e` as well as `npm test`.
