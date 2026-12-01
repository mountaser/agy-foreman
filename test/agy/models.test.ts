import { describe, it, expect } from "vitest";
import { runCommand, type ExecResult } from "../../src/pipeline/exec.js";
import { fixture } from "../helpers.js";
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
    expect(await refuseUnavailable(catalog([ok(LIVE)]).c, "gemini-3.8-flash-high", "high")).toEqual(
      {
        state: "refused",
        reason:
          'model gemini-3.8-flash-high is not available in agy; available: gemini-4-hydrogen-high, gemini-4-hydrogen-xhigh, gemini-4-hydrogen-medium, gemini-4-hydrogen-low; edit "model" in .agy-foreman.json, or delete it to use the default, then retry',
      },
    );
  });
});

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
