import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  bundledSkillDir,
  learnedBlocks,
  stripLearned,
  installSkill,
  skillDrift,
} from "../src/skill-install.js";

/** Mirrors the exact append template in src/jobs/actions.ts (`\n- ${text} _(learned ${date})_\n`). */
const formatPromoted = (text: string, date: string) => `\n- ${text} _(learned ${date})_\n`;

function writeTree(root: string, files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, ...rel.split("/"));
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
}

describe("learnedBlocks and stripLearned", () => {
  it("finds single-line, multi-line, and consecutive blocks and ignores ordinary bullets", () => {
    const single = formatPromoted("Keep tasks small.", "2026-11-01");
    const multi = formatPromoted("Run unit tests only;\navoid full e2e.", "2026-11-02");
    const doc = [
      "# Routing",
      "",
      "- Ordinary bullet without marker",
      "- Another bullet _(not a learned date)_",
      "",
      "Some paragraph.",
      single.trimEnd(),
      multi.trimEnd(),
      "",
    ].join("\n");

    const blocks = learnedBlocks(doc);
    expect(blocks).toEqual([
      "- Keep tasks small. _(learned 2026-11-01)_",
      "- Run unit tests only;\navoid full e2e. _(learned 2026-11-02)_",
    ]);

    const stripped = stripLearned(doc);
    expect(stripped).toContain("# Routing");
    expect(stripped).toContain("- Ordinary bullet without marker");
    expect(stripped).toContain("- Another bullet _(not a learned date)_");
    expect(stripped).toContain("Some paragraph.");
    expect(stripped).not.toContain("_(learned");
  });

  it("handles CRLF line endings and files that start with a learned block", () => {
    const onlyLearned = formatPromoted("First line\nsecond line", "2026-12-01").replace(
      /\n/g,
      "\r\n",
    );
    expect(learnedBlocks(onlyLearned)).toEqual([
      "- First line\nsecond line _(learned 2026-12-01)_",
    ]);
    expect(stripLearned(onlyLearned).trim()).toBe("");
  });
});

describe("bundledSkillDir", () => {
  it("prefers FOREMAN_SKILL_SRC when it exists and returns undefined when missing", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "foreman-src-"));
    expect(bundledSkillDir({ FOREMAN_SKILL_SRC: dir }, os.tmpdir())).toBe(dir);
    expect(
      bundledSkillDir({ FOREMAN_SKILL_SRC: path.join(dir, "does-not-exist") }, os.tmpdir()),
    ).toBeUndefined();
  });
});

describe("installSkill", () => {
  it("installs into a missing target and refuses without force when present", () => {
    const base = mkdtempSync(path.join(os.tmpdir(), "foreman-inst-"));
    const src = path.join(base, "src");
    const target = path.join(base, "target");
    writeTree(src, { "SKILL.md": "# New Skill\n", "references/routing.md": "# Routing\n" });

    expect(installSkill({ src, target })).toEqual({ result: "installed" });
    expect(readFileSync(path.join(target, "SKILL.md"), "utf8")).toBe("# New Skill\n");

    writeFileSync(path.join(target, "SKILL.md"), "# Stale\n", "utf8");
    expect(installSkill({ src, target })).toEqual({ result: "exists" });
    expect(readFileSync(path.join(target, "SKILL.md"), "utf8")).toBe("# Stale\n");
  });

  it("with force replaces stale text, carries learned blocks (including orphan files), drops hand edits, and reports count", () => {
    const base = mkdtempSync(path.join(os.tmpdir(), "foreman-force-"));
    const src = path.join(base, "src");
    const target = path.join(base, "target");
    writeTree(src, {
      "SKILL.md": "# Gemini 4 Hydrogen\n",
      "references/routing.md": "# Routing\n\nShipped rule.\n",
      "references/models.md": "# Models",
    });
    writeTree(target, {
      "SKILL.md": "# Gemini 3.8 Flash\n\nHand edit to drop.\n",
      "references/routing.md":
        "# Old Routing\n\nHand edit to drop.\n" +
        formatPromoted("Split large tasks.", "2026-10-30") +
        formatPromoted("Check lockfile\nbefore npm ci.", "2026-11-15"),
      "references/models.md": "# Old Models\n" + formatPromoted("Use high.", "2026-11-20"),
      "references/retired.md": "# Retired\n" + formatPromoted("Legacy lesson.", "2026-10-20"),
    });

    const res = installSkill({ src, target, force: true });
    expect(res).toEqual({ result: "updated", carried: 4 });

    expect(readFileSync(path.join(target, "SKILL.md"), "utf8")).toBe("# Gemini 4 Hydrogen\n");
    expect(existsSync(path.join(target, "references/models.md"))).toBe(true);

    const routing = readFileSync(path.join(target, "references/routing.md"), "utf8");
    expect(routing).toContain("Shipped rule.");
    expect(routing).not.toContain("Hand edit to drop.");
    expect(routing).toContain("- Split large tasks. _(learned 2026-10-30)_");
    expect(routing).toContain("- Check lockfile\nbefore npm ci. _(learned 2026-11-15)_");

    const models = readFileSync(path.join(target, "references/models.md"), "utf8");
    expect(learnedBlocks(models)).toEqual(["- Use high. _(learned 2026-11-20)_"]);

    const retired = readFileSync(path.join(target, "references/retired.md"), "utf8");
    expect(retired).not.toContain("# Retired");
    expect(retired).toContain("- Legacy lesson. _(learned 2026-10-20)_");
    expect(skillDrift(src, target)).toEqual([]);
  });
});

describe("skillDrift", () => {
  it("returns empty for identical copies or copies with only learned blocks added", () => {
    const base = mkdtempSync(path.join(os.tmpdir(), "foreman-drift-"));
    const bundled = path.join(base, "bundled");
    const installed = path.join(base, "installed");
    writeTree(bundled, {
      "SKILL.md": "# Skill\n",
      "references/models.md": "# Models\n",
      "references/routing.md": "# Routing\n",
    });
    writeTree(installed, {
      "SKILL.md": "# Skill\r\n",
      "references/models.md": "# Models\n",
      "references/routing.md": "# Routing\n" + formatPromoted("Promoted rule.", "2026-12-01"),
      "references/extra-learned.md": formatPromoted("Orphan rule.", "2026-12-01"),
    });

    expect(skillDrift(bundled, installed)).toEqual([]);
  });

  it("lists modified files, missing files, and non-learned extra files", () => {
    const base = mkdtempSync(path.join(os.tmpdir(), "foreman-drift2-"));
    const bundled = path.join(base, "bundled");
    const installed = path.join(base, "installed");
    writeTree(bundled, {
      "SKILL.md": "# Skill\n",
      "references/models.md": "# Hydrogen\n",
      "references/new-ref.md": "# New\n",
    });
    writeTree(installed, {
      "SKILL.md": "# Skill\n",
      "references/models.md": "# Flash\n",
      "references/hand-added.md": "# Custom\n",
    });

    expect(skillDrift(bundled, installed)).toEqual([
      "references/hand-added.md",
      "references/models.md",
      "references/new-ref.md",
    ]);
  });
});
