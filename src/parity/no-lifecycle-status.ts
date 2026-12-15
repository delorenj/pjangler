import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { migrateStatusFile } from "./status-handoff";
import type { AuditFinding, Context, MigrationRuleResult, RecipeOwnedCheck } from "./rules";

/**
 * `project.no-lifecycle-status` (PJAN-251): strip the retired project lifecycle field from `.project.json`.
 *
 * Targets only the top-level field with a lossless edit. A retained recovery
 * inode protects writes from descriptors opened before the handoff; see the
 * status recovery documentation for reconciliation and cleanup.
 */
export const NO_LIFECYCLE_STATUS_ID = "project.no-lifecycle-status";
const TITLE = "No project lifecycle status in .project.json";
const MANIFEST = ".project.json";

type State =
  | { kind: "absent" }
  | { kind: "invalid"; problem: string }
  | { kind: "clean" }
  | { kind: "legacy"; manifest: Record<string, unknown>; value: unknown };

function inspect(ctx: Context): State {
  const path = join(ctx.repoRoot, MANIFEST);
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile()) return { kind: "invalid", problem: `${MANIFEST} is not a regular file` };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "absent" };
    return { kind: "invalid", problem: `${MANIFEST} cannot be inspected (${(error as Error).message})` };
  }
  let manifest: unknown;
  try { manifest = JSON.parse(readFileSync(path, "utf8")); }
  catch { return { kind: "invalid", problem: `${MANIFEST} is not valid JSON; sot.project-json reports it` }; }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return { kind: "invalid", problem: `${MANIFEST} is not a JSON object` };
  const record = manifest as Record<string, unknown>;
  if (!Object.hasOwn(record, "status")) return { kind: "clean" };
  return { kind: "legacy", manifest: record, value: record.status };
}

function audit(ctx: Context): AuditFinding {
  const base = { id: NO_LIFECYCLE_STATUS_ID, title: TITLE };
  const state = inspect(ctx);
  if (state.kind === "absent") return { ...base, status: "skip", summary: `no ${MANIFEST}`, details: [], fixable: false };
  if (state.kind === "invalid") return { ...base, status: "skip", summary: state.problem, details: [], fixable: false };
  if (state.kind === "clean") return { ...base, status: "pass", summary: `${MANIFEST} carries no lifecycle status`, details: [], fixable: true };
  return {
    ...base,
    status: "fail",
    summary: `${MANIFEST} still carries the retired lifecycle status ${JSON.stringify(state.value)}`,
    details: [`Run pj migrate ${NO_LIFECYCLE_STATUS_ID} to remove it.`],
    fixable: true,
  };
}

function migrate(ctx: Context, _finding: AuditFinding): MigrationRuleResult {
  const base = { id: NO_LIFECYCLE_STATUS_ID, title: TITLE };
  const state = inspect(ctx);
  if (state.kind === "absent") return { ...base, status: "skipped", summary: `no ${MANIFEST}`, changedFiles: [], details: [] };
  if (state.kind === "invalid") return { ...base, status: "skipped", summary: state.problem, changedFiles: [], details: [] };
  if (state.kind === "clean") return { ...base, status: "noop", summary: `${MANIFEST} carries no lifecycle status`, changedFiles: [], details: [] };
  const path = join(ctx.repoRoot, MANIFEST);
  if (ctx.dryRun) return { ...base, status: "applied", summary: `Would remove the lifecycle status from ${MANIFEST}`, changedFiles: [path], details: [] };
  const result = migrateStatusFile(ctx.repoRoot, ctx.homeDir);
  const recovery = result.recovery ? [`Recovery receipt and original: ${result.recovery}`, `moved=${result.moved}; published=${result.published}; changed=${result.changed}`] : [];
  if (!result.ok) return { ...base, status: result.changed ? "partial" : "blocked", summary: `Could not safely migrate ${MANIFEST}: ${result.problem}${result.recovery ? `; reconciliation required at ${result.recovery}` : ""}`, changedFiles: result.changed ? [path] : [], details: recovery };
  return { ...base, status: "applied", summary: `Removed status; RECONCILIATION REQUIRED: late writes may be in ${result.recovery}/original; stop writers and compare with ${path} before cleanup`, changedFiles: [path], details: recovery };
}

export function createNoLifecycleStatusChecks(): RecipeOwnedCheck[] {
  return [{ id: NO_LIFECYCLE_STATUS_ID, title: TITLE, audit, migrate }];
}
