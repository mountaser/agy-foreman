import { describe, it, expect } from "vitest";
import { mkdtempSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { main, type Io } from "../src/cli.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const io = (env: NodeJS.ProcessEnv, cwd: string) => {
  const out: string[] = [];
  const i: Io = { out: (s) => out.push(s), err: (s) => out.push(s), env, cwd };
  return { i, out };
};

describe("install-skill", () => {
  const env = { FOREMAN_SKILL_SRC: path.join(root, "skills", "gemini-delegation") };
  it("installs into the user's ~/.claude/skills by default and refuses twice with a --force hint", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "foreman-home-"));
    const a = io({ ...env, USERPROFILE: home, HOME: home }, os.tmpdir());
    expect(await main(["install-skill"], a.i)).toBe(0);
    const target = path.join(home, ".claude", "skills", "gemini-delegation");
    expect(existsSync(path.join(target, "SKILL.md"))).toBe(true);
    expect(existsSync(path.join(target, "references", "routing.md"))).toBe(true);
    expect(a.out.join("\n")).toContain(`installed: ${target}`);
    const b = io({ ...env, USERPROFILE: home, HOME: home }, os.tmpdir());
    expect(await main(["install-skill"], b.i)).toBe(1);
    expect(b.out.join("\n")).toContain(
      `already installed: ${target} (run with --force to update it)`,
    );
  });
  it("installs into the project with --project", async () => {
    const cwd = mkdtempSync(path.join(os.tmpdir(), "foreman-proj-"));
    expect(await main(["install-skill", "--project"], io(env, cwd).i)).toBe(0);
    expect(existsSync(path.join(cwd, ".claude", "skills", "gemini-delegation", "SKILL.md"))).toBe(
      true,
    );
  });
  it("updates an existing install with --force and reports kept learned lessons", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "foreman-force-home-"));
    const target = path.join(home, ".claude", "skills", "gemini-delegation");
    mkdirSync(path.join(target, "references"), { recursive: true });
    writeFileSync(path.join(target, "SKILL.md"), "# Old skill\n", "utf8");
    writeFileSync(
      path.join(target, "references", "routing.md"),
      "# Old routing\n\n- Keep contract tests tiny. _(learned 2026-11-01)_\n",
      "utf8",
    );

    const r = io({ ...env, USERPROFILE: home, HOME: home }, os.tmpdir());
    expect(await main(["install-skill", "--force"], r.i)).toBe(0);
    expect(r.out.join("\n")).toContain(`updated: ${target} (kept 1 learned lessons)`);
    expect(readFileSync(path.join(target, "SKILL.md"), "utf8")).toContain("Gemini 4 Hydrogen");
    expect(readFileSync(path.join(target, "references", "routing.md"), "utf8")).toContain(
      "- Keep contract tests tiny. _(learned 2026-11-01)_",
    );
  });
  it("installs cleanly when --force is passed on a missing target, and supports --force --project", async () => {
    const cwd = mkdtempSync(path.join(os.tmpdir(), "foreman-force-proj-"));
    const a = io(env, cwd);
    expect(await main(["install-skill", "--force", "--project"], a.i)).toBe(0);
    const target = path.join(cwd, ".claude", "skills", "gemini-delegation");
    expect(a.out.join("\n")).toContain(`installed: ${target}`);

    writeFileSync(path.join(target, "SKILL.md"), "# Stale\n", "utf8");
    const b = io(env, cwd);
    expect(await main(["install-skill", "--force", "--project"], b.i)).toBe(0);
    expect(b.out.join("\n")).toContain(`updated: ${target} (kept 0 learned lessons)`);
    expect(readFileSync(path.join(target, "SKILL.md"), "utf8")).toContain("Gemini 4 Hydrogen");
  });
});
