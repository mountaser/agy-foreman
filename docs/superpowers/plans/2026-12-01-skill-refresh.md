# Skill Refresh Hotfix (0.3.1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Source: [docs/superpowers/specs/2026-12-01-skill-refresh-design.md](../specs/2026-12-01-skill-refresh-design.md).

**Goal:** Add `agy-foreman install-skill --force` (carrying over promoted learned lessons), add a `skill` drift check to `agy-foreman doctor`, document updating in `README.md`, and release `0.3.1`.

**Architecture:** Extract bundled skill resolution, learned-block parsing/stripping, force-refresh install, and drift detection into a synchronous `node:fs` module `src/skill-install.ts`. `src/cli.ts` wires `install-skill` (with `--force` and `--project`) and `doctor` (checking both user and project skill copies against the bundled skill) to that module. No auto-refresh on `serve` or npm install; hand edits to shipped text are replaced on `--force`.

**Tech Stack:** TypeScript ESM (`.js` import suffixes), Node >= 20 (`node:fs`, `node:path`, `node:url`), vitest, Prettier, tsup.

## Spec Review & Edge Cases Handled

- **Leading newline on learned-only files:** When a file exists only in `installed` (e.g. a file removed from the bundle) and starts with `\n- ... _(learned YYYY-MM-DD)_`, splitting on blank lines leaves a leading `\n` on the first paragraph. `learnedBlocks` / `stripLearned` trim each paragraph before testing `startsWith("- ")` and `/_\(learned \d{4}-\d{2}-\d{2}\)_$/`.
- **Bundled file without trailing newline:** If a bundled `.md` file does not end with `\n`, appending `\n` + block + `\n` directly would merge the block into the last paragraph with no blank line. Step 3 of `installSkill` ensures a trailing `\n` before appending `\n` + block + `\n`.
- **Empty rogue `.md` file vs learned-only file:** In `skillDrift`, a file present only in `installed` is ignored only when `learnedBlocks(text).length > 0` and `stripLearned(text)` trims to `""`.
- **Windows path normalization & sorting:** `skillDrift` and relative block keys always use `/` separators and sorted order so output and tests are identical on Windows, Linux, and macOS.
- **`cwd === home` and empty `home` in `doctor`:** `doctor` skips the user-level check when `home` is empty and deduplicates `cwd` vs `home` by `path.resolve` so the same directory is never checked or reported twice.
- **Hermetic existing `doctor` unit tests:** `home`, `cwd`, and `bundled` are optional on `doctor(d)`. When `bundled` is omitted (as in existing `test/cli.test.ts` unit tests), `doctor` returns `skill` as `ok: true` (`bundled skill not found, not checked`) without touching the user's `~/.claude` directory.

## Global Constraints

- Code style: 2-space indent, Prettier. Run `npx prettier --write <files>` on touched files before each commit.
- `npm run test:ci` (`tsc --noEmit && prettier --check src test && vitest run ...`) must pass after every task.
- Do not change how lesson promotions are written in `src/jobs/actions.ts` (`\n- ${lesson.text} _(learned ${todayStr})_\n`).
- Exact CLI strings from the spec:
  - `already installed: <path> (run with --force to update it)` (exit 1)
  - `updated: <path> (kept N learned lessons)` (exit 0)
  - `installed: <path>` (exit 0)
  - `doctor` `skill` check details:
    - `not installed (optional: agy-foreman install-skill)` (`ok: true`)
    - `up to date` (`ok: true`)
    - `<path> is outdated (<file list>); run agy-foreman install-skill --force` (with ` --project` for a project copy) (`ok: false`)
    - `bundled skill not found, not checked` (`ok: true`)

## File map

| File | Change |
| --- | --- |
| `src/skill-install.ts` | New: `bundledSkillDir`, `learnedBlocks`, `stripLearned`, `installSkill`, `skillDrift` |
| `test/skill-install.test.ts` | New: unit tests for all five exports and edge cases |
| `src/cli.ts` | Wire `skill-install.ts` into `install-skill` (`--force`) and `doctor` (`skill` check); bump `VERSION` to `"0.3.1"`; update `HELP` |
| `test/cli-skill.test.ts` | Test `--force` refusal hint, `--force` update with kept lessons, `--force` fresh install, `--force --project` |
| `test/cli.test.ts` | Update `passes when everything is present` for `skill` check; add `doctor` `skill` check tests |
| `package.json`, `package-lock.json` | Bump version to `0.3.1` |
| `CHANGELOG.md` | Add `0.3.1` section |
| `README.md` | Add `## Updating` section |

---

### Task 1: Skill install and drift module (`src/skill-install.ts`)

**Files:**

- Create: `src/skill-install.ts`
- Test: `test/skill-install.test.ts`

- [ ] **Step 1: Write the failing test file `test/skill-install.test.ts`**
- [ ] **Step 2: Run `npx vitest run test/skill-install.test.ts` to verify it fails**
- [ ] **Step 3: Implement `src/skill-install.ts`**
- [ ] **Step 4: Format with Prettier and run `npm run test:ci`**

---

### Task 2: Wire `install-skill --force` and `doctor` skill check in `src/cli.ts`

**Files:**

- Modify: `src/cli.ts`
- Test: `test/cli-skill.test.ts`, `test/cli.test.ts`

- [ ] **Step 1: Write the failing tests in `test/cli-skill.test.ts` and `test/cli.test.ts`**
- [ ] **Step 2: Run `npx vitest run test/cli-skill.test.ts test/cli.test.ts` to verify they fail**
- [ ] **Step 3: Update `src/cli.ts` (`HELP`, `doctor`, `main`)**
- [ ] **Step 4: Format with Prettier and run `npm run test:ci`**

---

### Task 3: Release `0.3.1` (`VERSION`, `package*.json`, `CHANGELOG.md`, `README.md`)

**Files:**

- Modify: `src/cli.ts`, `package.json`, `package-lock.json`, `CHANGELOG.md`, `README.md`

- [ ] **Step 1: Bump version to `0.3.1` in `src/cli.ts`, `package.json`, `package-lock.json`**
- [ ] **Step 2: Add `## 0.3.1 - 2026-12-01` to `CHANGELOG.md`**
- [ ] **Step 3: Add `## Updating` to `README.md`**
- [ ] **Step 4: Format, run `npm run test:ci`, `npm run build`, and smoke-check `node dist/index.js --version`**
