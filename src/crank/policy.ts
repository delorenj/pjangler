// Crank v2 policy (PJAN-214): WHETHER and HOW OFTEN agent sessions in a project get cranked.
//
// Two layers, resolved with provenance like the notebook block:
//   - the project's `.project.json` `crank` block   { enabled, interval, goal, prompt, rules }
//   - the install's `$XDG_CONFIG_HOME/33god/crank.toml` (enabled_by_default, default_interval, …)
// A project block value always wins; an absent one falls back to the global file, then to the
// built-in default. Unknown keys in either layer are preserved, so later fields (triggers,
// alerts) can land without a migration.
//
// The project block is the standing opt-in for every interactive agent session that starts in
// the project (recorded against I-8 AD-3 on 2026-11-18). A session is never cranked because of
// a tab name or a pane: see ./binding for the session-keyed half.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";

export { nextFire } from "./schedule";

/** The radio choices the TUI and the `enable` picker offer. Any `<N>m|<N>h|1d` is accepted on the CLI. */
export const CRANK_INTERVAL_CHOICES = ["5m", "15m", "1h", "6h", "1d"] as const;
export const DEFAULT_INTERVAL = "5m";
/** Shown when no goal is set; the crank engine holds the real default. */
export const DEFAULT_GOAL_NOTE = "after your prompt is done: the launch finish line, else the next tickets on the board";
const DEFAULT_ZELLIJ_SESSION = "Workspace";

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
  /** True when the project block exists at all (even `{}`). */
  declared: boolean;
}

export class CrankPolicyError extends Error {}

// ---------------------------------------------------------------------------
// Interval
// ---------------------------------------------------------------------------

/** Normalised interval (`15m`, `2h`, `1d`) or undefined. Candybar's floor is one minute. */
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

export function intervalSeconds(interval: string): number {
  const n = Number(interval.slice(0, -1));
  const unit = interval.slice(-1);
  return unit === "m" ? n * 60 : unit === "h" ? n * 3600 : 86400;
}

/** Small stable hash, used to stagger cranks so N sessions do not all fire on the same minute. */
export function stagger(seed: string, modulo: number): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
  return h % modulo;
}

/** The 5-field cron for an interval, phase-shifted by `seed` (Candybar rejects hashed H fields). */
export function intervalCron(interval: string, seed: string): string {
  const norm = normaliseInterval(interval);
  if (!norm) throw new CrankPolicyError(`not an interval: "${interval}" (use <N>m, <N>h or 1d)`);
  const n = Number(norm.slice(0, -1));
  const unit = norm.slice(-1);
  const minute = stagger(seed, 60);
  if (unit === "m") {
    if (n === 1) return "* * * * *";
    return `${minute % n}-59/${n} * * * *`;
  }
  if (unit === "h") {
    if (n === 1) return `${minute} * * * *`;
    return `${minute} ${stagger(`${seed}:h`, n)}-23/${n} * * *`;
  }
  return `${minute} ${9 + stagger(`${seed}:d`, 10)} * * *`;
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

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function resolvePolicy(project: CrankProjectBlock | undefined, global: CrankGlobalConfig, globalPath = globalConfigPath()): EffectiveCrankPolicy {
  const block = project ?? {};
  const enabled: [boolean, ValueSource] = typeof block.enabled === "boolean"
    ? [block.enabled, "project"]
    : typeof global.enabled_by_default === "boolean" ? [global.enabled_by_default, "global"] : [false, "default"];
  const projectInterval = normaliseInterval(block.interval);
  const globalInterval = normaliseInterval(global.default_interval);
  const interval: [string, ValueSource] = projectInterval
    ? [projectInterval, "project"]
    : globalInterval ? [globalInterval, "global"] : [DEFAULT_INTERVAL, "default"];
  const prompt = str(block.prompt) ? ([str(block.prompt), "project"] as const) : str(global.prompt) ? ([str(global.prompt), "global"] as const) : undefined;
  const own = str(block.goal) ?? str(block.target);
  const goal = own ? ([own, "project"] as const) : str(global.goal) ? ([str(global.goal), "global"] as const) : undefined;
  return {
    enabled: enabled[0],
    enabledSource: enabled[1],
    interval: interval[0],
    intervalSource: interval[1],
    prompt: prompt?.[0],
    promptSource: prompt?.[1],
    goal: goal?.[0],
    goalSource: goal?.[1],
    rules: Array.isArray(block.rules) ? block.rules.filter((rule): rule is string => typeof rule === "string" && rule.trim() !== "") : [],
    zellijSession: str(global.zellij_session) ?? process.env.ZCRANK_SESSION?.trim() ?? DEFAULT_ZELLIJ_SESSION,
    globalPath,
    declared: project !== undefined,
  };
}

export function loadPolicy(root: string, globalPath = globalConfigPath()): EffectiveCrankPolicy {
  return resolvePolicy(readProjectBlock(root), readGlobalConfig(globalPath), globalPath);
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
