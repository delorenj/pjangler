import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { changedTreePaths, snapshotTree } from "../utils/tree-diff";
import type { AuditFinding, Context, MigrationRuleResult, RecipeOwnedCheck } from "./rules";

/**
 * fleet.krebs-scope: every repo with a linked Plane board gets a Krebs scope.
 *
 * A Krebs scope is a row in ~/.hermes/agents-registry.yaml with a plane block
 * naming the board. Two owners, and pjangler is neither:
 *
 *   - Krebs decides who is eligible. `krebs coverage --repo <path> --json` answers
 *     covered / exempt / uncovered from its own scopesFromRegistry and exemption
 *     lists. Nothing of those lists is copied here.
 *   - Flume hires. `flume hire pm --yes --skip-telegram` in the repo writes
 *     agents/hermes/pm, updates .project.json agents and appends the registry row
 *     (PJAN-133 moved the workforce out of pjangler).
 *
 * pjangler only orchestrates: audit asks Krebs, migrate calls Flume and asks
 * Krebs again. Success is the registry row existing afterwards, never Flume's
 * exit code: its closing machine-wide audit can fail for reasons that have
 * nothing to do with this repo.
 *
 * PJ_SKIP_KREBS_SCOPE=1 turns the rule, and `pj init`'s optional phase, off.
 * The test harness pins it so no suite can reach a real krebs or flume.
 */
export const KREBS_SCOPE_RULE_ID = "fleet.krebs-scope";
const KREBS_SCOPE_TITLE = "Krebs scope";
export const KREBS_SCOPE_SKIP_ENV = "PJ_SKIP_KREBS_SCOPE";

const KREBS_TIMEOUT_MS = 30_000;
const FLUME_TIMEOUT_MS = 300_000;
const FLUME_ARGS = ["hire", "pm", "--yes", "--skip-telegram"] as const;

const krebsBin = (): string => process.env.KREBS_BIN?.trim() || "krebs";
const flumeBin = (): string => process.env.FLUME_BIN?.trim() || "flume";

export const krebsScopeDisabled = (): boolean => process.env[KREBS_SCOPE_SKIP_ENV]?.trim() === "1";

type Coverage =
  | { kind: "skip"; summary: string }
  | { kind: "covered"; board: string; agent: string }
  | { kind: "exempt"; board: string; reason: string }
  | { kind: "uncovered"; board: string; reason: string }
  | { kind: "error"; summary: string; details: string[] };

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/** The last lines of a tool's combined output: enough to say why, short enough for a report. */
function tail(...streams: (string | null | undefined)[]): string[] {
  return streams
    .join("\n")
    .replace(ANSI, "")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim())
    .slice(-12)
    .map((line) => (line.length > 300 ? `${line.slice(0, 299)}…` : line));
}

/**
 * Does this repo need Krebs to be asked at all? Only an ACTIVE project that
 * binds a board is a question: anything else has nothing to cover.
 */
function pending(repoRoot: string): { ask: true } | { ask: false; summary: string } {
  if (krebsScopeDisabled()) return { ask: false, summary: `skipped: ${KREBS_SCOPE_SKIP_ENV}=1` };
  const path = join(repoRoot, ".project.json");
  if (!existsSync(path)) return { ask: false, summary: "no .project.json: nothing binds a board here" };
  let manifest: Record<string, unknown>;
  try {
    manifest = record(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    // An unreadable manifest is sot.project-json's finding, not this rule's.
    return { ask: false, summary: ".project.json is unreadable; sot.project-json reports it" };
  }
  const status = text(manifest.status) || "active";
  if (status !== "active") return { ask: false, summary: `project status is ${status}; only active projects get a Krebs scope` };
  if (!text(record(manifest.ticket_provider).board_id)) return { ask: false, summary: "no board is linked (no ticket_provider.board_id)" };
  return { ask: true };
}

/** One `krebs coverage --repo <repo> --json` call. Never throws. */
function askKrebs(repoRoot: string): Coverage {
  const bin = krebsBin();
  const result = spawnSync(bin, ["coverage", "--repo", repoRoot, "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
    shell: false,
    timeout: KREBS_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) {
    const missing = (result.error as NodeJS.ErrnoException).code === "ENOENT";
    return {
      kind: "error",
      summary: missing ? `${bin} not found on PATH (set KREBS_BIN)` : `${bin} failed to run: ${result.error.message}`,
      details: [],
    };
  }
  let body: Record<string, unknown> | undefined;
  try {
    body = record(JSON.parse((result.stdout || "").trim()));
  } catch {
    body = undefined;
  }
  if (!body) {
    return { kind: "error", summary: `krebs coverage printed no JSON (exit ${result.status ?? "?"})`, details: tail(result.stdout, result.stderr) };
  }
  if (body.ok !== true) {
    return { kind: "error", summary: `krebs coverage failed: ${text(body.error) || `exit ${result.status ?? "?"}`}`, details: [] };
  }
  const entry = record(Array.isArray(body.entries) ? body.entries[0] : undefined);
  const board = text(entry.board) || "?";
  const reason = text(entry.reason);
  switch (entry.status) {
    case "covered":
      return { kind: "covered", board, agent: text(entry.agent) || reason };
    case "exempt":
      return { kind: "exempt", board, reason };
    case "uncovered":
      return { kind: "uncovered", board, reason };
    default:
      return { kind: "error", summary: `krebs coverage answered with an unknown status (${JSON.stringify(entry.status)})`, details: [] };
  }
}

function coverage(repoRoot: string): Coverage {
  const gate = pending(repoRoot);
  return gate.ask ? askKrebs(repoRoot) : { kind: "skip", summary: gate.summary };
}

export interface KrebsScopeOutcome {
  status: MigrationRuleResult["status"];
  summary: string;
  details: string[];
  changedFiles: string[];
  wroteNothing: boolean;
}

/**
 * The migrate half, and `pj init`'s optional phase: hire a PM through Flume when
 * Krebs says the repo is uncovered, then ask Krebs again.
 *
 * `applied` only when coverage now says covered. Flume's exit code is never
 * consulted (its closing machine-wide audit can be red for reasons unrelated to
 * this repo); when coverage does not confirm, the tail of Flume's output says
 * why. A dry run plans and runs nothing.
 */
export function ensureKrebsScope(ctx: Pick<Context, "repoRoot" | "dryRun">): KrebsScopeOutcome {
  const repoRoot = resolve(ctx.repoRoot);
  const outcome = (status: KrebsScopeOutcome["status"], summary: string, details: string[] = [], changedFiles: string[] = []): KrebsScopeOutcome =>
    ({ status, summary, details, changedFiles, wroteNothing: changedFiles.length === 0 });

  const before = coverage(repoRoot);
  switch (before.kind) {
    case "skip":
      return outcome("skipped", before.summary);
    case "exempt":
      return outcome("skipped", `exempt from Krebs: ${before.reason}`);
    case "covered":
      return outcome("noop", `board ${before.board} already has a Krebs scope (${before.agent})`);
    case "error":
      return outcome("blocked", before.summary, before.details);
    case "uncovered":
      break;
  }

  const command = `${flumeBin()} ${FLUME_ARGS.join(" ")}`;
  if (ctx.dryRun) {
    return outcome("applied", `would run \`${command}\` in the repo to give board ${before.board} a Krebs scope`, [before.reason, "dry run: nothing was run"]);
  }

  const roots = ["agents", ".project.json"];
  const snapshot = snapshotTree(repoRoot, { roots, tolerateUnreadable: true });
  const hire = spawnSync(flumeBin(), [...FLUME_ARGS], {
    cwd: repoRoot,
    encoding: "utf8",
    shell: false,
    timeout: FLUME_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  let changedFiles: string[] = [];
  try { changedFiles = changedTreePaths(repoRoot, snapshot, snapshotTree(repoRoot, { roots, tolerateUnreadable: true })); }
  catch { /* the inventory is best effort */ }

  const after = askKrebs(repoRoot);
  if (after.kind === "covered") {
    return outcome("applied", `hired ${after.agent}: board ${after.board} now has a Krebs scope`, [`${command} (exit ${hire.status ?? "?"}; confirmed by krebs coverage)`], changedFiles);
  }

  const why = hire.error
    ? ((hire.error as NodeJS.ErrnoException).code === "ENOENT" ? `${flumeBin()} not found on PATH (set FLUME_BIN)` : `${flumeBin()} failed to run: ${hire.error.message}`)
    : `${command} exited ${hire.status ?? "?"} and krebs coverage still does not show a scope`;
  const confirmation = after.kind === "error" ? `krebs coverage: ${after.summary}` : after.kind === "uncovered" ? `krebs coverage: ${after.reason}` : `krebs coverage: ${after.kind}`;
  return outcome(changedFiles.length ? "partial" : "blocked", why, [confirmation, ...tail(hire.stdout, hire.stderr)], changedFiles);
}

export function createFleetChecks(): RecipeOwnedCheck[] {
  const base = { id: KREBS_SCOPE_RULE_ID, title: KREBS_SCOPE_TITLE };
  return [
    {
      ...base,
      audit: (ctx: Context): AuditFinding => {
        const found = coverage(resolve(ctx.repoRoot));
        switch (found.kind) {
          case "skip":
            return { ...base, status: "skip", summary: found.summary, details: [], fixable: false };
          case "covered":
            return { ...base, status: "pass", summary: `board ${found.board} has a Krebs scope (${found.agent})`, details: [], fixable: false };
          case "exempt":
            return { ...base, status: "skip", summary: `exempt from Krebs: ${found.reason}`, details: [], fixable: false };
          case "uncovered":
            return {
              ...base,
              status: "warn",
              summary: `no Krebs scope owns board ${found.board}`,
              details: [found.reason, `Run pj migrate ${KREBS_SCOPE_RULE_ID} to hire the repo's PM (flume hire pm); Krebs then dispatches its tickets.`].filter(Boolean),
              fixable: true,
            };
          case "error":
            return {
              ...base,
              status: "warn",
              summary: `could not tell whether a Krebs scope owns the board: ${found.summary}`,
              details: found.details,
              fixable: false,
            };
        }
      },
      migrate: (ctx: Context, _finding: AuditFinding): MigrationRuleResult => {
        const result = ensureKrebsScope(ctx);
        return { ...base, ...result };
      },
    },
  ];
}
