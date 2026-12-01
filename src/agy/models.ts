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
