# Models: Gemini 4 Hydrogen

`agy-foreman` targets **Gemini 4 Hydrogen**, the model the Antigravity CLI offers on consumer plans (including Google AI Pro promotional and trial tiers). Check what your account offers with `agy models`; `agy_status` reports whether the configured model is in that list.

## Supported Model Configurations

The model slug is configured in `.agy-foreman.json` (default `gemini-4-hydrogen-high`). The `effort` picks the variant, so each effort maps to one slug:

| Setting                    | Effort           | Recommended Use                                                                                                 |
| -------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------- |
| `gemini-4-hydrogen-xhigh`  | `xhigh`          | Deep debugging after a `high` run has failed on the same task. Last resort: its quota use is not yet measured.  |
| `gemini-4-hydrogen-high`   | `high` (default) | Complex implementation against contract tests, multi-file feature additions, deep debugging with failing tests. |
| `gemini-4-hydrogen-medium` | `medium`         | Bulk mechanical edits, boilerplate creation, scaffolding, refactors with clear patterns, code summaries.        |
| `gemini-4-hydrogen-low`    | `low`            | Narrow read-only `explore` questions, codebase searches, schema inspection.                                     |

## Effort Settings

The `effort` parameter (`low`, `medium`, `high`, `xhigh`) in `agy_start` adjusts reasoning depth for the run:

- **`xhigh`**: Opt-in per job, never a default. Use it only after `high` has failed once on the same task.
- **`high`**: Default for `kind: "implement"`. Instructs Gemini to resolve issues thoroughly, trace execution paths across files, and avoid guessing missing repo facts.
- **`medium`**: Suitable for standard edits, migrations, and straightforward repetitive tasks.
- **`low`**: Fast responses for simple queries and focused read-only exploratory lookups.

agy's `--effort` flag also accepts `max`, but no `max` model variant exists, so agy-foreman rejects it.

## Unavailable Models

If agy does not list the configured model, `agy_start` and follow-ups return `state: "refused"` before any approval card, naming the available slugs. Edit `model` in `.agy-foreman.json`, or delete it to use the default, then retry. If `agy models` itself fails, the job runs as before.

## Out of Scope Models

Other models in the Antigravity CLI need Enterprise agreements or paid tiers, or draw on quota pools this project does not plan for. Anthropic and OpenAI models inside the Antigravity CLI are also out of scope; the orchestrator handles reasoning directly.
