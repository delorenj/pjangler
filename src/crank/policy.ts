// The crank settings pj writes: a project's `.project.json` `crank` block and the install's
// `$XDG_CONFIG_HOME/33god/crank.toml`. Which value wins, and what every fire goes by, is answered by
// `crank policy` (delorenj/crank); loadPolicy asks it.
//
// Unknown keys in either file are kept, so a later field can land without a migration.
//
// The project block is the standing opt-in for every interactive agent session that starts in the
// project (recorded against I-8 AD-3 on 2026-11-18).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { CrankPolicyError, crankJson } from "./command";

/** The radio choices the TUI and the `enable` picker offer. Any `<N>m|<N>h|1d` is accepted on the CLI. */
export const CRANK_INTERVAL_CHOICES = ["5m", "15m", "1h", "6h", "1d"] as const;
/** Shown when no goal is set; the crank engine holds the real default. */
export const DEFAULT_GOAL_NOTE = "after your prompt is done: the launch finish line, else the next tickets on the board";

export interface CrankProjectBlock {
  [key: string]: unknown;
  enabled?: boolean;
  interval?: string;
  /** Guidance for the crank agent: how to steer agents in this project. */
  prompt?: string;
  /** What to keep a session working on once the operator's own prompt is done. Unset: the launch
   *  finish line, then the global goal, then "implement the next tickets on the board". */
  goal?: string;
  /** The older name of `goal`, still read. */
  target?: string;
  rules?: string[];
}

export interface CrankGlobalConfig {
  [key: string]: unknown;
  enabled_by_default?: boolean;
  default_interval?: string;
  /** The one zellij session cranks may drive. */
  zellij_session?: string;
  /** Fallback guidance for projects whose block has no prompt. */
  prompt?: string;
  /** Standing goal for projects with no goal and no launch finish line. The crank engine reads it. */
  goal?: string;
  /** Cranks in a row with the same activity before the crank agent must judge drift (engine default 4). */
  drift_streak?: number;
}

export type ValueSource = "project" | "global" | "default";

export interface EffectiveCrankPolicy {
  enabled: boolean;
  enabledSource: ValueSource;
  interval: string;
  intervalSource: ValueSource;
  prompt?: string;
  promptSource?: ValueSource;
  /** Absent means the crank engine picks: launch finish line, else the board. */
  goal?: string;
  goalSource?: ValueSource;
  rules: string[];
  zellijSession: string;
  globalPath: string;
  /** What a project without its own interval gets. */
  globalInterval: string;
  /** True when the project block exists at all (even `{}`). */
  declared: boolean;
}

// ---------------------------------------------------------------------------
// Interval
// ---------------------------------------------------------------------------

/** Normalised interval (`15m`, `2h`, `1d`) or undefined. Candybar's floor is one minute. crank's
 *  policy.py reads by the same grammar: keep the test cases the same. */
export function normaliseInterval(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const match = /^\s*(\d+)\s*(m|min|h|hr|d|day)\s*$/i.exec(raw);
  if (!match) return undefined;
  const n = Number(match[1]);
  const unit = (match[2] ?? "").toLowerCase().charAt(0);
  if (unit === "m" && n >= 1 && n <= 59) return `${n}m`;
  if (unit === "h" && n >= 1 && n <= 23) return `${n}h`;
  if (unit === "d" && n === 1) return "1d";
  return undefined;
}

// ---------------------------------------------------------------------------
// Global config ($XDG_CONFIG_HOME/33god/crank.toml)
// ---------------------------------------------------------------------------

export function globalConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME?.trim() || join(env.HOME?.trim() || homedir(), ".config");
  return join(base, "33god", "crank.toml");
}

export function readGlobalConfig(path = globalConfigPath()): CrankGlobalConfig {
  if (!existsSync(path)) return {};
  try {
    const parsed = parseToml(readFileSync(path, "utf8"));
    return parsed as CrankGlobalConfig;
  } catch (error) {
    throw new CrankPolicyError(`${path} is not valid TOML: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function atomicWrite(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}

export function writeGlobalConfig(config: CrankGlobalConfig, path = globalConfigPath()): void {
  const header = "# Crank install defaults (pj crank config --global). Project .project.json `crank` blocks override these.\n";
  atomicWrite(path, header + stringifyToml(config) + "\n");
}

// ---------------------------------------------------------------------------
// Project block (.project.json `crank`)
// ---------------------------------------------------------------------------

export function projectManifestPath(root: string): string {
  return join(root, ".project.json");
}

export function readProjectBlock(root: string): CrankProjectBlock | undefined {
  const path = projectManifestPath(root);
  const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  const block = manifest.crank;
  if (block === undefined) return undefined;
  if (block === null || typeof block !== "object" || Array.isArray(block)) {
    throw new CrankPolicyError(`${path}: "crank" must be an object`);
  }
  return block as CrankProjectBlock;
}

/** Apply `edit` to the block (undefined removes it) and rewrite .project.json, keeping its key order. */
export function updateProjectBlock(root: string, edit: (block: CrankProjectBlock) => CrankProjectBlock | undefined): CrankProjectBlock | undefined {
  const path = projectManifestPath(root);
  const text = readFileSync(path, "utf8");
  const manifest = JSON.parse(text) as Record<string, unknown>;
  const current = (manifest.crank && typeof manifest.crank === "object" ? { ...(manifest.crank as CrankProjectBlock) } : {}) as CrankProjectBlock;
  const next = edit(current);
  if (next === undefined || Object.keys(next).length === 0) delete manifest.crank;
  else manifest.crank = next;
  const indent = /^\{\n(\s+)"/.exec(text)?.[1] ?? "  ";
  atomicWrite(path, JSON.stringify(manifest, null, indent) + "\n");
  return next;
}

/** Whether, how often and towards what this project is cranked, and where each value came from. */
export function loadPolicy(root: string): Promise<EffectiveCrankPolicy> {
  return crankJson(["policy", "--root", root]);
}

// ---------------------------------------------------------------------------
// `pj crank config` key editing
// ---------------------------------------------------------------------------

export const PROJECT_KEYS = ["enabled", "interval", "goal", "prompt", "rules"] as const;
export const GLOBAL_KEYS = ["enabled_by_default", "default_interval", "zellij_session", "goal", "prompt", "drift_streak"] as const;

function parseBool(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  if (["true", "on", "yes", "1"].includes(v)) return true;
  if (["false", "off", "no", "0"].includes(v)) return false;
  throw new CrankPolicyError(`expected true/false, got "${raw}"`);
}

/** Typed value for a key, or a CrankPolicyError naming what is wrong. */
export function coerceValue(key: string, raw: string): unknown {
  switch (key) {
    case "enabled":
    case "enabled_by_default":
      return parseBool(raw);
    case "interval":
    case "default_interval": {
      const norm = normaliseInterval(raw);
      if (!norm) throw new CrankPolicyError(`"${raw}" is not an interval (use <N>m with N<=59, <N>h with N<=23, or 1d)`);
      return norm;
    }
    case "drift_streak": {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 2 || n > 50) throw new CrankPolicyError("drift_streak must be an integer 2-50");
      return n;
    }
    case "rules": {
      const trimmed = raw.trim();
      if (trimmed.startsWith("[")) {
        const parsed = JSON.parse(trimmed) as unknown;
        if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) throw new CrankPolicyError("rules must be a JSON array of strings");
        return parsed;
      }
      return trimmed.split(/\n|;/).map((rule) => rule.trim()).filter(Boolean);
    }
    default:
      return raw;
  }
}
