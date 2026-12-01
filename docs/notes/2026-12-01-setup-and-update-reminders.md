# Note for the next agent: onboarding & skill update discovery

Reminder for the user when working on `agy-foreman` next: **discuss and implement a smoother install/update UX without silent `postinstall` scripts.**

## Context (from 0.3.1)

- `0.3.1` intentionally keeps no `postinstall` script and no auto-refresh on `serve`:
  - `npm` 7+ hides `postinstall` stdout by default (so printed reminders go unseen), and `pnpm` v10 disables lifecycle scripts by default.
  - Silently rewriting files under `~/.claude/` during `npm install` or `serve` is surprising, can hit the wrong `$HOME` under `sudo`, and overrides user choices (`--project` vs global, `AGENTS.md`, etc.).

## Suggested next-step improvements to propose

1. **One-step interactive setup (`agy-foreman setup`):**
   - Add an explicit `setup` command (following the interactive pattern of `statusline`) that walks a new user through `init`, `install-skill`, `claude mcp add` registration instructions/execution, `statusline`, and `doctor`.
   - Also mention `agy-foreman install-skill` and `agy-foreman doctor` in `agy-foreman init` output ([src/cli.ts](../../src/cli.ts)).
2. **Passive drift warning in `agy_status`:**
   - Have `agy_status` run a read-only `skillDrift` check (no file writes) and surface a warning field/message when an installed skill copy differs from the bundled skill, so Claude reminds the user to run `agy-foreman install-skill --force` at session start even if they haven't run `doctor`.
