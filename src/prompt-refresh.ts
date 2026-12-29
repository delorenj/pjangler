#!/usr/bin/env node
// `dist/prompt-refresh.js <root> <cachePath>` — the detached half of the
// pjangler prompt's 33GOD pipeline segments (see ./prompt-pipeline.ts).
//
// `pjangler-prompt` spawns this, unref'd, whenever its cache is stale, and never
// waits for it. It computes the slow facts and atomically replaces the
// cache file, then releases the lock the prompt took:
//
//   candybars  GET $CANDYBAR_API_URL/candybars (default http://127.0.0.1:8700),
//              counting registered (non-archived) rows in the whole registry and
//              those tagged `project:<repo>`. <repo> is candybar's own project
//              name: the main checkout's basename, so a linked worktree counts
//              as its repo (candybar/src/candybar/project.py, find_project).
//   identity   The project PM's company identity: `flume identity manifest <pm> --json` ($FLUME_BIN,
//              default `flume` on PATH), reduced to the manifest version and required points held.
//
// A fact that cannot be read is written as null and the prompt hides that
// segment. It is never guessed.

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { PIPELINE_CACHE_VERSION, type CandybarCounts, type IdentitySummary, type PipelineCache } from "./prompt-pipeline";
import { readProjectManifest, readProjectPm } from "./prompt-pm";

const CANDYBAR_DEFAULT_API_URL = "http://127.0.0.1:8700";
const CANDYBAR_TIMEOUT_MS = 3_000;
/** `flume identity manifest` is a local read (~0.4s cold); past this it is treated as unknown. */
const IDENTITY_TIMEOUT_MS = 5_000;
const PROJECT_TAG_PREFIX = "project:";
const CANDYBARS_DIR = ".candybars";
const CANDYBAR_PROJECT_FILE = ".candybar.toml";
/** Cache files nobody has refreshed for this long belong to dead panes/sessions and are swept. */
const CACHE_SWEEP_AFTER_MS = 24 * 3600_000;

function git(cwd: string, ...args: string[]): string | undefined {
  try {
    const out = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 10_000 });
    const value = (out.stdout ?? "").trim();
    return out.status === 0 && value ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Candybar's project name for `dir` — a port of candybar/src/candybar/project.py find_project +
 * _git_project_name, so the `project:<name>` tag we count is the one candybar writes. Keep in sync.
 *   - in git: the toplevel's basename, except a linked worktree takes its main checkout's name
 *     (`--git-common-dir` is `<main>/.git`), a bare repo's worktree takes `<bare>` minus `.git`,
 *     and a submodule (`.git/modules/<name>`) keeps its toplevel basename;
 *   - outside git: the nearest ancestor holding `.candybars/` or `.candybar.toml`, else none.
 */
export function candybarProjectName(dir: string): string | undefined {
  let here: string;
  try {
    here = realpathSync(dir);
  } catch {
    return undefined;
  }
  const top = git(here, "rev-parse", "--show-toplevel");
  if (top) {
    const topName = basename(top);
    const common = git(here, "rev-parse", "--path-format=absolute", "--git-common-dir");
    if (!common) return topName;
    let name: string;
    if (basename(common) === ".git") name = basename(dirname(common));
    else if (basename(dirname(common)) === "modules") return topName;
    else name = basename(common).replace(/\.git$/, "");
    return name && name !== topName ? name : topName;
  }
  for (let candidate = here; ; candidate = dirname(candidate)) {
    if (isDir(join(candidate, CANDYBARS_DIR)) || isFile(join(candidate, CANDYBAR_PROJECT_FILE))) return basename(candidate);
    if (dirname(candidate) === candidate) return undefined;
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Count registered (non-archived) rows overall and for one project tag. Pure. */
export function countCandybars(rows: unknown, projectName: string | undefined): CandybarCounts | null {
  if (!Array.isArray(rows)) return null;
  // No candybar project here => nothing can be tagged for it; the registry total still counts.
  const tag = projectName ? `${PROJECT_TAG_PREFIX}${projectName}` : undefined;
  let total = 0;
  let project = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as { archived?: unknown; tags?: unknown };
    if (r.archived === true) continue;
    total++;
    if (tag && Array.isArray(r.tags) && r.tags.includes(tag)) project++;
  }
  return { project, total };
}

export async function readCandybars(root: string, env: NodeJS.ProcessEnv = process.env): Promise<CandybarCounts | null> {
  const base = (env.CANDYBAR_API_URL || CANDYBAR_DEFAULT_API_URL).replace(/\/+$/, "");
  try {
    const response = await fetch(`${base}/candybars`, { signal: AbortSignal.timeout(CANDYBAR_TIMEOUT_MS) });
    if (!response.ok) return null;
    return countCandybars(await response.json(), candybarProjectName(root));
  } catch {
    return null;
  }
}

export function writeCacheAtomically(cachePath: string, cache: PipelineCache): void {
  mkdirSync(dirname(cachePath), { recursive: true });
  const tmp = `${cachePath}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(cache));
    renameSync(tmp, cachePath);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // never written
    }
    throw error;
  }
}

/** Delete cache/lock/tmp files in `dir` untouched for CACHE_SWEEP_AFTER_MS (dead panes, old sessions). */
export function sweepCacheDir(dir: string, nowMs: number = Date.now(), keep?: string): number {
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!/^[0-9a-f]{16}\.json(\.lock|\.\d+\.tmp)?$/.test(name)) continue;
    const path = join(dir, name);
    if (path === keep) continue;
    try {
      if (nowMs - statSync(path).mtimeMs > CACHE_SWEEP_AFTER_MS) {
        unlinkSync(path);
        removed++;
      }
    } catch {
      // raced with another sweeper
    }
  }
  return removed;
}

/**
 * The project PM's company identity from `flume identity manifest <pm> --json` (local evidence only, ~0.4s).
 * null = unknown: no PM, Flume missing, slow or answering something else. A PM Flume does not know is a known
 * answer, `{ enrolled: false }`, because an employee nobody hired has no identity.
 */
export function readPmIdentity(root: string, env: NodeJS.ProcessEnv = process.env): IdentitySummary | null {
  const { slug, agents } = readProjectManifest(root);
  const pm = readProjectPm(root, slug, agents);
  if (!pm) return null;
  const result = spawnSync(env.FLUME_BIN || "flume", ["identity", "manifest", pm.agentId, "--json"], {
    encoding: "utf8",
    timeout: IDENTITY_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "ignore"],
    env,
  });
  let out: Record<string, any>;
  try {
    out = JSON.parse(result.stdout ?? "");
  } catch {
    return null;
  }
  if (out?.ok === false && typeof out.error === "string" && /^Employee not found/.test(out.error)) return { enrolled: false };
  if (out?.ok !== true || result.status !== 0) return null;
  if (out.enrolled === false) return { enrolled: false };
  const version = out.manifest?.version;
  if (out.enrolled !== true || !Number.isInteger(version) || !Number.isInteger(out.satisfied) || !Number.isInteger(out.total)) return null;
  const status = typeof out.status === "string" && out.status !== "active" && /^[a-z]{1,16}$/.test(out.status) ? { status: out.status } : {};
  return { enrolled: true, version, satisfied: out.satisfied, total: out.total, ...status };
}

async function main(): Promise<void> {
  const [root, cachePath] = process.argv.slice(2);
  if (!root || !cachePath) return;
  try {
    const candybars = await readCandybars(root);
    const identity = readPmIdentity(root);
    writeCacheAtomically(cachePath, { v: PIPELINE_CACHE_VERSION, writtenAtMs: Date.now(), root, candybars, identity });
    sweepCacheDir(dirname(cachePath), Date.now(), cachePath);
  } catch {
    // A refresher that fails leaves the old cache; the prompt ages it out.
  } finally {
    try {
      unlinkSync(`${cachePath}.lock`);
    } catch {
      // already gone
    }
  }
}

if (process.argv[1] && /prompt-refresh\.js$/.test(process.argv[1])) void main();
