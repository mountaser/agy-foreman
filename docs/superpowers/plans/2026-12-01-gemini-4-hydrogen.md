# Gemini 4 Hydrogen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Source: [docs/superpowers/specs/2026-12-01-gemini-4-hydrogen-design.md](../specs/2026-12-01-gemini-4-hydrogen-design.md).

**Goal:** Default to Gemini 4 Hydrogen, accept the `xhigh` effort, and refuse a job whose model agy does not list before any quota card, approval or worktree.

**Architecture:** `EFFORTS` in `src/config.ts` stays the single effort list; the zod tool schema is built from it. A new `ModelCatalog` in `src/agy/models.ts` runs `agy models`, parses it, caches a good listing for 10 minutes and answers `ok: true | false | "unknown"`. It is an optional `JobManagerDeps.models`, called from `prepareStartJob`, the `followup` action, `agy_status` and `doctor`. `unknown` (listing failed) always lets the job through.

**Tech Stack:** TypeScript ESM (`.js` import suffixes), Node >= 20, zod, vitest, Prettier.

## Global Constraints

- Model slugs listed by agy 1.5.21: `gemini-4-hydrogen-low`, `gemini-4-hydrogen-medium`, `gemini-4-hydrogen-high`, `gemini-4-hydrogen-xhigh`.
- `EFFORTS` = `["low", "medium", "high", "xhigh"]`. `max` stays rejected.
- Default `model` = `gemini-4-hydrogen-high`. Default `effort` stays `high`.
- The effort stays in the model name (`modelFor()`); never pass `--effort` to agy.
- `agy models` runs with a 10 s timeout (`10_000` ms) through `runCommand` (hidden window on Windows), using the same binary as jobs (`deps.pipelineDeps.agyCommand`, `AGY_PATH`).
- Successful listing cached 10 minutes (`MODELS_TTL_MS = 600_000`). A miss against a cached listing re-lists once, and only when that listing is at least a minute old (`MODELS_REFRESH_MS = 60_000`), so a bad model costs at most one `agy models` run a minute. A failed refresh keeps the old listing and restarts its age, so a broken agy is retried at most once a minute too. Checks made while a listing is running share it. Failed, timed-out or empty listings are not cached and count as `unknown`, which never blocks.
- The model check in `agy_start` runs after task resolution (cheap local refusals such as "plan file not found" stay first and cost no `agy models` run) and before `policy.check` (paused check and quota card), the token gate, any approval and any worktree.
- Refusal reason, verbatim: `model <slug> is not available in agy; available: <comma-separated list>; edit "model" in .agy-foreman.json, or delete it to use the default, then retry`
- Do not edit dated files under `docs/superpowers` other than this plan. `routing.md:19` ("3.8M Gemini tokens") stays.
- Fixture-only model strings in `test/agy/stream.test.ts`, `test/jobs/incidents.test.ts`, `test/jobs/learning.test.ts`, `test/jobs/manager.test.ts` (envelope) stay as they are. `test/pipeline/gated-run.test.ts:57` is not inert: its envelope model comes from the default config, so Task 1 updates it.
- Code style: 2-space indent, Prettier. Run `npx prettier --write <files>` on touched files before each commit. `npm run test:ci` (tsc + prettier check on `src test` + vitest) must pass after every task.

## File map

| File | Change |
| --- | --- |
| `src/config.ts` | `EFFORTS` gains `xhigh`; default model |
| `src/tool-inputs.ts` | effort enum built from `EFFORTS` |
| `src/agy/run.ts` | `modelFor` regex and comment |
| `src/agy/models.ts` | new: `parseModels`, `ModelCatalog`, `unavailableReason`, `refuseUnavailable` |
| `src/agy/index.ts` | re-export `ModelCatalog` |
| `src/jobs/manager.ts` | `JobManagerDeps.models?`, `status()` `model` field |
| `src/jobs/start.ts` | model check first; `loadConfig` moves up |
| `src/jobs/actions.ts` | model check in the `followup` action |
| `src/runtime.ts` | wire a `ModelCatalog` |
| `src/cli.ts` | `doctor` uses `ModelCatalog` and the resolved slug |
| `src/jobs/approver.ts` | card text |
| `test/fixtures/fake-agy.mjs` | `models` subcommand |
| skill, `README.md`, `AGENTS.md`, `package.json`, `CHANGELOG.md`, `test/live/agy.live.test.ts` | text |

---

### Task 1: `xhigh` effort and the Hydrogen default model

**Files:**

- Modify: `src/config.ts:5` and `src/config.ts:36`
- Modify: `src/tool-inputs.ts:1-2` (imports) and `src/tool-inputs.ts:37`
- Test: `test/config.test.ts:14`, `test/config.test.ts:51-54`, `test/config.test.ts:119`, `test/tool-inputs.test.ts`, `test/pipeline/gated-run.test.ts:57`

**Interfaces:**

- Produces: `EFFORTS: readonly ["low", "medium", "high", "xhigh"]`, `type Effort = "low" | "medium" | "high" | "xhigh"`; `startShape.effort` = `z.enum(EFFORTS).optional()`.

- [ ] **Step 1: Write the failing tests**

In `test/config.test.ts`, line 14 becomes:

```ts
    expect(c.model).toBe("gemini-4-hydrogen-high");
```

Replace the test at lines 51-54 with:

```ts
  it("accepts low, medium, high and xhigh, and rejects max", () => {
    expect(parseProjectConfig({ effort: "xhigh" }).effort).toBe("xhigh");
    expect(() => parseProjectConfig({ effort: "max" })).toThrow(ConfigError);
    expect(() => parseProjectConfig({ effort: "max" })).toThrow(/effort/);
  });
```

Line 119 becomes:

```ts
    expect(cfg.project.model).toBe("gemini-4-hydrogen-high");
```

In `test/tool-inputs.test.ts`, change the import block to also import `EFFORTS`:

```ts
import { EFFORTS } from "../src/config.js";
```

and add inside `describe("tool inputs", ...)`:

```ts
  it("takes the effort list from EFFORTS: xhigh is accepted, max is not", () => {
    const s = z.object(startShape);
    expect(s.parse({ kind: "explore", task: "t", effort: "xhigh" }).effort).toBe("xhigh");
    for (const effort of EFFORTS) {
      expect(s.parse({ kind: "explore", task: "t", effort }).effort).toBe(effort);
    }
    expect(() => s.parse({ kind: "explore", task: "t", effort: "max" })).toThrow();
  });
```

In `test/pipeline/gated-run.test.ts`, line 57 (inside `builds early-return envelopes with the same shared fields`) becomes:

```ts
        model: "gemini-4-hydrogen-high",
```

That test builds its spec with `parseProjectConfig(config)` and no `model` (line 23), and the envelope copies `spec.config.model` (`src/pipeline/gated-run.ts:203`), so it follows the new default.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run test/config.test.ts test/tool-inputs.test.ts test/pipeline/gated-run.test.ts`
Expected: FAIL. `applies defaults` expects `gemini-4-hydrogen-high`, received `gemini-3.8-flash-high`; `accepts low, medium, high and xhigh` throws `ConfigError`; the tool-inputs test throws a ZodError on `xhigh`; `builds early-return envelopes` expects `model: "gemini-4-hydrogen-high"`, received `gemini-3.8-flash-high`.

- [ ] **Step 3: Implement**

`src/config.ts:5`:

```ts
export const EFFORTS = ["low", "medium", "high", "xhigh"] as const;
```

`src/config.ts:36`:

```ts
    model: z.string().min(1).default("gemini-4-hydrogen-high"),
```

`src/tool-inputs.ts`, add after line 1 (`import { z } from "zod";`):

```ts
import { EFFORTS } from "./config.js";
```

`src/tool-inputs.ts:37`:

```ts
  effort: z.enum(EFFORTS).optional().describe("Effort level"),
```

- [ ] **Step 4: Run the tests and the type check**

Run: `npx vitest run test/config.test.ts test/tool-inputs.test.ts test/pipeline/gated-run.test.ts && npx tsc --noEmit`
Expected: all tests PASS, tsc prints nothing and exits 0.

- [ ] **Step 5: Run the full suite**

Run: `npm run test:ci`
Expected: exit 0. The only tests that read the default model are `test/config.test.ts:14,119` and `test/pipeline/gated-run.test.ts:57`, all updated in Step 1. The other `gemini-3.8-flash-high` strings in `test/` (stream, incidents, learning, manager envelopes, run.test requests) are literals the tests pass in themselves.

- [ ] **Step 6: Commit**

```bash
npx prettier --write src/config.ts src/tool-inputs.ts test/config.test.ts test/tool-inputs.test.ts test/pipeline/gated-run.test.ts
git add src/config.ts src/tool-inputs.ts test/config.test.ts test/tool-inputs.test.ts test/pipeline/gated-run.test.ts
git commit -m "feat: accept xhigh effort and default to gemini-4-hydrogen-high"
```

---

### Task 2: `modelFor` strips an `-xhigh` suffix

**Files:**

- Modify: `src/agy/run.ts:65-72`
- Test: `test/agy/run.test.ts` (after the test ending at line 68)

**Interfaces:**

- Consumes: `Effort` from Task 1.
- Produces: `modelFor(model: string, effort: Effort | undefined): string` (unchanged signature), now strips `-(low|medium|high|xhigh)$`.

- [ ] **Step 1: Write the failing test**

Add to `describe("buildArgs", ...)` in `test/agy/run.test.ts`, after the `selects the effort through the model name` test:

```ts
  it("handles the xhigh tier and replaces a stale -xhigh suffix", () => {
    expect(modelFor("gemini-4-hydrogen-high", "xhigh")).toBe("gemini-4-hydrogen-xhigh");
    expect(modelFor("gemini-4-hydrogen-xhigh", "low")).toBe("gemini-4-hydrogen-low");
    expect(modelFor("gemini-4-hydrogen-xhigh", undefined)).toBe("gemini-4-hydrogen-xhigh");
    const a = buildArgs(req("success", { model: "gemini-4-hydrogen-xhigh", effort: "low" }), "l");
    expect(a[a.indexOf("--model") + 1]).toBe("gemini-4-hydrogen-low");
  });
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/agy/run.test.ts -t "xhigh"`
Expected: FAIL: expected `gemini-4-hydrogen-xhigh-low` to be `gemini-4-hydrogen-low`.

- [ ] **Step 3: Implement**

Replace `src/agy/run.ts:65-72` with:

```ts
/**
 * agy encodes the effort in the model name (gemini-4-hydrogen-low/-medium/-high/-xhigh) and
 * rejects a separate --effort next to it, so the effort selects the model variant instead.
 */
export function modelFor(model: string, effort: Effort | undefined): string {
  if (!effort) return model;
  return `${model.replace(/-(low|medium|high|xhigh)$/, "")}-${effort}`;
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run test/agy/run.test.ts`
Expected: PASS (the existing `gemini-3.8-flash` cases still pass).

- [ ] **Step 5: Commit**

```bash
npx prettier --write src/agy/run.ts test/agy/run.test.ts
git add src/agy/run.ts test/agy/run.test.ts
git commit -m "fix: modelFor replaces an -xhigh suffix instead of appending to it"
```

---

### Task 3: `ModelCatalog` lists, caches and checks agy models

**Files:**

- Create: `src/agy/models.ts`
- Modify: `src/agy/index.ts` (add an export)
- Test: `test/agy/models.test.ts` (new)

**Interfaces:**

- Consumes: `modelFor` (Task 2), `Effort`, `CONFIG_FILE` from `src/config.ts`, `ExecResult` from `src/pipeline/exec.ts`.
- Produces (later tasks use these exact names):

```ts
export const MODELS_TIMEOUT_MS = 10_000;
export const MODELS_TTL_MS = 600_000;
export const MODELS_REFRESH_MS = 60_000;
export type ModelRunner = (argv: string[], timeoutMs: number) => Promise<ExecResult>;
export type ModelCheck =
  | { ok: true; slug: string }
  | { ok: false; slug: string; available: string[] }
  | { ok: "unknown"; slug: string };
export function parseModels(stdout: string): string[];
export class ModelCatalog {
  constructor(o: {
    agy: { command: string; prefixArgs?: string[] };
    run: ModelRunner;
    now?: () => number;
  });
  check(model: string, effort: Effort | undefined): Promise<ModelCheck>;
}
export function unavailableReason(c: { slug: string; available: string[] }): string;
export function refuseUnavailable(
  catalog: ModelCatalog | undefined,
  model: string,
  effort: Effort | undefined,
): Promise<{ state: "refused"; reason: string } | undefined>;
```

- [ ] **Step 1: Write the failing tests**

Create `test/agy/models.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import type { ExecResult } from "../../src/pipeline/exec.js";
import {
  ModelCatalog,
  parseModels,
  refuseUnavailable,
  type ModelRunner,
} from "../../src/agy/models.js";

// Captured from agy 1.5.21: a status line, then <slug><TAB><label> in no fixed order.
const LIVE = [
  "Fetching available models...",
  "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
  "gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)",
  "gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)",
  "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
  "",
].join("\n");
const ALL = [
  "gemini-4-hydrogen-high",
  "gemini-4-hydrogen-xhigh",
  "gemini-4-hydrogen-medium",
  "gemini-4-hydrogen-low",
];
const ok = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: "", timedOut: false });
const authFail: ExecResult = { code: 1, stdout: "", stderr: "auth required", timedOut: false };

/** Returns results in order; the last one repeats. */
function catalog(results: (ExecResult | Error)[]) {
  const calls: { argv: string[]; timeoutMs: number }[] = [];
  let t = 0;
  const run: ModelRunner = async (argv, timeoutMs) => {
    calls.push({ argv, timeoutMs });
    const r = results.length > 1 ? results.shift()! : results[0];
    if (r instanceof Error) throw r;
    return r;
  };
  const c = new ModelCatalog({ agy: { command: "agy", prefixArgs: ["--pre"] }, run, now: () => t });
  return { c, calls, advance: (ms: number) => (t += ms) };
}

describe("parseModels", () => {
  it("reads every slug of the live output and skips the Fetching line", () => {
    expect(parseModels(LIVE)).toEqual(ALL);
  });
  it("splits on the first tab, trims the slug, and handles CRLF and empty slugs", () => {
    expect(parseModels("  a-1 \tLabel\twith tab\r\nno tab here\r\n\tno slug\r\n")).toEqual(["a-1"]);
  });
});

describe("ModelCatalog", () => {
  it("answers ok for a listed model, running agy models with a 10 s timeout", async () => {
    const { c, calls } = catalog([ok(LIVE)]);
    expect(await c.check("gemini-4-hydrogen-high", "high")).toEqual({
      ok: true,
      slug: "gemini-4-hydrogen-high",
    });
    expect(calls).toEqual([{ argv: ["agy", "--pre", "models"], timeoutMs: 10_000 }]);
  });

  it("checks the slug resolved with the effort", async () => {
    const { c } = catalog([ok(LIVE)]);
    expect(await c.check("gemini-4-hydrogen-high", "xhigh")).toEqual({
      ok: true,
      slug: "gemini-4-hydrogen-xhigh",
    });
  });

  it("answers not ok with the available slugs for an unlisted model", async () => {
    const { c, calls } = catalog([ok(LIVE)]);
    expect(await c.check("gemini-3.8-flash-high", "high")).toEqual({
      ok: false,
      slug: "gemini-3.8-flash-high",
      available: ALL,
    });
    expect(calls).toHaveLength(1);
  });

  it("does not run agy again inside the 10 minute cache, and does after it", async () => {
    const { c, calls, advance } = catalog([ok(LIVE)]);
    await c.check("gemini-4-hydrogen-high", "high");
    advance(599_999);
    await c.check("gemini-4-hydrogen-low", "low");
    expect(calls).toHaveLength(1);
    advance(1);
    await c.check("gemini-4-hydrogen-low", "low");
    expect(calls).toHaveLength(2);
  });

  it("re-lists on a miss only when the cached listing is at least a minute old", async () => {
    const onlyHigh = ok("Fetching available models...\ngemini-4-hydrogen-high\tHigh\n");
    const { c, calls, advance } = catalog([onlyHigh, ok(LIVE)]);
    expect((await c.check("gemini-4-hydrogen-high", "high")).ok).toBe(true);
    advance(59_999);
    expect(await c.check("gemini-4-hydrogen-high", "xhigh")).toEqual({
      ok: false,
      slug: "gemini-4-hydrogen-xhigh",
      available: ["gemini-4-hydrogen-high"],
    });
    expect(calls).toHaveLength(1);
    advance(1);
    expect((await c.check("gemini-4-hydrogen-high", "xhigh")).ok).toBe(true);
    expect(calls).toHaveLength(2);
    // The refreshed listing is new again, so this miss does not run agy a third time.
    expect(await c.check("gemini-5", undefined)).toEqual({
      ok: false,
      slug: "gemini-5",
      available: ALL,
    });
    expect(calls).toHaveLength(2);
  });

  it("keeps the old listing when a refresh fails, and waits a minute before the next try", async () => {
    const onlyHigh = ok("Fetching available models...\ngemini-4-hydrogen-high\tHigh\n");
    const { c, calls, advance } = catalog([onlyHigh, authFail, ok(LIVE)]);
    expect((await c.check("gemini-4-hydrogen-high", "high")).ok).toBe(true);
    advance(60_000);
    expect(await c.check("gemini-4-hydrogen-high", "xhigh")).toEqual({
      ok: false,
      slug: "gemini-4-hydrogen-xhigh",
      available: ["gemini-4-hydrogen-high"],
    });
    expect(calls).toHaveLength(2);
    advance(59_999);
    expect((await c.check("gemini-4-hydrogen-high", "xhigh")).ok).toBe(false);
    expect(calls).toHaveLength(2);
    advance(1);
    expect((await c.check("gemini-4-hydrogen-high", "xhigh")).ok).toBe(true);
    expect(calls).toHaveLength(3);
  });

  it("shares one agy models run between checks made at the same time", async () => {
    const { c, calls } = catalog([ok(LIVE)]);
    const [a, b] = await Promise.all([
      c.check("gemini-4-hydrogen-high", "high"),
      c.check("gemini-4-hydrogen-low", "low"),
    ]);
    expect([a.ok, b.ok]).toEqual([true, true]);
    expect(calls).toHaveLength(1);
  });

  it("answers unknown when the listing fails, is empty, times out or throws, and retries next time", async () => {
    for (const bad of [
      authFail,
      ok("Fetching available models...\n"),
      { code: null, stdout: "", stderr: "", timedOut: true },
      new Error("spawn agy ENOENT"),
    ]) {
      const { c, calls } = catalog([bad, ok(LIVE)]);
      expect(await c.check("gemini-4-hydrogen-high", "high")).toEqual({
        ok: "unknown",
        slug: "gemini-4-hydrogen-high",
      });
      expect((await c.check("gemini-4-hydrogen-high", "high")).ok).toBe(true);
      expect(calls).toHaveLength(2);
    }
  });
});

describe("refuseUnavailable", () => {
  it("refuses only a model agy does not list, naming the list and the config file", async () => {
    expect(await refuseUnavailable(undefined, "gemini-3.8-flash-high", "high")).toBeUndefined();
    expect(
      await refuseUnavailable(catalog([ok(LIVE)]).c, "gemini-4-hydrogen-high", "low"),
    ).toBeUndefined();
    expect(
      await refuseUnavailable(catalog([authFail]).c, "gemini-3.8-flash-high", "high"),
    ).toBeUndefined();
    expect(await refuseUnavailable(catalog([ok(LIVE)]).c, "gemini-3.8-flash-high", "high")).toEqual({
      state: "refused",
      reason:
        'model gemini-3.8-flash-high is not available in agy; available: gemini-4-hydrogen-high, gemini-4-hydrogen-xhigh, gemini-4-hydrogen-medium, gemini-4-hydrogen-low; edit "model" in .agy-foreman.json, or delete it to use the default, then retry',
    });
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run test/agy/models.test.ts`
Expected: FAIL: `Failed to load url ../../src/agy/models.js` (module does not exist).

- [ ] **Step 3: Implement**

Create `src/agy/models.ts`:

```ts
// Which models agy offers right now, so a job with a model agy dropped is refused before it costs
// an approval or a worktree. A listing that fails never blocks: the job then runs as before.
import { CONFIG_FILE, type Effort } from "../config.js";
import type { ExecResult } from "../pipeline/exec.js";
import { modelFor } from "./run.js";

export const MODELS_TIMEOUT_MS = 10_000;
export const MODELS_TTL_MS = 600_000;
/** A miss re-lists only when the cached listing is at least this old. */
export const MODELS_REFRESH_MS = 60_000;

export type ModelRunner = (argv: string[], timeoutMs: number) => Promise<ExecResult>;

export type ModelCheck =
  | { ok: true; slug: string }
  | { ok: false; slug: string; available: string[] }
  | { ok: "unknown"; slug: string };

/** `agy models` prints a status line, then `<slug><TAB><label>` lines. Lines without a tab are skipped. */
export function parseModels(stdout: string): string[] {
  const slugs: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const slug = line.slice(0, tab).trim();
    if (slug) slugs.push(slug);
  }
  return slugs;
}

export class ModelCatalog {
  private cached?: { slugs: string[]; at: number };
  /** The listing now running; checks that arrive meanwhile wait for it instead of starting another. */
  private pending?: Promise<string[] | undefined>;
  private now: () => number;

  constructor(
    private o: {
      agy: { command: string; prefixArgs?: string[] };
      run: ModelRunner;
      now?: () => number;
    },
  ) {
    this.now = o.now ?? Date.now;
  }

  /** Resolves the effort variant and looks it up. A miss against a cached listing that is at least
   *  MODELS_REFRESH_MS old re-lists once, so an agy upgrade during a long session does not cause a
   *  false refusal, and a bad model costs at most one `agy models` run a minute. */
  async check(model: string, effort: Effort | undefined): Promise<ModelCheck> {
    const slug = modelFor(model, effort);
    const cachedAt = this.fresh() ? this.cached!.at : undefined;
    let slugs = await this.list(false);
    if (
      slugs &&
      !slugs.includes(slug) &&
      cachedAt !== undefined &&
      this.now() - cachedAt >= MODELS_REFRESH_MS
    ) {
      const refreshed = await this.list(true);
      if (refreshed) slugs = refreshed;
      // A failed refresh keeps the old listing and restarts its age, so a broken agy is tried
      // again only after another MODELS_REFRESH_MS, not on every check.
      else if (this.cached) this.cached.at = this.now();
    }
    if (!slugs) return { ok: "unknown", slug };
    return slugs.includes(slug) ? { ok: true, slug } : { ok: false, slug, available: slugs };
  }

  private fresh(): string[] | undefined {
    if (!this.cached) return undefined;
    return this.now() - this.cached.at < MODELS_TTL_MS ? this.cached.slugs : undefined;
  }

  /** The cached listing, or a new one; concurrent callers share one running listing. */
  private async list(force: boolean): Promise<string[] | undefined> {
    if (!force) {
      const hit = this.fresh();
      if (hit) return hit;
    }
    this.pending ??= this.fetch().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  /** Undefined when agy fails, times out or lists nothing; such a result is not cached. */
  private async fetch(): Promise<string[] | undefined> {
    let res: ExecResult;
    try {
      res = await this.o.run(
        [this.o.agy.command, ...(this.o.agy.prefixArgs ?? []), "models"],
        MODELS_TIMEOUT_MS,
      );
    } catch {
      return undefined;
    }
    if (res.code !== 0 || res.timedOut) return undefined;
    const slugs = parseModels(res.stdout);
    if (slugs.length === 0) return undefined;
    this.cached = { slugs, at: this.now() };
    return slugs;
  }
}

export function unavailableReason(c: { slug: string; available: string[] }): string {
  return `model ${c.slug} is not available in agy; available: ${c.available.join(", ")}; edit "model" in ${CONFIG_FILE}, or delete it to use the default, then retry`;
}

/** The refusal for a model agy does not list; undefined when it is listed, unknown, or there is no catalog. */
export async function refuseUnavailable(
  catalog: ModelCatalog | undefined,
  model: string,
  effort: Effort | undefined,
): Promise<{ state: "refused"; reason: string } | undefined> {
  if (!catalog) return undefined;
  const c = await catalog.check(model, effort);
  return c.ok === false ? { state: "refused", reason: unavailableReason(c) } : undefined;
}
```

Append to `src/agy/index.ts`:

```ts
export { ModelCatalog, parseModels, type ModelCheck, type ModelRunner } from "./models.js";
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run test/agy/models.test.ts && npx tsc --noEmit`
Expected: 11 tests PASS (2 `parseModels`, 8 `ModelCatalog`, 1 `refuseUnavailable`); tsc exits 0.

- [ ] **Step 5: Commit**

```bash
npx prettier --write src/agy/models.ts src/agy/index.ts test/agy/models.test.ts
git add src/agy/models.ts src/agy/index.ts test/agy/models.test.ts
git commit -m "feat: ModelCatalog checks the configured model against agy models"
```

---

### Task 4: `agy_start` refuses an unavailable model before the policy check

**Files:**

- Modify: `src/jobs/manager.ts` (imports, `JobManagerDeps` at lines 87-100)
- Modify: `src/jobs/start.ts` (imports at lines 1-19; move the policy check at lines 39-46 to after task resolution at line 109; remove the `loadConfig` at line 119)
- Modify: `src/runtime.ts` (imports, `deps` at lines 64-98)
- Test: `test/jobs/manager.test.ts` (new `describe("model availability")` at the end of the file)

**Interfaces:**

- Consumes: `ModelCatalog`, `refuseUnavailable` (Task 3).
- Produces: `JobManagerDeps.models?: ModelCatalog`. Tasks 5 and 6 add `it` blocks to the `describe("model availability")` block made here and reuse its `LIVE` and `withModels`.

- [ ] **Step 1: Write the failing tests**

In `test/jobs/manager.test.ts`, change line 2 to:

```ts
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
```

add after the `FakeApprover` import:

```ts
import { ModelCatalog } from "../../src/agy/models.js";
```

and append at the end of the file:

```ts
describe("model availability", () => {
  const LIVE =
    "Fetching available models...\n" +
    "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\n" +
    "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n";
  /** A manager over the same deps as `base`, with a catalog whose `agy models` prints `stdout()`. */
  function withModels(base: ReturnType<typeof setup>, stdout: () => string, code = 0) {
    const models = new ModelCatalog({
      agy: { command: "agy" },
      run: async () => ({ code, stdout: stdout(), stderr: "", timedOut: false }),
    });
    return new JobManager({ ...base.deps, models });
  }

  it("refuses an unavailable model before the quota card, any approval or record", async () => {
    const approver = new FakeApprover({ quota: "retry" });
    const base = setup({ approver, config: { model: "gemini-3.8-flash-high" } });
    await base.deps.flags.update((f) => {
      f.cooldownUntil = "2026-10-17T13:00:00.000Z";
    });
    const m = withModels(base, () => LIVE);
    const r = await m.start({ repoRoot: base.repo, kind: "implement", task: "Fix", estimate: EST });
    expect(r).toEqual({
      state: "refused",
      reason:
        'model gemini-3.8-flash-high is not available in agy; available: gemini-4-hydrogen-high, gemini-4-hydrogen-low; edit "model" in .agy-foreman.json, or delete it to use the default, then retry',
    });
    expect(approver.calls).toEqual([]);
    expect(await base.deps.store.list()).toEqual([]);
  });

  it("refuses a dry run too, before its red-check worktree", async () => {
    const base = setup({ config: { model: "gemini-3.8-flash-high" } });
    const m = withModels(base, () => LIVE);
    const r = await m.start({
      repoRoot: base.repo,
      kind: "implement",
      task: "Do it",
      dryRun: true,
      contractTests: [{ path: "t.test.js", content: "throw new Error('red')" }],
    });
    expect(r.state).toBe("refused");
    expect(readdirSync(base.deps.pipelineDeps.worktreeRoot)).toEqual([]);
  });

  it("checks the per-job effort variant", async () => {
    const base = setup();
    const m = withModels(base, () => LIVE);
    expect(
      await m.start({ repoRoot: base.repo, kind: "explore", task: "look", effort: "xhigh" }),
    ).toMatchObject({
      state: "refused",
      reason: expect.stringContaining("model gemini-4-hydrogen-xhigh is not available"),
    });
    const r = await m.start({ repoRoot: base.repo, kind: "explore", task: "look", effort: "low" });
    expect(r.state).toBe("running");
    await m.idle();
  });

  it("lets the job through when agy models fails", async () => {
    const base = setup({ config: { model: "gemini-3.8-flash-high" } });
    const m = withModels(base, () => "", 1);
    const r = await m.start({ repoRoot: base.repo, kind: "explore", task: "look" });
    expect(r.state).toBe("running");
    await m.idle();
  });

  it("refuses bad input before it runs agy models", async () => {
    const base = setup();
    let runs = 0;
    const models = new ModelCatalog({
      agy: { command: "agy" },
      run: async () => {
        runs++;
        return { code: 0, stdout: LIVE, stderr: "", timedOut: false };
      },
    });
    const m = new JobManager({ ...base.deps, models });
    expect(
      await m.start({
        repoRoot: base.repo,
        kind: "implement",
        plan: { file: "missing.md", step: 1 },
        estimate: EST,
      }),
    ).toEqual({ state: "refused", reason: "plan file not found: missing.md" });
    expect(await m.start({ repoRoot: base.repo, kind: "implement", estimate: EST })).toEqual({
      state: "refused",
      reason: "task is required when plan is not specified",
    });
    expect(runs).toBe(0);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run test/jobs/manager.test.ts -t "model availability"`
Expected: FAIL on three tests. The first test gets `state: "running"`: the quota card answers `retry`, which clears the cooldown, and a task card follows, so `approver.calls` holds a quota and a task call. The dry-run test gets `dry_run`. The effort test gets `running` for `xhigh`. "lets the job through" and "refuses bad input before it runs agy models" pass already; they guard the order.

- [ ] **Step 3: Add the dep**

In `src/jobs/manager.ts`, add to the imports:

```ts
import type { ModelCatalog } from "../agy/models.js";
```

and add to `JobManagerDeps`, after `infraRetryDelayMs?: number;`:

```ts
  /** Checks the model against `agy models` before a job costs anything. Absent: no check. */
  models?: ModelCatalog;
```

- [ ] **Step 4: Check the model after task resolution, before the policy check**

New order in `prepareStartJob`: resolve the task (cheap, local refusals), load the config, check the model, then `policy.check` (paused check and quota card), lessons, token gate, dry run, approval. `loadConfig` throws `ConfigError` exactly as before; it only runs earlier, so a broken `.agy-foreman.json` now surfaces before a paused or cooling-down delegation does, and after a missing plan file or task. No new catch is added.

In `src/jobs/start.ts`, add to the imports:

```ts
import { refuseUnavailable } from "../agy/models.js";
```

Delete the policy-check block at lines 39-46:

```ts
  // 1-2. Policy check
  const check = await policy.check(i.repoRoot);
  if (!check.ok) {
    return {
      type: "result",
      result: check.result,
    };
  }
```

and renumber the next comment, `  // 3. Resolve the task` (line 48), to `  // 1. Resolve the task`.

Then insert, directly before `  const lessonTags = tagsFor({ files: planFiles, kind: i.kind });` (line 111, right after the `else` branch that ends task resolution):

```ts
  // 2. Model check, before the quota card, any approval or worktree (dry runs included).
  const config = deps.loadConfig(i.repoRoot);
  const unavailable = await refuseUnavailable(
    deps.models,
    config.project.model,
    i.effort ?? config.project.effort,
  );
  if (unavailable) return { type: "result", result: unavailable };

  // 3. Policy check (paused, cooldown quota card)
  const check = await policy.check(i.repoRoot);
  if (!check.ok) {
    return {
      type: "result",
      result: check.result,
    };
  }

```

Finally delete the original `  const config = deps.loadConfig(i.repoRoot);` (line 119, right after `  // 4. Token gate (implement only, skipped on dry run)`), leaving that comment and the `// The pipeline refuses such a job...` comment in place.

- [ ] **Step 5: Wire it in the runtime**

In `src/runtime.ts`, add to the imports:

```ts
import { ModelCatalog } from "./agy/models.js";
import { runCommand } from "./pipeline/exec.js";
```

and in the `deps` object, replace this unique pair of lines (lines 80-81; `now: () => new Date(),` alone also appears at lines 45 and 78):

```ts
    loadConfig: (repoRoot: string) => loadConfig({ repoRoot, env: o.env }),
    now: () => new Date(),
```

with:

```ts
    loadConfig: (repoRoot: string) => loadConfig({ repoRoot, env: o.env }),
    now: () => new Date(),
    models: new ModelCatalog({
      agy: { command: runtimeCfg.agyPath },
      run: (argv, timeoutMs) => runCommand(argv, { cwd: o.cwd, env: o.env, timeoutMs }),
    }),
```

- [ ] **Step 6: Run the tests**

Run: `npx vitest run test/jobs/manager.test.ts && npx tsc --noEmit`
Expected: all manager tests PASS (existing ones build deps without `models` and skip the check); tsc exits 0.

- [ ] **Step 7: Run the full suite and commit**

Run: `npm run test:ci`
Expected: exit 0.

```bash
npx prettier --write src/jobs/manager.ts src/jobs/start.ts src/runtime.ts test/jobs/manager.test.ts
git add src/jobs/manager.ts src/jobs/start.ts src/runtime.ts test/jobs/manager.test.ts
git commit -m "feat: agy_start refuses a model agy does not list before any card or worktree"
```

---

### Task 5: Follow-ups run the same check

**Files:**

- Modify: `src/jobs/actions.ts` (imports at lines 1-12, `followup` branch at lines 115-127)
- Test: `test/jobs/manager.test.ts` (inside `describe("model availability")` from Task 4)

**Interfaces:**

- Consumes: `refuseUnavailable` (Task 3), `JobManagerDeps.models` (Task 4).
- Produces: `agy_act followup` returns `{ state: "refused", reason }` for an unavailable model. `startFollowup` is unchanged, so quota auto-follow-ups (`src/jobs/execute.ts:231,248`) are not checked.

- [ ] **Step 1: Write the failing test**

Add inside `describe("model availability", ...)`:

```ts
  it("refuses a follow-up whose model left agy, before its card", async () => {
    const base = setup({ result: (s) => envelope(s, "failed") });
    const m = withModels(base, () => LIVE);
    const r = await m.start({ repoRoot: base.repo, kind: "implement", task: "build", estimate: EST });
    await m.idle();
    // A second manager over the same store, with its own catalog: `m`'s catalog still holds the
    // cached LIVE listing (which has -high), so only a fresh catalog sees agy without -high.
    const m2 = withModels(
      base,
      () => "Fetching available models...\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n",
    );
    const f = await m2.act({
      action: "followup",
      jobId: (r as { jobId: string }).jobId,
      feedback: "again",
    });
    expect(f).toMatchObject({
      state: "refused",
      reason: expect.stringContaining("model gemini-4-hydrogen-high is not available"),
    });
    expect(base.approver.calls.filter((c) => c.kind === "task")).toHaveLength(1);
    expect(base.specs).toHaveLength(1);
  });
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/jobs/manager.test.ts -t "follow-up whose model"`
Expected: FAIL: the follow-up returns `{ state: "running", jobId: "t-..." }`.

- [ ] **Step 3: Implement**

In `src/jobs/actions.ts`, add to the imports:

```ts
import { refuseUnavailable } from "../agy/models.js";
```

In `handleAct`, replace `    return await startFollowup(ctx, parent, i.feedback, false);` (line 126) with:

```ts
    const config = ctx.deps.loadConfig(parent.repoRoot);
    const unavailable = await refuseUnavailable(
      ctx.deps.models,
      config.project.model,
      config.project.effort,
    );
    if (unavailable) return unavailable;
    return await startFollowup(ctx, parent, i.feedback, false);
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run test/jobs/manager.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
npx prettier --write src/jobs/actions.ts test/jobs/manager.test.ts
git add src/jobs/actions.ts test/jobs/manager.test.ts
git commit -m "feat: follow-ups refuse a model agy does not list before the card"
```

---

### Task 6: `agy_status` reports the model

**Files:**

- Modify: `src/jobs/manager.ts` (imports; `status()` at lines 238-284)
- Test: `test/jobs/manager.test.ts` (inside `describe("model availability")`)

**Interfaces:**

- Consumes: `ModelCatalog.check` (Task 3), `modelFor` (Task 2).
- Produces: `status(repoRoot)` result gains `model: { slug: string; available: true | false | "unknown"; list?: string[] }`. It is omitted when no repo is given or the repo config does not load.

- [ ] **Step 1: Write the failing test**

Add inside `describe("model availability", ...)`:

```ts
  it("agy_status reports the resolved model and whether agy lists it", async () => {
    const base = setup();
    const m = withModels(base, () => LIVE);
    expect((await m.status(base.repo)).model).toEqual({
      slug: "gemini-4-hydrogen-high",
      available: true,
    });
    const bad = withModels(setup({ config: { model: "gemini-3.8-flash-high" } }), () => LIVE);
    expect((await bad.status(base.repo)).model).toEqual({
      slug: "gemini-3.8-flash-high",
      available: false,
      list: ["gemini-4-hydrogen-high", "gemini-4-hydrogen-low"],
    });
    expect((await base.m.status(base.repo)).model).toEqual({
      slug: "gemini-4-hydrogen-high",
      available: "unknown",
    });
    expect((await m.status()).model).toBeUndefined();
  });
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/jobs/manager.test.ts -t "agy_status reports"`
Expected: FAIL: expected `undefined` to equal `{ slug: "gemini-4-hydrogen-high", available: true }`.

- [ ] **Step 3: Implement**

In `src/jobs/manager.ts`, add to the imports:

```ts
import { modelFor } from "../agy/run.js";
```

In `status()`, insert directly before this unique pair of lines (lines 275-276; `    return {` alone also appears at lines 133 and 152):

```ts
    return {
      delegation,
```

the block:

```ts
    let model: { slug: string; available: true | false | "unknown"; list?: string[] } | undefined;
    if (repoRoot) {
      try {
        const p = this.deps.loadConfig(repoRoot).project;
        const c = this.deps.models
          ? await this.deps.models.check(p.model, p.effort)
          : { ok: "unknown" as const, slug: modelFor(p.model, p.effort) };
        model = { slug: c.slug, available: c.ok, ...(c.ok === false ? { list: c.available } : {}) };
      } catch {
        model = undefined;
      }
    }
```

Then, in that same returned object, replace its last two lines:

```ts
      lessons,
    };
```

with:

```ts
      lessons,
      ...(model ? { model } : {}),
    };
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run test/jobs/manager.test.ts test/jobs/learning.test.ts && npx tsc --noEmit`
Expected: PASS; tsc exits 0.

- [ ] **Step 5: Commit**

```bash
npx prettier --write src/jobs/manager.ts test/jobs/manager.test.ts
git add src/jobs/manager.ts test/jobs/manager.test.ts
git commit -m "feat: agy_status reports whether agy lists the configured model"
```

---

### Task 7: `doctor` checks the resolved slug with `ModelCatalog`

**Files:**

- Modify: `src/cli.ts` (imports; `doctor` at lines 161-210; `doctor` call at lines 451-457)
- Test: `test/cli.test.ts:135-168`

**Interfaces:**

- Consumes: `ModelCatalog` (Task 3), `Effort`.
- Produces: `doctor(d: { run: (argv: string[], timeoutMs?: number) => Promise<ExecResult>; model: string; effort?: Effort; agyPath?: string; nodeVersion: string }): Promise<DoctorCheck[]>`. `agyPath` defaults to `"agy"`; the CLI passes `loadRuntimeConfig(io.env).agyPath` (`AGY_PATH`), so `doctor` runs the same binary as jobs for both `--version` and `models`. The check is still named `agy login`.

- [ ] **Step 1: Write the failing tests**

In `test/cli.test.ts`, inside `describe("doctor", ...)` after the `ok` helper (line 136), add:

```ts
  const LIVE =
    "Fetching available models...\n" +
    "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\n" +
    "gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)\n" +
    "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n";
```

In the `passes when everything is present` test, change `model: "gemini-3.8-flash-high",` to `model: "gemini-4-hydrogen-high",` and `ok("gemini-3.8-flash-high\tGemini 3.8 Flash (High)")` to `ok(LIVE)`. In the `flags old node...` test, change `model: "gemini-3.8-flash-high",` to `model: "gemini-4-hydrogen-high",`. Then add:

```ts
  it("checks the effort variant and tells a missing model from a failed login", async () => {
    const run = async (argv: string[]) =>
      argv[0] === "git"
        ? ok("git version 2.54.0.windows.1")
        : argv[1] === "models"
          ? ok(LIVE)
          : ok("1.5.21");
    const missing = await doctor({
      nodeVersion: "v22.1.0",
      model: "gemini-3.8-flash-high",
      effort: "high",
      run,
    });
    const d = missing.find((c) => c.name === "agy login")!;
    expect(d.ok).toBe(false);
    expect(d.detail).toContain("gemini-3.8-flash-high");
    expect(d.detail).toContain("gemini-4-hydrogen-low");
    expect(d.detail).toContain('edit "model" in .agy-foreman.json');
    expect(d.detail).not.toMatch(/log in/);
    const xh = await doctor({
      nodeVersion: "v22.1.0",
      model: "gemini-4-hydrogen-high",
      effort: "xhigh",
      run,
    });
    expect(xh.find((c) => c.name === "agy login")).toEqual({
      name: "agy login",
      ok: true,
      detail: "logged in (model gemini-4-hydrogen-xhigh available)",
    });
  });

  it("runs the configured agy binary for --version and models", async () => {
    const seen: string[] = [];
    await doctor({
      nodeVersion: "v22.1.0",
      model: "gemini-4-hydrogen-high",
      effort: "high",
      agyPath: "/opt/agy/bin/agy",
      run: async (argv: string[]) => {
        if (argv[0] !== "git") seen.push(argv[0]);
        return argv[0] === "git" ? ok("git version 2.54.0.windows.1") : ok(LIVE);
      },
    });
    expect(seen).toEqual(["/opt/agy/bin/agy", "/opt/agy/bin/agy"]);
  });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run test/cli.test.ts -t "doctor"`
Expected: FAIL on both new tests. `checks the effort variant...`: the detail says `... run \`agy\` once interactively to log in`, and the xhigh case reports `gemini-4-hydrogen-high`. `runs the configured agy binary...`: `seen` is `["agy", "agy"]`, not `["/opt/agy/bin/agy", "/opt/agy/bin/agy"]`. The two existing doctor tests pass.

- [ ] **Step 3: Implement**

In `src/cli.ts`, change the config import (line 6) to:

```ts
import { CONFIG_FILE, loadConfig, loadRuntimeConfig, type Effort } from "./config.js";
```

and add:

```ts
import { ModelCatalog } from "./agy/models.js";
```

Change the `doctor` parameter type (lines 161-165) to:

```ts
export async function doctor(d: {
  run: (argv: string[], timeoutMs?: number) => Promise<ExecResult>;
  model: string;
  effort?: Effort;
  agyPath?: string;
  nodeVersion: string;
}): Promise<DoctorCheck[]> {
  const agy = d.agyPath ?? "agy";
```

In check 2 (line 182), change `d.run(["agy", "--version"])` to `d.run([agy, "--version"])`.

Replace the block from `  // 3. agy login (agy models exits 0 and output contains model)` through the end of the `try { ... } catch (e) { ... }` that sets `loginDetail`, up to and including the closing `}` of the `catch` (lines 194-207; line 208 is `  checks.push({`), with:

```ts
  // 3. agy login: agy models lists the configured model at the configured effort
  let loginOk = false;
  let loginDetail = "";
  const c = await new ModelCatalog({
    agy: { command: agy },
    run: (argv, timeoutMs) => d.run(argv, timeoutMs),
  }).check(d.model, d.effort);
  if (c.ok === true) {
    loginOk = true;
    loginDetail = `logged in (model ${c.slug} available)`;
  } else if (c.ok === false) {
    loginDetail = `model ${c.slug} is not in \`agy models\` (available: ${c.available.join(", ")}); edit "model" in ${CONFIG_FILE}, or delete it to use the default`;
  } else {
    loginDetail = "`agy models` failed or timed out; run `agy` once interactively to log in";
  }
```

Keep the following `checks.push({ name: "agy login", ok: loginOk, detail: loginDetail });` unchanged.

In the `doctor` command (lines 453-457), replace the call with:

```ts
    const checks = await doctor({
      nodeVersion: process.version,
      model: cfg.project.model,
      effort: cfg.project.effort,
      agyPath: loadRuntimeConfig(io.env).agyPath,
      run: (args, timeoutMs) => runCommand(args, { cwd: io.cwd, env: io.env, timeoutMs }),
    });
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run test/cli.test.ts && npx tsc --noEmit`
Expected: PASS (the `flags old node...` test still matches `/run \`agy\` once/`); tsc exits 0.

- [ ] **Step 5: Commit**

```bash
npx prettier --write src/cli.ts test/cli.test.ts
git add src/cli.ts test/cli.test.ts
git commit -m "feat: doctor checks the resolved model slug and names a missing model"
```

---

### Task 8: fake-agy prints `agy models`

**Files:**

- Modify: `test/fixtures/fake-agy.mjs` (after line 18)
- Test: `test/agy/models.test.ts` (append)

**Interfaces:**

- Consumes: `ModelCatalog` (Task 3), `runCommand`, `fixture` from `test/helpers.ts`.
- Produces: `node test/fixtures/fake-agy.mjs models` prints the agy 1.5.21 format and exits 0, whatever `FAKE_AGY_SCENARIO` says.

- [ ] **Step 1: Write the failing test**

Append to `test/agy/models.test.ts`, and add the two imports at the top:

```ts
import { runCommand } from "../../src/pipeline/exec.js";
import { fixture } from "../helpers.js";
```

```ts
describe("ModelCatalog against fake-agy", () => {
  it("lists the live format through runCommand", async () => {
    const c = new ModelCatalog({
      agy: { command: process.execPath, prefixArgs: [fixture("fake-agy.mjs")] },
      run: (argv, timeoutMs) => runCommand(argv, { cwd: process.cwd(), timeoutMs }),
    });
    expect(await c.check("gemini-4-hydrogen-high", "xhigh")).toEqual({
      ok: true,
      slug: "gemini-4-hydrogen-xhigh",
    });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/agy/models.test.ts -t "fake-agy"`
Expected: FAIL: received `{ ok: "unknown", slug: "gemini-4-hydrogen-xhigh" }` (fake-agy prints stream-json events with no tabs).

- [ ] **Step 3: Implement**

In `test/fixtures/fake-agy.mjs`, insert after the `FAKE_AGY_ARGSFILE` block (line 18):

```js
// `agy models` as agy 1.5.21 prints it: a status line, then <slug><TAB><label> in no fixed order.
if (args[0] === "models") {
  process.stdout.write(
    [
      "Fetching available models...",
      "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
      "gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)",
      "gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)",
      "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
    ].join("\n") + "\n",
  );
  process.exit(0);
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run test/agy/models.test.ts test/agy/run.test.ts test/pipeline/runjob.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
npx prettier --write test/fixtures/fake-agy.mjs test/agy/models.test.ts
git add test/fixtures/fake-agy.mjs test/agy/models.test.ts
git commit -m "test: fake-agy answers agy models in the live format"
```

---

### Task 9: Approval cards name Gemini 4 Hydrogen

**Files:**

- Modify: `src/jobs/approver.ts:60` and `src/jobs/approver.ts:65`
- Test: `test/jobs/approver.test.ts:18` and `test/jobs/approver.test.ts:34`

- [ ] **Step 1: Write the failing test**

`test/jobs/approver.test.ts:18`:

```ts
    expect(t).toContain('Delegate plan "Foundation" to Gemini 4 Hydrogen?');
```

`test/jobs/approver.test.ts:34`:

```ts
    expect(t).toContain('Delegate to Gemini 4 Hydrogen (high)? "Add rotation" · skills: tdd');
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/jobs/approver.test.ts`
Expected: FAIL on both card tests (text still says `Gemini 3.8 Flash`).

- [ ] **Step 3: Implement**

In `src/jobs/approver.ts`, line 60 and line 65: replace `Gemini 3.8 Flash` with `Gemini 4 Hydrogen`:

```ts
  return `Delegate plan "${c.title}" to Gemini 4 Hydrogen?\n${c.planFile} · steps for Gemini: ${stepsPart}${estimatePart}`;
```

```ts
  const line1 = `Delegate to Gemini 4 Hydrogen (${c.effort})? "${c.title}"${skillsPart}`;
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run test/jobs/approver.test.ts test/server.test.ts test/jobs/repo-approver.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/jobs/approver.ts test/jobs/approver.test.ts
git commit -m "feat: approval cards name Gemini 4 Hydrogen"
```

---

### Task 10: Skill, docs, package description, live test, changelog

**Files:**

- Modify: `test/skill.test.ts:16`, `test/skill.test.ts:32` and a new test
- Rewrite: `skills/gemini-delegation/references/models.md`
- Modify: `skills/gemini-delegation/SKILL.md:3,8,31,59,91`
- Modify: `skills/gemini-delegation/references/routing.md:3,25,36`, `prompting.md:3`, `known-issues.md:23`
- Modify: `README.md:5,18,67,137,163`, `AGENTS.md:7,20`, `package.json:4`
- Modify: `test/live/agy.live.test.ts:10,17`
- Modify: `CHANGELOG.md` (new section above `## 0.2.4`)

- [ ] **Step 1: Write the failing tests**

`test/skill.test.ts:16`:

```ts
    expect(md).toMatch(/description: .*Gemini 4 Hydrogen.*agy_start/);
```

`test/skill.test.ts:32`: replace `"gemini-3.8-flash-high",` with:

```ts
      "gemini-4-hydrogen-high",
      "xhigh",
```

Add inside `describe("gemini-delegation skill", ...)`:

```ts
  it("no longer names Gemini 3.8 Flash", () => {
    expect(all()).not.toMatch(/Gemini 3\.8|gemini-3\.8-flash/);
  });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run test/skill.test.ts`
Expected: FAIL on `has valid frontmatter`, `states the key rules` (`gemini-4-hydrogen-high`) and `no longer names Gemini 3.8 Flash`.

- [ ] **Step 3: Rewrite `skills/gemini-delegation/references/models.md`**

Replace the whole file with:

```markdown
# Models: Gemini 4 Hydrogen

`agy-foreman` targets **Gemini 4 Hydrogen**, the model the Antigravity CLI offers on consumer plans (including Google AI Pro promotional and trial tiers). Check what your account offers with `agy models`; `agy_status` reports whether the configured model is in that list.

## Supported Model Configurations

The model slug is configured in `.agy-foreman.json` (default `gemini-4-hydrogen-high`). The `effort` picks the variant, so each effort maps to one slug:

| Setting                    | Effort           | Recommended Use                                                                                                 |
| -------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------- |
| `gemini-4-hydrogen-xhigh`  | `xhigh`          | Deep debugging after a `high` run has failed on the same task. Last resort: its quota use is not yet measured.   |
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
```

- [ ] **Step 4: Edit the other skill files**

Exact replacements (old text, then new text):

- `SKILL.md:3`: `to Gemini 3.8 Flash through` -> `to Gemini 4 Hydrogen through`
- `SKILL.md:8`: `to Gemini 3.8 Flash in headless mode` -> `to Gemini 4 Hydrogen in headless mode`
- `SKILL.md:31`: `If Flash fails the same task twice` -> `If Gemini fails the same task twice`
- `SKILL.md:59`: `to Gemini 3.8 Flash? [Approve plan] [Deny]` -> `to Gemini 4 Hydrogen? [Approve plan] [Deny]`
- `SKILL.md:91`: the whole line becomes
  `- [Models Guide](references/models.md) - Model selection (\`gemini-4-hydrogen-high\`, \`gemini-4-hydrogen-medium\`, effort levels \`low\`, \`medium\`, \`high\`, \`xhigh\`).`
- `references/routing.md:3`, `:25`, `:36`: `Gemini 3.8 Flash` -> `Gemini 4 Hydrogen` (three occurrences). Leave line 19 ("3.8M Gemini tokens") as it is.
- `references/prompting.md:3`: `Gemini 3.8 Flash` -> `Gemini 4 Hydrogen`
- `references/known-issues.md:23`: `make Flash loop` -> `make Gemini loop`

`SKILL.md:51` (`"effort": "high"`) stays.

- [ ] **Step 5: Edit README, AGENTS, package.json and the live test**

- `README.md:5`, `:18`: `Gemini 3.8 Flash` -> `Gemini 4 Hydrogen`
- `README.md:67`: `agy -p<br/>Gemini 3.8 Flash` -> `agy -p<br/>Gemini 4 Hydrogen`
- `README.md:137`: the row becomes
  `| \`effort\`             | \`high\`        | \`low\`, \`medium\`, \`high\` or \`xhigh\`            |`
- `README.md:163`: the line becomes
  `- **Gemini 4 Hydrogen only**, with effort \`low\`, \`medium\`, \`high\` or \`xhigh\`. A model that \`agy models\` does not list is refused before any approval. Other models in agy need plans that this project doesn't target.`
- `AGENTS.md:7`: `to Gemini 3.8 Flash,` -> `to Gemini 4 Hydrogen,`
- `AGENTS.md:20`: the line becomes `   - \`effort\`: \`"low"\`, \`"medium"\`, \`"high"\`, or \`"xhigh"\`.`
- `package.json:4`: `to Gemini 3.8 Flash through` -> `to Gemini 4 Hydrogen through`
- `test/live/agy.live.test.ts:10`: `with gemini-3.8-flash-low` -> `with gemini-4-hydrogen-low`; `:17`: `model: "gemini-3.8-flash-low",` -> `model: "gemini-4-hydrogen-low",`

- [ ] **Step 6: Add the changelog entry**

Insert above `## 0.2.4 - 2026-10-30` in `CHANGELOG.md`:

```markdown
## Unreleased

### Changed

- **Gemini 4 Hydrogen.** agy 1.5 replaced Gemini 3.8 Flash with Gemini 4 Hydrogen. The default model is now `gemini-4-hydrogen-high`, and approval cards, the skill and the docs name the new model. A `.agy-foreman.json` that still sets a `gemini-3.8-*` model is refused (see below); delete `model` to use the default.

### Added

- **`xhigh` effort.** `effort` accepts `low`, `medium`, `high` or `xhigh`. `xhigh` is opt-in per job; the default stays `high`. `max` is still rejected: agy has no `max` model variant.
- **Unavailable models are refused up front.** `agy_start` and follow-ups check the model against `agy models` before any quota card, approval or worktree, and return `state: "refused"` with the available slugs. If `agy models` fails, the job runs as before. `agy_status` reports the model and whether agy lists it, and `doctor` tells a missing model apart from a failed login.
```

- [ ] **Step 7: Format and run everything**

Run:

```bash
npx prettier --write skills/gemini-delegation README.md AGENTS.md CHANGELOG.md package.json test/skill.test.ts test/live/agy.live.test.ts
npm run test:ci
```

Expected: exit 0.

Run: `git grep -n -E "Gemini 3\.8|gemini-3\.8-flash|Flash" -- src skills README.md AGENTS.md package.json`
Expected: no output, exit code 1. (Test fixtures under `test/` that still say `gemini-3.8-flash-high` are left on purpose.)

- [ ] **Step 8: Commit**

```bash
git add skills/gemini-delegation README.md AGENTS.md CHANGELOG.md package.json test/skill.test.ts test/live/agy.live.test.ts
git commit -m "docs: name Gemini 4 Hydrogen and the xhigh effort everywhere"
```

---

## Final check

- [ ] `npm run test:ci` exits 0.
- [ ] `npm run build` exits 0.
- [ ] Refresh the installed copies so this session stops using stale ones. The installed skill at `~/.claude/skills/gemini-delegation` still says "Gemini 3.8 Flash", and `install-skill` refuses to overwrite (`already installed: <path>`, exit 1, `src/cli.ts:489-492`). So first delete that folder (PowerShell: `Remove-Item -Recurse -Force "$env:USERPROFILE\.claude\skills\gemini-delegation"`), then run `node dist/index.js install-skill` (expected: `installed: <path>`, exit 0), then restart the agy-foreman MCP server (`/mcp` in Claude Code, or restart Claude Code) so it serves the new `dist`.
- [ ] Optional, needs a logged-in agy: `npm run test:live` passes with `gemini-4-hydrogen-low`, and `node dist/index.js doctor` prints `✓ agy login: logged in (model gemini-4-hydrogen-high available)`.
