import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AuditFinding, Context, MigrationRuleResult, RecipeOwnedCheck } from "./rules";

/**
 * `scripts.legacy-setup-plane` (PJAN-240): retire the placeholder-writing `setup-plane.py` in adopted projects.
 *
 * PJAN-226 made pjangler's own `.mise/scripts/setup-plane.py` a read-only reporter of the `.project.json`
 * board binding. Byte-identical copies of the OLD script (it created a Plane project and wrote the legacy
 * `.plane.json`, a PLACEHOLDER one whenever the API key was missing) still live in adopted projects, under
 * `.mise/scripts/` or `.scripts/`, and each `mise run setup` there drops an untracked placeholder that
 * `sot.project-json` then reports as drift.
 *
 * Why a rule of its own and not a branch of `sot.project-json`: that rule owns the CONTENT of `.project.json`,
 * and its `fixable` flag is one boolean for the whole finding. Refusing a hand-edited script is a different
 * decision (an operator edits a script by hand) and must not be hidden in, nor re-run by, the manifest migration.
 *
 * Classification, by sha256 of the exact bytes, per location:
 *   legacy    one of the known writer versions   -> migrate replaces it in place with the reporter
 *   reporter  the shipped PJAN-226 reporter       -> pass, noop
 *   modified  anything else (edited / unknown)    -> fail, never touched; the finding names the file and the manual step
 * The call sites (`.mise/tasks/setup` runs `python3 .mise/scripts/setup-plane.py`, or `./.scripts/...`) are
 * not edited: the reporter replaces the file at the same path, so the task keeps working.
 *
 * Reporter bytes owner: pjangler's own `.mise/scripts/setup-plane.py`, shipped in the npm tarball through the
 * package.json `files` allowlist (see `templateScript`). The CommonProject template ships no setup-plane.py,
 * so there is no second copy to drift.
 *
 * `.plane.json`: `sot.project-json` already owns it (audit flags it, migrate moves it to
 * `.plane.json.migrated-backup`, never deletes it). This rule only NAMES a PLACEHOLDER one as the legacy
 * script's output, as a detail, and never touches it.
 */

export const LEGACY_SETUP_PLANE_ID = "scripts.legacy-setup-plane";
const TITLE = "Legacy setup-plane.py retired";
const SCRIPT_NAME = "setup-plane.py";
/** Where adopted projects carry the script: the current home first, the pre-`.mise/scripts` one second. */
export const SETUP_PLANE_LOCATIONS: readonly string[] = [`.mise/scripts/${SCRIPT_NAME}`, `.scripts/${SCRIPT_NAME}`];

/**
 * sha256 of every writer version that ever shipped: the `.scripts/` era (CommonProject d8d2bc4..7eab638)
 * and the `.mise/scripts/` era (CommonProject 92a390c.., pjangler 908fff2..8c6cf89^). Found in the wild in
 * DigiPop, gruvato, OptionJangler, TonnyBox, mcp-server-trello (mise era) and TonnyBox, castagram, perth (scripts era).
 */
export const LEGACY_SETUP_PLANE_SHA256: Readonly<Record<string, string>> = {
  "00e67ae54a5915bf4ffdf0eff276ee97a887c6ab8528a40f66089bbeddbb6662": "scripts-era writer (CommonProject .scripts/setup-plane.py)",
  "d64e98b0a4ba56f5abb5527acb89c864435e23e64f89508fd6d6b19e0baf2f6e": "mise-era writer (CommonProject .mise/scripts, pjangler before PJAN-226)",
};

/** The PJAN-226 reporter as first shipped. The shipped asset is also accepted, so a later reporter edit stays a noop. */
const KNOWN_REPORTER_SHA256 = ["378771075e4beb17b86c3e32d42f588d99ae960a04fd581b160ffbda64759418"];

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

export type Legacy = { kind: "legacy"; rel: string; path: string; mode: number; label: string };
type Modified = { kind: "modified"; rel: string; path: string; why: string };
type Classified = { kind: "absent" } | Legacy | Modified | { kind: "reporter"; rel: string; path: string };

/** The shipped reporter, or undefined when it is missing, empty or is itself a known legacy writer (a broken package must not spread). */
function readReporter(ctx: Context): Buffer | undefined {
  let bytes: Buffer;
  try { bytes = readFileSync(join(ctx.pjanglerRoot, ".mise", "scripts", SCRIPT_NAME)); } catch { return undefined; }
  if (bytes.length === 0 || sha256(bytes) in LEGACY_SETUP_PLANE_SHA256) return undefined;
  return bytes;
}

/**
 * Why `rel` does not resolve inside the project root, or undefined when it does. lstat and O_NOFOLLOW only
 * guard the last path component; a symlinked `.mise`, `.mise/scripts` or `.scripts` (a shared or fanned-out
 * scripts dir) would otherwise let migrate rewrite a file belonging to another project.
 */
function escapesRepo(repoRoot: string, rel: string): string | undefined {
  try {
    const parent = realpathSync(join(repoRoot, dirname(rel)));
    if (parent !== join(realpathSync(repoRoot), dirname(rel))) return "is reached through a symlinked directory";
    return undefined;
  } catch (error) {
    return `cannot be resolved (${(error as Error).message})`;
  }
}

function classify(ctx: Context, rel: string, reporter: Buffer | undefined): Classified {
  const path = join(ctx.repoRoot, rel);
  let stat: ReturnType<typeof lstatSync>;
  try { stat = lstatSync(path); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "absent" };
    return { kind: "modified", rel, path, why: `cannot be inspected (${(error as Error).message})` };
  }
  const escape = escapesRepo(ctx.repoRoot, rel);
  if (escape) return { kind: "modified", rel, path, why: escape };
  if (stat.isSymbolicLink()) return { kind: "modified", rel, path, why: "is a symlink" };
  if (!stat.isFile()) return { kind: "modified", rel, path, why: "is not a regular file" };
  let bytes: Buffer;
  try { bytes = readFileSync(path); }
  catch (error) { return { kind: "modified", rel, path, why: `cannot be read (${(error as Error).message})` }; }
  const digest = sha256(bytes);
  if ((reporter !== undefined && digest === sha256(reporter)) || KNOWN_REPORTER_SHA256.includes(digest)) return { kind: "reporter", rel, path };
  const label = LEGACY_SETUP_PLANE_SHA256[digest];
  if (label) return { kind: "legacy", rel, path, mode: stat.mode & 0o777, label };
  return { kind: "modified", rel, path, why: `differs from every known legacy version and from the reporter (sha256 ${digest.slice(0, 12)})` };
}

function inspectAll(ctx: Context): { reporter: Buffer | undefined; found: Classified[]; legacy: Legacy[]; modified: Modified[] } {
  const reporter = readReporter(ctx);
  const found = SETUP_PLANE_LOCATIONS.map((rel) => classify(ctx, rel, reporter)).filter((entry) => entry.kind !== "absent");
  return {
    reporter,
    found,
    legacy: found.filter((entry): entry is Legacy => entry.kind === "legacy"),
    modified: found.filter((entry): entry is Modified => entry.kind === "modified"),
  };
}

/** A `.plane.json` whose project_id is the legacy writer's PLACEHOLDER marker. */
function placeholderPlaneJson(ctx: Context): boolean {
  try {
    const path = join(ctx.repoRoot, ".plane.json");
    if (!lstatSync(path).isFile()) return false; // a symlink would be read from outside the repo
    const data = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return typeof data === "object" && data !== null && (data as Record<string, unknown>).project_id === "PLACEHOLDER";
  } catch { return false; }
}

const PLACEHOLDER_DETAIL =
  ".plane.json is a placeholder (project_id PLACEHOLDER) written by the legacy script; sot.project-json moves it aside to .plane.json.migrated-backup, this rule never touches it";

const manualStep = (entry: Modified): string =>
  `${entry.rel} ${entry.why}; pjangler never overwrites a modified copy. Review it, then delete it or replace it with pjangler's .mise/scripts/setup-plane.py by hand`;

function audit(ctx: Context): AuditFinding {
  const base = { id: LEGACY_SETUP_PLANE_ID, title: TITLE };
  const { reporter, found, legacy, modified } = inspectAll(ctx);
  const placeholder = placeholderPlaneJson(ctx);
  const details: string[] = [];
  for (const entry of legacy) details.push(`${entry.rel} is the legacy placeholder-writing script (${entry.label}); migrate replaces it with the read-only reporter`);
  for (const entry of modified) details.push(manualStep(entry));
  if (legacy.length && !reporter) details.push("pjangler package has no usable shipped .mise/scripts/setup-plane.py reporter (missing, empty or a legacy copy); update @delorenj/pjangler (broken package)");
  if (placeholder && (legacy.length || modified.length)) details.push(PLACEHOLDER_DETAIL);

  const count = legacy.length + modified.length;
  if (count) {
    return {
      ...base,
      status: "fail",
      fixable: legacy.length > 0 && reporter !== undefined,
      summary: `${count} legacy setup-plane.py cop${count === 1 ? "y" : "ies"} still in the project`,
      details,
    };
  }
  return {
    ...base,
    status: "pass",
    fixable: false,
    // A placeholder with no legacy script left is sot.project-json's finding to fail on and fix; it is named here
    // (pass, with a detail) so it is reported without gating the project twice, and so an explicit
    // `pj migrate scripts.legacy-setup-plane` does not read "partial" for a file this rule never owned.
    summary: (found.length ? "setup-plane.py is the read-only reporter" : "No setup-plane.py in the project") + (placeholder ? "; a placeholder .plane.json is present (owned by sot.project-json)" : ""),
    details: placeholder ? [PLACEHOLDER_DETAIL] : [],
  };
}

/** Replace `entry.path` with the reporter atomically, keeping its mode; refuse if the file changed since the audit. */
export function replaceInPlace(entry: Legacy, reporter: Buffer, repoRoot: string): void {
  const temp = `${entry.path}.pjan240-${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
  let created = false;
  try {
    const escape = escapesRepo(repoRoot, entry.rel);
    if (escape) throw new Error(escape);
    writeFileSync(temp, reporter, { flag: "wx", mode: entry.mode });
    created = true;
    chmodSync(temp, entry.mode);
    // Re-read right before the swap: a copy edited after the audit must not be replaced.
    const fd = openSync(entry.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if (!fstatSync(fd).isFile()) throw new Error("is no longer a regular file");
      if (!(sha256(readFileSync(fd)) in LEGACY_SETUP_PLANE_SHA256)) throw new Error("changed while migrating");
    } finally { closeSync(fd); }
    renameSync(temp, entry.path);
  } catch (error) {
    // Only remove a temp this run created; an EEXIST file at that name is not ours.
    if (created) { try { unlinkSync(temp); } catch { /* temp already gone */ } }
    throw error;
  }
}

function migrate(ctx: Context, finding: AuditFinding): MigrationRuleResult {
  const base = { id: finding.id, title: finding.title };
  const { reporter, found, legacy, modified } = inspectAll(ctx);
  if (!legacy.length && !modified.length) {
    return { ...base, status: "noop", summary: found.length ? "setup-plane.py is already the read-only reporter" : "No setup-plane.py to migrate", changedFiles: [], details: [] };
  }
  const refusals = modified.map(manualStep);
  if (legacy.length && !reporter) {
    return { ...base, status: "blocked", summary: "pjangler package has no usable shipped .mise/scripts/setup-plane.py reporter (missing, empty or a legacy copy); update @delorenj/pjangler (broken package)", changedFiles: [], details: refusals, wroteNothing: true };
  }
  const changedFiles: string[] = [];
  const details: string[] = [];
  for (const entry of legacy) {
    if (ctx.dryRun) {
      changedFiles.push(entry.path);
      details.push(`would replace ${entry.rel} (${entry.label}) with the read-only reporter`);
      continue;
    }
    try {
      replaceInPlace(entry, reporter as Buffer, ctx.repoRoot);
      changedFiles.push(entry.path);
      details.push(`replaced ${entry.rel} (${entry.label}) with the read-only reporter`);
    } catch (error) {
      refusals.push(`${entry.rel} ${(error as Error).message}; left untouched`);
    }
  }
  const verb = ctx.dryRun ? "Would replace" : "Replaced";
  return {
    ...base,
    status: refusals.length ? (changedFiles.length ? "partial" : "blocked") : "applied",
    summary: refusals.length
      ? `${refusals.length} setup-plane.py cop${refusals.length === 1 ? "y was" : "ies were"} left untouched${changedFiles.length ? `; ${verb.toLowerCase()} ${changedFiles.length}` : ""}`
      : `${verb} ${changedFiles.length} legacy setup-plane.py cop${changedFiles.length === 1 ? "y" : "ies"} with the read-only reporter`,
    changedFiles,
    details: [...refusals, ...details],
    ...(ctx.dryRun || changedFiles.length === 0 ? { wroteNothing: true } : {}),
  };
}

export function createLegacySetupPlaneChecks(): RecipeOwnedCheck[] {
  return [{ id: LEGACY_SETUP_PLANE_ID, title: TITLE, audit, migrate }];
}
