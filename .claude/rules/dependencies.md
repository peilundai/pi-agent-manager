---
paths:
  - "package.json"
  - "package-lock.json"
---
# package.json and dependencies

- Change dependencies with npm, never by editing `package-lock.json`.
- After any dependency change, run `npm run notices` and commit the regenerated `THIRD_PARTY_NOTICES.md`.
- Bump `version` only in a release PR, with `npm version patch|minor --no-git-tag-version`.
- Keep `publisher` and `name` (`peilundai.pi-agent-manager`) unchanged; the ID is permanent.
- Keep `activationEvents` in step with contributed commands and views. `test/package.test.ts` checks VSIX contents; update it when packaged files change.
