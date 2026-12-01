# Skill refresh hotfix (0.3.1): design

Date: 2026-12-01
Status: draft

## Problem

`npm install -g agy-foreman@latest` replaces the program but not the delegation skill. The skill is a one-time copy that `agy-foreman install-skill` makes into `~/.claude/skills/gemini-delegation` (or `.claude/skills/...` with `--project`). `install-skill` refuses to overwrite: it prints `already installed: <path>` and exits 1 (`src/cli.ts:496-498`). The package has no `postinstall` script.

A user who upgrades from 0.2.4 to 0.3.0 therefore keeps a skill that still says "Gemini 3.8 Flash", lists three efforts and does not know the `xhigh` effort or the refusal of an unavailable model. Nothing tells the user. The README does not explain how to update the skill.

A plain overwrite is not safe. When a user approves a lesson promotion, `handleAct` appends `\n- <text> _(learned YYYY-MM-DD)_\n` to the installed skill's `references/routing.md`, `known-issues.md` or `prompting.md` (`src/jobs/actions.ts:313-338`). The lesson text is limited to 300 characters but may contain newlines (`src/jobs/lessons.ts:147`). An overwrite would delete those approved lessons. A backup folder next to the skill is not safe either: a second `SKILL.md` under `skills/` registers as a duplicate skill.

## Goals

1. `agy-foreman install-skill --force` replaces an installed skill with the bundled one and keeps every learned lesson.
2. `agy-foreman doctor` tells the user when an installed skill differs from the bundled one, and names the fix.
3. The README and changelog explain the update path. Release as 0.3.1.

## Non-goals

- Refreshing the skill automatically on install or on `serve`. Silent rewrites of files under `~/.claude` are surprising and hard to undo.
- Merging hand edits to the shipped text. A `--force` run replaces them; the documentation says so.
- Changing how promotions are written.

## Design

New module `src/skill-install.ts` holds the logic so `cli.ts` only wires it. It uses synchronous `node:fs`, like the current `install-skill` code.

### Bundled skill location

`bundledSkillDir(env, cwd)` returns the source directory, moved out of `cli.ts:473-484` unchanged: `FOREMAN_SKILL_SRC` if set, else `../skills/gemini-delegation` next to the built file, else `<cwd>/skills/gemini-delegation`. It returns `undefined` when the directory does not exist. `install-skill` and `doctor` both use it.

### Learned blocks

`learnedBlocks(text)` returns the paragraphs that promotions appended. A paragraph is a run of text between blank lines (`/\r?\n[ \t]*\r?\n/`). A learned block is a paragraph that starts with `- ` and, trimmed, ends with `_(learned YYYY-MM-DD)_` (`/_\(learned \d{4}-\d{2}-\d{2}\)_$/`). This holds for multi-line lessons and for several promotions in a row, because each append starts with a blank line.

`stripLearned(text)` returns the text without those blocks, for comparison.

### Install and refresh

`installSkill({ src, target, force })` returns one of:

- `{ result: "installed" }` when `target` does not exist: copy `src` to `target`.
- `{ result: "exists" }` when `target` exists and `force` is false. Nothing changes.
- `{ result: "updated", carried: n }` when `target` exists and `force` is true:
  1. For every `*.md` file under `target` (recursive), collect its learned blocks, keyed by the path relative to `target`.
  2. Remove `target` and copy `src` to `target`.
  3. For each file with blocks, append them to the file at the same relative path, each as `\n` + block + `\n`, creating the file and its folder if the bundled skill has no such file. Return the number of blocks carried.

If step 1 or 2 throws, the error propagates and the CLI prints it and exits 1. The blocks are read into memory before anything is removed.

### CLI

`install-skill` keeps its behaviour and exit codes. New outputs:

- `already installed: <path> (run with --force to update it)`, exit 1, when the target exists and `--force` is absent.
- `updated: <path> (kept N learned lessons)`, exit 0, with `--force` on an existing target. `N` is the number of carried blocks.
- `installed: <path>`, exit 0, unchanged, for a new install (also with `--force`).

`--force` combines with `--project`.

### Drift check

`skillDrift(bundled, installed)` returns the relative paths of `*.md` files whose content differs, comparing `stripLearned(installed file)` with the bundled file after normalising line endings and trimming trailing whitespace. A file present in only one side counts as a difference, except a file that exists only in `installed` and consists solely of learned blocks, which does not.

`doctor` gains a check named `skill`. It looks at the user-level copy (`<home>/.claude/skills/gemini-delegation`) and the project copy (`<cwd>/.claude/skills/gemini-delegation`):

- no copy installed: `ok: true`, detail `not installed (optional: agy-foreman install-skill)`;
- every installed copy matches: `ok: true`, detail `up to date`;
- a copy differs: `ok: false`, detail `<path> is outdated (<file list>); run agy-foreman install-skill --force` (with `--project` for a project copy);
- no bundled skill found (for example a broken install): `ok: true`, detail `bundled skill not found, not checked`.

`doctor` takes the home folder, the cwd and the bundled directory as inputs so tests can use temporary folders. `doctor` already exits 1 when any check fails, so an outdated skill fails the command.

### Release

Version `0.3.1` in `package.json`, `package-lock.json` and `VERSION` in `src/cli.ts`. A changelog section `0.3.1` (Added: `install-skill --force`, `doctor` skill check; note for upgraders). README: a short "Updating" section with `npm install -g agy-foreman@latest` then `agy-foreman install-skill --force`, a mention of the lesson carry-over, and the statement that hand edits to shipped skill text are replaced.

## Tests

New `test/skill-install.test.ts` (pure module, temporary folders):

- `learnedBlocks` finds single-line, multi-line and consecutive blocks, and ignores ordinary bullets and a bullet without the marker.
- `stripLearned` removes exactly those blocks.
- `installSkill`: installs a missing target; returns `exists` without touching the target when not forced; with `force` replaces a stale file, keeps learned blocks in `references/routing.md`, keeps a block in a file the bundle no longer has, drops a hand edit, and reports `carried`.
- `skillDrift`: empty for an identical copy and for a copy with only learned blocks added; lists a changed `models.md`; lists a file missing from the installed side.

Updates:

- `test/cli-skill.test.ts`: the refusal message mentions `--force`; `--force` updates and reports the kept lessons; `--force` on a missing target installs; `--force --project` works.
- `test/cli.test.ts` (doctor): `skill` check for not installed, up to date, outdated with the fix named, and bundled directory missing.
- `test/skill.test.ts`: unchanged.

## Risks

- The learned-block format is defined by `actions.ts`. If that format changes, the carry-over must change with it; the spec test uses the exact format `actions.ts` writes, and a test builds a block through the same string template to catch a drift.
- A user who hand-edited shipped skill text loses the edit on `--force`. The README says so.
