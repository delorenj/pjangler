import { lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { AuditFinding, Context, MigrationRuleResult, RecipeOwnedCheck } from "./rules";

/**
 * `project.no-lifecycle-status` (PJAN-251): strip the retired project lifecycle field from `.project.json`.
 *
 * Projects used to carry `status: planned | active | archived`. Nobody kept it current: on 2026-12-14, 11 of 60
 * live manifests said "planned" (including busy ones), 17 had none, and the gates that read it skipped real
 * boards (Agent Session enrollment, Krebs scope, the graveyard). A registered project is a project. Nothing in
 * pjangler reads, writes or defaults the field any more; this rule removes the leftover key so the manifests
 * agree with the code.
 *
 * Only the top-level `status` key is removed. `ticket_provider.state`, `notebook.binding.state` and
 * `agents.*.provisioning_state` are different lifecycles and are left alone. Every other byte of the manifest
 * keeps its key order; the file is rewritten as 2-space JSON with a trailing newline, which is the shape every
 * pjangler writer produces.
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
    details: [`Run pj migrate ${NO_LIFECYCLE_STATUS_ID} to remove it. Nothing reads it (PJAN-251).`],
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
  const { status: _retired, ...rest } = state.manifest;
  const removed = `removed status ${JSON.stringify(state.value)}`;
  if (ctx.dryRun) return { ...base, status: "applied", summary: `Would remove the lifecycle status from ${MANIFEST}`, changedFiles: [path], details: [removed] };
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(rest, null, 2)}\n`, { flag: "wx", mode: lstatSync(path).mode & 0o777 });
    renameSync(temp, path);
  } catch (error) {
    return { ...base, status: "blocked", summary: `Could not rewrite ${MANIFEST}: ${(error as Error).message}`, changedFiles: [], details: [] };
  }
  return { ...base, status: "applied", summary: `Removed the lifecycle status from ${MANIFEST}`, changedFiles: [path], details: [removed] };
}

export function createNoLifecycleStatusChecks(): RecipeOwnedCheck[] {
  return [{ id: NO_LIFECYCLE_STATUS_ID, title: TITLE, audit, migrate }];
}
