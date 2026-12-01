# Gemini 4 Hydrogen migration: design

Date: 2026-12-01
Status: draft, revised after Opus review

## Problem

Google replaced Gemini 3.8 Flash in the Antigravity CLI with Gemini 4 Hydrogen and added a fourth effort tier, `xhigh`. `agy models` (agy 1.5.21) now lists exactly:

- `gemini-4-hydrogen-low`
- `gemini-4-hydrogen-medium`
- `gemini-4-hydrogen-high`
- `gemini-4-hydrogen-xhigh`

The output is a `Fetching available models...` line, then `<slug><TAB><label>` lines in no fixed order. A call takes about 1.5 s.

agy-foreman still defaults to `gemini-3.8-flash-high`, accepts only `low|medium|high` as effort, and calls the model "Gemini 3.8 Flash" in prompts, docs and the delegation skill. A job started today fails inside agy, after an approval has already been spent.

## Goals

1. Default to Gemini 4 Hydrogen and accept `xhigh` as an effort.
2. Refuse a job whose model is unavailable before any approval or quota card is shown, with a reason Claude can act on.
3. Update every user-facing mention of the old model name.

## Non-goals

- `max` effort. The agy `--effort` flag accepts it, but no model variant exists, so it stays rejected.
- Switching to agy's separate `--effort` flag. The effort stays in the model name.
- Auto-migrating old `.agy-foreman.json` values.
- Editing dated plans and specs under `docs/superpowers`. They are history.

## Constraints

- agy encodes effort in the model name and rejects a separate `--effort` next to it (comment at `src/agy/run.ts:66-67`). The suffix scheme in `modelFor()` stays.
- The default effort stays `high`. `xhigh` is opt-in per job.
- A flaky `agy models` call must not block delegation.
- Jobs run the agy binary from `deps.pipelineDeps.agyCommand` (`AGY_PATH`, `src/runtime.ts:72`). The availability check must use that same binary.
- An `agy models` run is bounded at 10 s, but `runCommand` (`src/pipeline/exec.ts`) waits up to 2 s more after killing a timed-out process, so one listing can take up to ~12 s. This bounds both the `agy_start` check and `doctor`.

## Design

### 1. Model and effort

- `EFFORTS` in `src/config.ts:5` becomes `["low", "medium", "high", "xhigh"]`.
- The zod enum in `src/tool-inputs.ts:37` is built from `EFFORTS`, so the two cannot drift.
- Default `model` in `src/config.ts:36` becomes `gemini-4-hydrogen-high`. Default `effort` stays `high`.
- `modelFor()` in `src/agy/run.ts:69` strips `-(low|medium|high|xhigh)$` before it appends the effort. Without `xhigh` in the regex, `modelFor("gemini-4-hydrogen-xhigh", "low")` returns `gemini-4-hydrogen-xhigh-low`.
- The comment at `src/agy/run.ts:66-67` is updated to the new model name and effort list.

### 2. Model availability check

New module `src/agy/models.ts` exports a small `ModelCatalog` class. One instance lives in `JobManagerDeps`, so state is per manager and tests do not share it.

- The constructor takes the agy command and a runner. `listModels` runs `agy models` with a 10 s timeout and a hidden window on Windows (agy calls otherwise flash console windows, see `src/usage-quota.ts:84`).
- Parsing: skip lines without a tab; for the rest, split on the first tab and trim the slug. This is the only parsing rule.
- `check(model, effort)` resolves the slug with `modelFor()` and returns `{ ok: true, slug }`, `{ ok: false, slug, available }` or `{ ok: "unknown", slug }`. The slug is in every result because `agy_status` reports it.
- The catalog caches a successful listing for 10 minutes (`MODELS_TTL_MS`). On a miss against a cached listing that is at least a minute old (`MODELS_REFRESH_MS = 60_000`), it lists once more before it answers `ok: false`, so an agy upgrade during a long Claude session does not cause a false refusal, and a bad model costs at most one `agy models` run a minute. A miss against a younger listing answers `ok: false` from the cache. If that refresh fails, the catalog keeps the old listing, answers from it, and restarts the listing's age, so a broken agy is tried again at most once a minute instead of on every check.
- Checks that arrive while a listing is running wait for that listing instead of starting another (one shared in-flight promise, cleared when it settles).
- A failed, timed-out or empty listing returns `ok: "unknown"` and is not cached. Callers treat `unknown` as pass, so the job proceeds as it does today.
- The dep is optional in `JobManagerDeps`. Existing manager and start test setups that omit it behave as `unknown`.

Call sites:

- **`prepareStartJob` (`src/jobs/start.ts`).** The check runs after task resolution (lines 48-109: plan file, plan step, task text) and before `policy.check`, which holds the paused check and can show the quota card. `policy.check` (currently lines 39-46, before task resolution) moves to just after the model check. Cheap local refusals ("plan file not found", "task is required") therefore stay first and never run `agy models`; after them, a paused delegation with a bad model reports the model refusal, not the pause. `deps.loadConfig(i.repoRoot)` (currently line 119) moves up to just before the model check to supply the model and effort. It throws `ConfigError` as before, with no new catch; it now surfaces after the task-resolution refusals and before the pause or quota card. Dry runs are checked too, because a dry run can create a worktree (line 189). A failed check returns `{ type: "result", result: { state: "refused", reason } }`, like every other refusal in this function. The reason reads: model `<slug>` is not available in agy; available: `<list>`; edit `model` in `.agy-foreman.json`, or delete it to use the default, then retry.
- **`agy_act followup` (`src/jobs/actions.ts:48`).** Follow-ups start a new run with `config.project.model` and bypass `prepareStartJob`, so the same check runs in `handleAct` before the follow-up approval card and returns the same refusal. The check lives in `handleAct`, not `startFollowup`, to keep `startFollowup`'s return type, which `execute.ts` relies on. Quota auto-follow-ups (`execute.ts:231,248`) are not checked: they resume a run whose model already passed.
- **`agy_status` (`src/jobs/manager.ts:238-284`).** New field `model: { slug, available: true | false | "unknown", list? }`. It loads the repo config (status takes an optional repo, `src/server.ts:164`) and goes through `check()`, so it uses the cached listing and runs `agy models` only when the cache is empty or older than 10 minutes, or (for a model the cache does not list) at most once a minute. With no repo, or a config that fails to load, the field is omitted.
- **`doctor` (`src/cli.ts:198`).** It runs the binary from `AGY_PATH` (`loadRuntimeConfig(io.env).agyPath`) for both `--version` and `models`, matching jobs. It uses `ModelCatalog` with the resolved slug `modelFor(cfg.project.model, cfg.project.effort)` (currently the raw `cfg.project.model`, `cli.ts:455`). The "agy login" check gets two distinct messages: listing failed (not logged in or agy missing) and model missing from the list. The missing-model message names the config file through `CONFIG_FILE`, the same constant the `agy_start` refusal uses.

### 3. Text and docs

- `src/jobs/approver.ts:60,65`: "Gemini 3.8 Flash" becomes "Gemini 4 Hydrogen".
- `skills/gemini-delegation/references/models.md`: new model table with an `xhigh` row (deep debugging after `high` has failed). The "Flash only" and "other models out of scope" paragraphs are rewritten for Hydrogen.
- `skills/gemini-delegation/SKILL.md` lines 3, 8, 31 ("If Flash fails"), 59 and 91 (line 51 is only an `"effort": "high"` example and stays) (model slugs and effort list).
- `skills/gemini-delegation/references/routing.md` lines 3, 25 and 36, `prompting.md:3`, `known-issues.md:23` ("make Flash loop").
- `README.md` lines 5, 18, 67, 137 (config table effort values) and 163 ("Gemini 3.8 Flash only").
- `AGENTS.md` lines 7 and 20, and the `package.json` description.
- A `CHANGELOG.md` entry, if the file exists.
- `routing.md:19` quotes a measured "3.8M Gemini tokens" figure that is not a model name. It stays.
- `.agy-foreman.json` in the repo sets no model, and `package-lock.json` "3.8.4" is prettier. Neither changes.

### 4. Tests

Updates:

- `test/config.test.ts:51-53` asserts that `xhigh` is rejected. It flips to accepted, and `max` becomes the rejected value.
- `test/agy/run.test.ts`: add an `xhigh` suffix case, and a `-xhigh` base replaced by `-low` through `modelFor` and `buildArgs`.
- `test/jobs/approver.test.ts`, `test/skill.test.ts`, `test/tool-inputs.test.ts`, `test/cli.test.ts:140-158`. The doctor tests there feed `gemini-3.8-flash-high\tGemini 3.8 Flash (High)` and change with the shared parser.
- `test/fixtures/fake-agy.mjs` gets a `models` subcommand that prints the live format. Only `run.test` and `pipeline/runjob.test` use fake-agy and neither touches the catalog, so it serves one new catalog integration test that runs against it through `runCommand`.
- `test/live/agy.live.test.ts:10,17` uses `gemini-4-hydrogen-low`.
- Fixture-only model strings in `test/agy/stream.test.ts:9,82`, `test/jobs/incidents.test.ts:16`, `learning.test.ts:48` and `manager.test.ts:32` are inert. They stay as they are.
- `test/pipeline/gated-run.test.ts:57` is not inert: its envelope model comes from the default config, so it changes to `gemini-4-hydrogen-high` together with the default.

New, in `test/agy/models.test.ts`:

- model present: `ok: true`
- model absent: `ok: false` with the available slugs
- a miss against a cached listing younger than a minute answers from the cache; at a minute or older it refreshes the list once and then answers
- listing fails or is empty: `unknown`, and the next call retries
- a second call inside the TTL does not run `agy` again
- two checks made at the same time share one `agy models` run
- a failed refresh on a miss keeps the old listing, and another miss within a minute runs nothing
- the parser handles the live output order (high, xhigh, medium, low) and the `Fetching` line

New, elsewhere:

- `prepareStartJob` with an unavailable model returns `state: "refused"`, with no quota card, approval or worktree. The same holds for a dry run. A missing plan file or task is refused without running `agy models`.
- `agy_act followup` with an unavailable model returns the same refusal.
- `agy_status` reports the `model` field.
- `startShape.effort` accepts `xhigh` and rejects `max`, and agrees with `EFFORTS`.

## Error handling

| Case | Behaviour |
| --- | --- |
| Model not in `agy models` | `agy_start` and follow-up return `state: "refused"` with the reason above |
| `agy models` fails, times out or is unparseable | Treated as `unknown`, not cached, job proceeds and may still fail inside agy as it does today |
| Old `gemini-3.8-*` in config | Refused when the listing succeeds |
| Invalid effort (`max`) | Rejected by the zod enum with the allowed list |

## Risks

- The `agy models` output format is not documented. The parser relies only on a tab between slug and label.
- Quota consumption at `xhigh` is unknown. It is opt-in, and the skill documents it as a last resort after `high`.
