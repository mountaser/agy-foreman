import { describe, it, expect } from "vitest";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { JobManager, type JobManagerDeps } from "../../src/jobs/manager.js";
import { JobStore } from "../../src/jobs/store.js";
import { Ledger } from "../../src/jobs/ledger.js";
import { FlagStore } from "../../src/jobs/flags.js";
import { FakeApprover } from "../../src/jobs/approver.js";
import { ModelCatalog } from "../../src/agy/models.js";
import { parseProjectConfig, loadRuntimeConfig } from "../../src/config.js";
import type { Envelope, JobSpec, PipelineDeps } from "../../src/pipeline/index.js";
import { makeRepo, tmpRoot } from "../pipeline/repo.js";

const EST = { directTokens: 20000, delegateOverheadTokens: 4000, reason: "multi-file" };

function envelope(
  spec: JobSpec,
  state: Envelope["state"],
  extra: Partial<Envelope> = {},
): Envelope {
  return {
    jobId: spec.jobId,
    kind: spec.kind,
    state,
    branch: `agy/${spec.jobId}`,
    worktreePath: "/nowhere",
    baseSha: "b",
    untrustedReport: "",
    deniedCommands: [],
    guardEvents: [],
    skillsUsed: [],
    model: "gemini-3.8-flash-high",
    durationSec: 1,
    ...extra,
  };
}

function setup(
  o: {
    approver?: FakeApprover;
    result?: (spec: JobSpec) => Envelope;
    config?: object;
    fail?: string;
    events?: (pd: PipelineDeps) => void | Promise<void>;
  } = {},
) {
  const state = mkdtempSync(path.join(os.tmpdir(), "foreman-mgr-"));
  const repo = makeRepo({ "a.txt": "a" });
  const specs: JobSpec[] = [];
  const approver = o.approver ?? new FakeApprover();
  let now = new Date("2026-10-17T12:00:00Z");
  const deps: JobManagerDeps = {
    store: new JobStore(path.join(state, "jobs")),
    ledger: new Ledger(path.join(state, "ledger.jsonl")),
    flags: new FlagStore(path.join(state, "flags.json")),
    approver,
    runJob: async (spec: JobSpec, pd: PipelineDeps) => {
      specs.push(spec);
      pd.onPhase?.("run");
      await o.events?.(pd);
      if (o.fail) throw new Error(o.fail);
      await new Promise((r) => setTimeout(r, 20));
      return (o.result ?? ((s) => envelope(s, "passed")))(spec);
    },
    pipelineDeps: {
      agyRun: (async () => {
        throw new Error("unused");
      }) as never,
      agyCommand: { command: "agy" },
      hookBundlePath: "",
      worktreeRoot: tmpRoot(),
      home: os.homedir(),
      now: () => now,
    },
    loadConfig: () => ({
      project: parseProjectConfig({ test_command: ["node", "-e", "process.exit(1)"], ...o.config }),
      runtime: loadRuntimeConfig({}),
    }),
    now: () => now,
    infraRetryDelayMs: 0,
  };
  return { m: new JobManager(deps), deps, repo, specs, approver, setNow: (d: Date) => (now = d) };
}

const PLAN =
  "# Demo Plan\n\n### Task 1: First\n\n- Create: `src/a.ts`\n\n### Task 2: Second\n\n- Create: `src/b.ts`\n";

describe("JobManager.start", () => {
  it("runs an ad-hoc implement task after a task card, and records the result", async () => {
    const { m, repo, approver, specs } = setup();
    const r = await m.start({
      repoRoot: repo,
      kind: "implement",
      task: "Fix add()\nmore detail",
      estimate: EST,
    });
    expect(r).toMatchObject({
      state: "running",
      waitHint: expect.stringMatching(/^agy-foreman wait t-/),
    });
    await m.idle();
    const rec = await m.get((r as { jobId: string }).jobId);
    expect(rec?.state).toBe("passed");
    expect(rec?.progress.percent).toBe(100);
    expect(rec?.title).toBe("Fix add()");
    expect(approver.calls.map((c) => c.kind)).toEqual(["task"]);
    expect(specs[0]).toMatchObject({ kind: "implement", task: "Fix add()\nmore detail" });
  });

  it("refuses without an estimate or when delegating is cheaper to skip", async () => {
    const { m, repo } = setup();
    expect(await m.start({ repoRoot: repo, kind: "implement", task: "x" })).toMatchObject({
      state: "refused",
      reason: expect.stringMatching(/estimate required/),
    });
    expect(
      await m.start({
        repoRoot: repo,
        kind: "implement",
        task: "x",
        estimate: { directTokens: 3000, delegateOverheadTokens: 4000, reason: "" },
      }),
    ).toMatchObject({ state: "refused", reason: expect.stringMatching(/cheaper to do directly/) });
  });

  it("returns denied when the user denies the card", async () => {
    const { m, repo } = setup({ approver: new FakeApprover({ task: false }) });
    expect(
      await m.start({ repoRoot: repo, kind: "explore", task: "How does x work?" }),
    ).toMatchObject({ state: "denied" });
  });

  it("asks once per plan, then runs later steps without a card until the plan changes", async () => {
    const { m, repo, approver } = setup();
    const file = path.join(repo, "plan.md");
    writeFileSync(file, PLAN);
    await m.start({
      repoRoot: repo,
      kind: "implement",
      plan: { file, step: 1, delegateSteps: [1, 2] },
      estimate: EST,
    });
    await m.start({ repoRoot: repo, kind: "implement", plan: { file, step: 2 }, estimate: EST });
    expect(approver.calls.map((c) => c.kind)).toEqual(["plan"]);
    expect(approver.calls[0].card as { steps: number[]; title: string }).toMatchObject({
      steps: [1, 2],
      title: "Demo Plan",
    });
    writeFileSync(file, PLAN + "\n### Task 3: Third\n");
    await m.start({ repoRoot: repo, kind: "implement", plan: { file, step: 3 }, estimate: EST });
    expect(approver.calls.map((c) => c.kind)).toEqual(["plan", "plan"]);
    await m.idle();
  });

  it("uses per-task cards for plans when approval is per_task", async () => {
    const { m, repo, approver } = setup({ config: { approval: "per_task" } });
    const file = path.join(repo, "plan.md");
    writeFileSync(file, PLAN);
    await m.start({ repoRoot: repo, kind: "implement", plan: { file, step: 1 }, estimate: EST });
    expect(approver.calls.map((c) => c.kind)).toEqual(["task"]);
    await m.idle();
  });

  it("dry run needs no approval and creates no job", async () => {
    const { m, repo, approver, deps } = setup();
    const r = await m.start({ repoRoot: repo, kind: "implement", task: "Do it", dryRun: true });
    expect(r).toMatchObject({ state: "dry_run" });
    if (r.state === "dry_run") {
      expect(r.brief).toContain("<task>");
      expect(r.command).toEqual(
        expect.arrayContaining(["--output-format", "stream-json", "--print-timeout"]),
      );
    }
    expect(approver.calls).toEqual([]);
    expect(await deps.store.list()).toEqual([]);
  });

  it("queues beyond max_concurrent and runs the queue afterwards", async () => {
    const { m, repo } = setup({ config: { max_concurrent: 1 } });
    const a = await m.start({ repoRoot: repo, kind: "explore", task: "a" });
    const b = await m.start({ repoRoot: repo, kind: "explore", task: "b" });
    expect([a.state, b.state]).toEqual(["running", "queued"]);
    await m.idle();
    expect((await m.get((b as { jobId: string }).jobId))?.state).toBe("passed");
  });
});

describe("quota handling", () => {
  it("sets a cooldown, shows the quota card once, and wait keeps refusing", async () => {
    const approver = new FakeApprover({ quota: "wait" });
    const { m, repo } = setup({
      approver,
      result: (s) => envelope(s, "quota", { quota: { resetInSec: 600, resetText: "10m" } }),
    });
    await m.start({ repoRoot: repo, kind: "explore", task: "a" });
    await m.idle();
    expect(approver.calls.filter((c) => c.kind === "quota")).toHaveLength(1);
    const r = await m.start({ repoRoot: repo, kind: "explore", task: "b" });
    expect(r).toMatchObject({ state: "quota", options: ["retry", "continue_without", "wait"] });
    expect(approver.calls.filter((c) => c.kind === "task")).toHaveLength(1);
  });

  it("continue_without pauses delegation until resumed", async () => {
    const approver = new FakeApprover({ quota: "continue_without" });
    const { m, repo } = setup({
      approver,
      result: (s) => envelope(s, "quota", { quota: { resetInSec: 600 } }),
    });
    await m.start({ repoRoot: repo, kind: "explore", task: "a" });
    await m.idle();
    expect(await m.start({ repoRoot: repo, kind: "explore", task: "b" })).toMatchObject({
      state: "refused",
      reason: expect.stringMatching(/resume_delegation/),
    });
    await m.act({ action: "resume_delegation" });
    expect((await m.status()).delegation).toBe("active");
  });

  it("retry clears the cooldown and continues the paused task as a follow-up", async () => {
    let calls = 0;
    const approver = new FakeApprover({ quota: "retry" });
    const { m, repo, specs } = setup({
      approver,
      result: (s) =>
        calls++ === 0
          ? envelope(s, "quota", { quota: { resetInSec: 600 }, conversationId: "c1" })
          : envelope(s, "passed"),
    });
    await m.start({ repoRoot: repo, kind: "implement", task: "build it", estimate: EST });
    await m.idle();
    expect(specs).toHaveLength(2);
    expect(specs[1]).toMatchObject({ baseRef: `agy/${specs[0].jobId}` });
    expect(specs[1].conversationId).toBeUndefined();
    expect(specs[1].task).toContain("usage limit");
  });
});

describe("act", () => {
  it("follow-up builds on the parent branch and conversation", async () => {
    const { m, repo, specs } = setup({
      result: (s) => envelope(s, "failed", { conversationId: "conv-9" }),
    });
    const r = await m.start({ repoRoot: repo, kind: "implement", task: "build", estimate: EST });
    await m.idle();
    const f = await m.act({
      action: "followup",
      jobId: (r as { jobId: string }).jobId,
      feedback: "handle empty input",
    });
    expect(f.jobId).toMatch(/^t-/);
    await m.idle();
    expect(specs[1]).toMatchObject({ baseRef: `agy/${specs[0].jobId}` });
    // Never resumed: agy ties a resumed conversation to its first worktree.
    expect(specs[1].conversationId).toBeUndefined();
    expect(specs[1].task).toContain("handle empty input");
    expect(specs[1].contractTests ?? []).toEqual([]);
  });

  it("revoke_plan forces a new plan card", async () => {
    const { m, repo, approver } = setup();
    const file = path.join(repo, "plan.md");
    writeFileSync(file, PLAN);
    await m.start({ repoRoot: repo, kind: "implement", plan: { file, step: 1 }, estimate: EST });
    await m.act({ action: "revoke_plan", planFile: file });
    await m.start({ repoRoot: repo, kind: "implement", plan: { file, step: 2 }, estimate: EST });
    expect(approver.calls.map((c) => c.kind)).toEqual(["plan", "plan"]);
    await m.idle();
  });

  it("quota_choice applies the user's choice in client mode", async () => {
    const approver = new FakeApprover({ quota: "unavailable" });
    const { m, repo } = setup({
      approver,
      result: (s) => envelope(s, "quota", { quota: { resetInSec: 600 } }),
    });
    await m.start({ repoRoot: repo, kind: "explore", task: "a" });
    await m.idle();
    expect(await m.start({ repoRoot: repo, kind: "explore", task: "b" })).toMatchObject({
      state: "quota",
    });
    expect(await m.act({ action: "quota_choice", choice: "retry" })).toMatchObject({
      state: "ok",
      choice: "retry",
    });
    expect((await m.start({ repoRoot: repo, kind: "explore", task: "c" })).state).toBe("running");
    await m.idle();
  });
});

describe("progress checklist from plan steps", () => {
  it("builds one item per non-test file plus a verification item", async () => {
    const { m, repo, specs } = setup();
    const file = path.join(repo, "plan.md");
    writeFileSync(
      file,
      "# P\n\n### Task 1: Store\n\n- Create: `src/jobs/a.ts`, `src/jobs/b.ts`\n- Test: `test/jobs/a.test.ts`\n",
    );
    await m.start({ repoRoot: repo, kind: "implement", plan: { file, step: 1 }, estimate: EST });
    await m.idle();
    expect(specs[0].checklist).toEqual([
      "Implement src/jobs/a.ts",
      "Implement src/jobs/b.ts",
      "Run the verification commands and fix failures",
    ]);
  });
});

describe("compactRecord", () => {
  it("drops the test output of passed jobs and caps reports", async () => {
    const { compactRecord } = await import("../../src/jobs/manager.js");
    const verify = {
      exitCode: 0,
      timedOut: false,
      passed: true,
      newSkips: 0,
      fewerTests: false,
      protectedRestored: [],
      tamper: [],
      auditFlags: [],
      failures: [],
      outputTail: "x".repeat(9000),
    };
    const base = {
      id: "t-1",
      kind: "implement",
      repoRoot: "/r",
      title: "t",
      state: "passed",
      progress: {},
      createdAt: "",
      updatedAt: "",
      returnedChars: 0,
    } as never as import("../../src/jobs/store.js").JobRecord;
    const env = {
      state: "passed",
      verify,
      untrustedReport: "<<<AGY-UNTRUSTED nonce=ab>>>\n" + "r".repeat(5000) + "\n<<<END nonce=ab>>>",
    } as never;
    const c = compactRecord({ ...base, envelope: env });
    expect("outputTail" in (c.envelope!.verify as object)).toBe(false);
    expect(c.envelope!.untrustedReport.length).toBeLessThan(3000);
    expect(c.envelope!.untrustedReport.endsWith("<<<END nonce=ab>>>")).toBe(true);
    const failed = compactRecord({
      ...base,
      envelope: {
        ...(env as object),
        state: "failed",
        verify: { ...verify, passed: false },
      } as never,
    });
    expect(failed.envelope!.verify!.outputTail.length).toBe(1500);
  });
});

// Regression (found live): a job ended as "error" and the reason was thrown away.
describe("pipeline errors", () => {
  it("keeps the error message on the job record", async () => {
    const { m, repo } = setup({ fail: "agy exploded" });
    const r = await m.start({ repoRoot: repo, kind: "implement", task: "Fix it", estimate: EST });
    await m.idle();
    const rec = await m.get((r as { jobId: string }).jobId);
    expect(rec?.state).toBe("error");
    expect(rec?.errorReason).toBe("agy exploded");
  });
});

describe("job activity", () => {
  it("records what the job is doing and saves every change at once", async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const ev = (state: string, toolName?: string, toolParams?: Record<string, unknown>) => ({
      kind: "step" as const,
      stepIndex: 1,
      state,
      stepType: "tool",
      toolName,
      toolParams,
    });
    const seen: (string | undefined)[] = [];
    const { m, repo, deps } = setup({
      events: async (pd) => {
        const kind = async () => (await deps.store.list())[0]?.progress.activity?.kind;
        pd.onEvent?.(ev("ACTIVE", "view_file", { AbsolutePath: "/wt/brief.md" }));
        await sleep(40);
        seen.push(await kind());
        // Both arrive inside the 500 ms progress throttle; the change must still be saved.
        pd.onEvent?.(ev("DONE", "view_file"));
        pd.onEvent?.(ev("ACTIVE", "run_command", { CommandLine: "go test ./..." }));
        await sleep(40);
        seen.push(await kind());
      },
    });
    await m.start({ repoRoot: repo, kind: "implement", task: "Do it", estimate: EST });
    await m.idle();
    expect(seen).toEqual(["reading", "testing"]);
  });
});

describe("ledger usage", () => {
  const usageEvent = (totalTokens: number) => ({
    kind: "step" as const,
    stepIndex: 1,
    state: "ACTIVE",
    stepType: "tool",
    usage: { totalTokens } as never,
  });

  it("records the tokens seen so far for an error job", async () => {
    const { m, repo, deps } = setup({
      fail: "agy exploded",
      events: (pd) => {
        pd.onEvent?.(usageEvent(5000));
      },
    });
    await m.start({ repoRoot: repo, kind: "implement", task: "Fix it", estimate: EST });
    await m.idle();
    const [entry] = await deps.ledger.entries();
    expect(entry).toMatchObject({ state: "error", usageTotal: 5000 });
  });

  it("falls back to the progress tokens when the envelope has no usage", async () => {
    const { m, repo, deps } = setup({
      result: (s) => envelope(s, "timeout"),
      events: (pd) => {
        pd.onEvent?.(usageEvent(7000));
      },
    });
    await m.start({ repoRoot: repo, kind: "implement", task: "Fix it", estimate: EST });
    await m.idle();
    const [entry] = await deps.ledger.entries();
    expect(entry).toMatchObject({ state: "timeout", usageTotal: 7000 });
  });

  it("prefers the envelope usage when there is one", async () => {
    const { m, repo, deps } = setup({
      result: (s) =>
        envelope(s, "passed", { usage: { totalTokens: 9000, outputTokens: 10 } as never }),
      events: (pd) => {
        pd.onEvent?.(usageEvent(7000));
      },
    });
    await m.start({ repoRoot: repo, kind: "implement", task: "Fix it", estimate: EST });
    await m.idle();
    const [entry] = await deps.ledger.entries();
    expect(entry?.usageTotal).toBe(9000);
  });

  it("is 0 when nothing was counted", async () => {
    const { m, repo, deps } = setup({ result: (s) => envelope(s, "refused") });
    await m.start({ repoRoot: repo, kind: "implement", task: "Fix it", estimate: EST });
    await m.idle();
    const [entry] = await deps.ledger.entries();
    expect(entry).toMatchObject({ state: "refused", usageTotal: 0 });
  });
});

describe("missing test_command", () => {
  it("refuses at start with the config message, before any card or record", async () => {
    const { MISSING_TEST_COMMAND } = await import("../../src/config.js");
    const { m, repo, deps, approver } = setup({ config: { test_command: undefined } });
    const r = await m.start({ repoRoot: repo, kind: "implement", task: "Fix it", estimate: EST });
    expect(r).toEqual({ state: "refused", reason: MISSING_TEST_COMMAND });
    expect(approver.calls).toEqual([]);
    expect(await deps.store.list()).toEqual([]);
  });

  it("warns on a dry run", async () => {
    const { MISSING_TEST_COMMAND } = await import("../../src/config.js");
    const { m, repo } = setup({ config: { test_command: undefined } });
    const r = await m.start({
      repoRoot: repo,
      kind: "implement",
      task: "Fix it",
      estimate: EST,
      dryRun: true,
    });
    expect(r).toMatchObject({ state: "dry_run", warning: MISSING_TEST_COMMAND });
  });

  it("does not warn when test_command is set", async () => {
    const { m, repo } = setup();
    const r = await m.start({
      repoRoot: repo,
      kind: "implement",
      task: "Fix it",
      estimate: EST,
      dryRun: true,
    });
    expect(r).not.toHaveProperty("warning");
  });

  it("discards a job that has no worktree, even when the main checkout is dirty", async () => {
    const { m, repo } = setup({
      result: (s) => envelope(s, "refused", { worktreePath: "/nowhere" }),
    });
    const r = await m.start({ repoRoot: repo, kind: "implement", task: "Fix it", estimate: EST });
    await m.idle();
    writeFileSync(path.join(repo, "a.txt"), "changed");
    const out = await m.act({
      action: "finalize",
      jobId: (r as { jobId: string }).jobId,
      mode: "discard",
    });
    expect(out).toMatchObject({ state: "discarded" });
  });
});

describe("smaller agy_get", () => {
  it("caps denied commands and says how many there were", async () => {
    const { compactRecord } = await import("../../src/jobs/manager.js");
    const base = { id: "t-1", state: "failed", progress: {}, returnedChars: 0 };
    const long = Array.from({ length: 12 }, (_, i) => `Set-Content f${i} ` + "x".repeat(500));
    const c = compactRecord({
      ...base,
      envelope: { state: "failed", untrustedReport: "", deniedCommands: long },
    } as never);
    expect(c.envelope!.deniedCommands).toHaveLength(5);
    expect(c.envelope!.deniedCommands.every((d) => d.length <= 200)).toBe(true);
    expect(c.envelope!.deniedCommandsTotal).toBe(12);

    const few = compactRecord({
      ...base,
      envelope: { state: "failed", untrustedReport: "", deniedCommands: ["git push", "rm -rf x"] },
    } as never);
    expect(few.envelope!.deniedCommands).toEqual(["git push", "rm -rf x"]);
    expect(few.envelope!.deniedCommandsTotal).toBeUndefined();
  });

  it("answers a repeat read of a finished job with a short record", async () => {
    const { m, repo } = setup();
    const r = await m.start({ repoRoot: repo, kind: "implement", task: "Fix it", estimate: EST });
    await m.idle();
    const id = (r as { jobId: string }).jobId;
    const first = await m.get(id);
    expect(first?.envelope).toBeDefined();
    expect(first?.unchanged).toBeUndefined();
    const again = await m.get(id);
    expect(again).toMatchObject({ id, state: "passed", unchanged: true });
    expect(again?.envelope).toBeUndefined();
    expect(again?.hint).toMatch(/diff_mode/);
    // Asking for a diff always returns the full record.
    const stat = await m.get(id, { diffMode: "stat" });
    expect(stat?.envelope).toBeDefined();
    expect(stat?.unchanged).toBeUndefined();
  });

  it("never calls a running job unchanged", async () => {
    const { m, repo } = setup({ events: () => new Promise((r) => setTimeout(r, 300)) });
    const r = await m.start({ repoRoot: repo, kind: "implement", task: "Fix it", estimate: EST });
    const id = (r as { jobId: string }).jobId;
    await m.get(id);
    const again = await m.get(id);
    expect(again?.unchanged).toBeUndefined();
    await m.idle();
  });
});

describe("attempts", () => {
  const startPlan = async (m: ReturnType<typeof setup>["m"], repo: string, step = 1) => {
    const file = path.join(repo, "plan.md");
    writeFileSync(file, PLAN);
    const r = await m.start({
      repoRoot: repo,
      kind: "implement",
      plan: { file, step },
      estimate: EST,
    });
    await m.idle();
    return (r as { jobId: string }).jobId;
  };

  it("counts a new job as the first try", async () => {
    const { m, repo } = setup();
    const id = await startPlan(m, repo);
    expect((await m.get(id))?.attempt ?? 1).toBe(1);
  });

  it("makes a follow-up the second try, and a failed one carries the hint", async () => {
    const { m, repo } = setup({ result: (s) => envelope(s, "failed") });
    const id = await startPlan(m, repo);
    const first = await m.get(id);
    expect(first?.hint).toBeUndefined();
    const f = await m.act({ action: "followup", jobId: id, feedback: "again" });
    await m.idle();
    const second = await m.get(f.jobId as string);
    expect(second?.attempt).toBe(2);
    expect(second?.hint).toMatch(/second strike/);
  });

  it("makes a fresh start of a failed plan step the second try", async () => {
    const { m, repo } = setup({ result: (s) => envelope(s, "failed") });
    await startPlan(m, repo);
    const again = await startPlan(m, repo);
    expect((await m.get(again))?.attempt).toBe(2);
    const other = await startPlan(m, repo, 2);
    expect((await m.get(other))?.attempt ?? 1).toBe(1);
  });

  it("does not count an error or a cancelled job as a strike", async () => {
    const { m, repo } = setup({ fail: "agy exploded" });
    await startPlan(m, repo);
    const again = await startPlan(m, repo);
    expect((await m.get(again))?.attempt ?? 1).toBe(1);
  });

  it("gives no hint to a passed job even on its second try", async () => {
    const { m, repo, deps } = setup();
    const id = await startPlan(m, repo);
    const rec = (await deps.store.read(id))!;
    await deps.store.write({ ...rec, attempt: 2 });
    expect((await m.get(id))?.hint).toBeUndefined();
  });
});

describe("default timeout", () => {
  const seed = async (deps: JobManagerDeps, n: number, runSec: number) => {
    for (let k = 0; k < n; k++) {
      await deps.ledger.append({
        jobId: `t-seed-${k}`,
        kind: "implement",
        state: "passed",
        durationSec: runSec,
        runSec,
        returnedTokens: 0,
        at: "2026-10-16T10:00:00Z",
      });
    }
  };
  const timeoutOf = async (
    o: Parameters<typeof setup>[0],
    n: number,
    runSec: number,
    t?: number,
  ) => {
    const { m, repo, deps, specs } = setup(o);
    await seed(deps, n, runSec);
    await m.start({
      repoRoot: repo,
      kind: "implement",
      task: "Fix it",
      estimate: EST,
      ...(t ? { timeoutSec: t } : {}),
    });
    await m.idle();
    return specs[0].timeoutSec;
  };

  it("keeps the configured default with fewer than 10 passed runs", async () => {
    expect(await timeoutOf({}, 9, 100)).toBe(loadRuntimeConfig({}).defaultTimeoutSec);
  });
  it("uses three times the median once there are 10 passed runs", async () => {
    expect(await timeoutOf({}, 10, 400)).toBe(1200);
  });
  it("keeps the result between 10 and 30 minutes", async () => {
    expect(await timeoutOf({}, 10, 30)).toBe(600);
    expect(await timeoutOf({}, 10, 5000)).toBe(
      Math.min(1800, loadRuntimeConfig({}).defaultTimeoutSec),
    );
  });
  it("lets an explicit timeout win", async () => {
    expect(await timeoutOf({}, 10, 400, 900)).toBe(900);
  });
});

describe("service errors", () => {
  const err503 = (s: JobSpec) => envelope(s, "error", { reason: "UNAVAILABLE (code 503)" });
  it("resumes once after a 503 and then stops", async () => {
    const { m, repo, specs, deps } = setup({ result: err503 });
    await m.start({ repoRoot: repo, kind: "implement", task: "Fix it", estimate: EST });
    await m.idle();
    await new Promise((r) => setTimeout(r, 150));
    await m.idle();
    expect(specs).toHaveLength(2);
    expect(specs[1].task).toContain("cut off by a service error");
    expect((await deps.store.list()).map((j) => j.attempt ?? 1)).toEqual([1, 1]);
  });
  it("does not resume an error that is not a service error", async () => {
    const { m, repo, specs } = setup({
      result: (s) => envelope(s, "error", { reason: "bad config" }),
    });
    await m.start({ repoRoot: repo, kind: "implement", task: "Fix it", estimate: EST });
    await m.idle();
    await new Promise((r) => setTimeout(r, 100));
    expect(specs).toHaveLength(1);
  });
});

describe("queued reasons", () => {
  it("says why a job waits: hourly cap, then no free slot", async () => {
    const capped = setup({ config: { max_runs_per_hour: 1 } });
    await capped.m.start({ repoRoot: capped.repo, kind: "implement", task: "One", estimate: EST });
    await capped.m.idle();
    const second = await capped.m.start({
      repoRoot: capped.repo,
      kind: "implement",
      task: "Two",
      estimate: EST,
    });
    expect(second).toMatchObject({
      state: "queued",
      queuedReason: expect.stringMatching(
        /hourly cap reached: 1 jobs started.*max_runs_per_hour 1/,
      ),
    });
    const status = await capped.m.status(capped.repo);
    expect(status.queuedReasons).toEqual({
      [(second as { jobId: string }).jobId]: expect.stringMatching(/hourly cap/),
    });

    const busy = setup({
      config: { max_concurrent: 1 },
      events: () => new Promise((r) => setTimeout(r, 300)),
    });
    await busy.m.start({ repoRoot: busy.repo, kind: "implement", task: "One", estimate: EST });
    const waiting = await busy.m.start({
      repoRoot: busy.repo,
      kind: "implement",
      task: "Two",
      estimate: EST,
    });
    expect(waiting).toMatchObject({
      state: "queued",
      queuedReason: expect.stringMatching(/waiting for a free slot: 1 job\(s\) already running/),
    });
    await busy.m.idle();
  });
});

describe("follow-up task text", () => {
  it("carries the earlier result and the feedback into a fresh conversation", async () => {
    const verify = { passed: false, outputTail: "6 !== 7 expected 7" } as never;
    const { m, repo, specs } = setup({ result: (s) => envelope(s, "failed", { verify }) });
    const r = await m.start({ repoRoot: repo, kind: "implement", task: "Make mul", estimate: EST });
    await m.idle();
    await m.act({
      action: "followup",
      jobId: (r as { jobId: string }).jobId,
      feedback: "use a*b+1",
    });
    await m.idle();
    expect(specs[1].task).toContain("An earlier attempt at this task is already committed");
    expect(specs[1].task).toContain("6 !== 7 expected 7");
    expect(specs[1].task).toContain("Feedback:\nuse a*b+1");
  });
});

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

  it("refuses a follow-up whose model left agy, before its card", async () => {
    const base = setup({ result: (s) => envelope(s, "failed") });
    const m = withModels(base, () => LIVE);
    const r = await m.start({
      repoRoot: base.repo,
      kind: "implement",
      task: "build",
      estimate: EST,
    });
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
});
