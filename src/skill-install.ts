import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BLANK_LINE = /\r?\n[ \t]*\r?\n/;
const LEARNED_SUFFIX = /_\(learned \d{4}-\d{2}-\d{2}\)_$/;

export type InstallSkillResult =
  { result: "installed" } | { result: "exists" } | { result: "updated"; carried: number };

export function bundledSkillDir(env: NodeJS.ProcessEnv, cwd: string): string | undefined {
  const override = env.FOREMAN_SKILL_SRC;
  if (override) {
    return existsSync(override) ? override : undefined;
  }
  const candidate = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../skills/gemini-delegation",
  );
  if (existsSync(candidate)) {
    return candidate;
  }
  const fallback = path.join(cwd, "skills", "gemini-delegation");
  return existsSync(fallback) ? fallback : undefined;
}

function asLearnedBlock(paragraph: string): string | undefined {
  const normalized = paragraph.replace(/\r\n/g, "\n").trim();
  if (normalized.startsWith("- ") && LEARNED_SUFFIX.test(normalized)) {
    return normalized;
  }
  return undefined;
}

export function learnedBlocks(text: string): string[] {
  return text
    .split(BLANK_LINE)
    .map(asLearnedBlock)
    .filter((b): b is string => b !== undefined);
}

export function stripLearned(text: string): string {
  return text
    .split(BLANK_LINE)
    .filter((p) => asLearnedBlock(p) === undefined)
    .join("\n\n");
}

function listMarkdownFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string, relPrefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        out.push(rel);
      }
    }
  };
  walk(root, "");
  return out.sort();
}

function normalizeText(text: string): string {
  return text.replace(/\r\n/g, "\n").trimEnd();
}

export function installSkill(opts: {
  src: string;
  target: string;
  force?: boolean;
}): InstallSkillResult {
  if (!existsSync(opts.target)) {
    mkdirSync(path.dirname(opts.target), { recursive: true });
    cpSync(opts.src, opts.target, { recursive: true });
    return { result: "installed" };
  }
  if (!opts.force) {
    return { result: "exists" };
  }

  const carriedByFile = new Map<string, string[]>();
  let carried = 0;
  for (const rel of listMarkdownFiles(opts.target)) {
    const content = readFileSync(path.join(opts.target, ...rel.split("/")), "utf8");
    const blocks = learnedBlocks(content);
    if (blocks.length > 0) {
      carriedByFile.set(rel, blocks);
      carried += blocks.length;
    }
  }

  rmSync(opts.target, { recursive: true, force: true });
  mkdirSync(path.dirname(opts.target), { recursive: true });
  cpSync(opts.src, opts.target, { recursive: true });

  for (const [rel, blocks] of carriedByFile) {
    const dest = path.join(opts.target, ...rel.split("/"));
    mkdirSync(path.dirname(dest), { recursive: true });
    let prefix = "";
    if (existsSync(dest)) {
      const existing = readFileSync(dest, "utf8");
      if (existing.length > 0 && !existing.endsWith("\n")) {
        prefix = "\n";
      }
    }
    const addition = prefix + blocks.map((b) => `\n${b}\n`).join("");
    appendFileSync(dest, addition, "utf8");
  }

  return { result: "updated", carried };
}

export function skillDrift(bundled: string, installed: string): string[] {
  const bundledFiles = new Set(listMarkdownFiles(bundled));
  const installedFiles = new Set(listMarkdownFiles(installed));
  const allRel = Array.from(new Set([...bundledFiles, ...installedFiles])).sort();
  const diff: string[] = [];

  for (const rel of allRel) {
    const inBundled = bundledFiles.has(rel);
    const inInstalled = installedFiles.has(rel);
    if (inBundled && !inInstalled) {
      diff.push(rel);
      continue;
    }
    if (!inBundled && inInstalled) {
      const instText = readFileSync(path.join(installed, ...rel.split("/")), "utf8");
      if (learnedBlocks(instText).length === 0 || normalizeText(stripLearned(instText)) !== "") {
        diff.push(rel);
      }
      continue;
    }
    const bunText = readFileSync(path.join(bundled, ...rel.split("/")), "utf8");
    const instText = readFileSync(path.join(installed, ...rel.split("/")), "utf8");
    if (normalizeText(stripLearned(instText)) !== normalizeText(bunText)) {
      diff.push(rel);
    }
  }

  return diff;
}
