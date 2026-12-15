import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AuditFinding, Context, MigrationRuleResult, RecipeOwnedCheck } from "./rules";

/**
 * `project.no-lifecycle-status` (PJAN-251): strip the retired project lifecycle field from `.project.json`.
 *
 * Projects used to carry `status: planned | active | archived`. Nobody kept it current: on 2026-12-14, 11 of 60
 * live manifests said "planned" (including busy ones), 17 had none, and the gates that read it skipped real
 * boards (Agent Session enrollment, Krebs scope, the graveyard). A registered project is a project. Nothing in
 * pjangler no longer reads or defaults the field; this rule detects leftover keys.
 *
 * Only the top-level `status` key is targeted. `ticket_provider.state`, `notebook.binding.state` and
 * `agents.*.provisioning_state` are different lifecycles and are left alone. Until a safe exclusive-writer
 * protocol exists, migration refuses to rewrite manifests instead of risking unrelated changes.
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
    details: ["Automatic removal is blocked until writers can be safely excluded (PJAN-251)."],
    fixable: true,
  };
}

function migrate(ctx: Context, _finding: AuditFinding): MigrationRuleResult {
  const base = { id: NO_LIFECYCLE_STATUS_ID, title: TITLE };
  const state = inspect(ctx);
  if (state.kind === "absent") return { ...base, status: "skipped", summary: `no ${MANIFEST}`, changedFiles: [], details: [] };
  if (state.kind === "invalid") return { ...base, status: "skipped", summary: state.problem, changedFiles: [], details: [] };
  if (state.kind === "clean") return { ...base, status: "noop", summary: `${MANIFEST} carries no lifecycle status`, changedFiles: [], details: [] };
  const removed = `retired status ${JSON.stringify(state.value)}`;
  if (ctx.dryRun) return { ...base, status: "blocked", summary: `Cannot safely rewrite ${MANIFEST} without exclusive writer coordination`, changedFiles: [], details: [removed, "Preview only; no file was changed."] };
  // Atomic rename is not a compare-and-swap: even a final read cannot protect
  // an unrelated writer replacing the path between the read and rename.
  // Refuse until there is an enforceable exclusive-writer protocol.
  return { ...base, status: "blocked", summary: `Cannot safely rewrite ${MANIFEST} without exclusive writer coordination`, changedFiles: [], details: ["No file was changed; concurrent in-place and replacement writers cannot be excluded."] };
}

export function createNoLifecycleStatusChecks(): RecipeOwnedCheck[] {
  return [{ id: NO_LIFECYCLE_STATUS_ID, title: TITLE, audit, migrate }];
}
