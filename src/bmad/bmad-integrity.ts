import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { bmadCliProjectionInventory } from "../parity/bmad-attestation";
import type { AuditFinding, Context, MigrationRuleResult, RecipeOwnedCheck } from "../parity/rules";
import { SUPPORTED_CLIS } from "../recipes/supported-clis";

/**
 * `bmad.integrity`: every installed BMAD skill file under the CLI skill roots must hold the bytes
 * `_bmad/_config/files-manifest.csv` recorded when the installer wrote it. A mismatch means something
 * (the g33 companion's capture/restore, a stale restore, a hand edit) left the skill off the installed
 * version. The repair is the pinned installer, through bmad.scaffold's own migrate.
 */

export const BMAD_INTEGRITY_ID = "bmad.integrity";
const TITLE = "BMAD skill integrity";
const SHOWN = 5;

export interface BmadIntegrityReport {
  /** Why there was nothing to compare (no install record, no inventory). */
  skipped?: string;
  checked: number;
  /** Files whose bytes differ from the manifest hash, relative to the repo root. */
  mismatched: string[];
  /** Files the manifest lists that the installed skill directory lacks. */
  missing: string[];
  /** Distinct skill directories with at least one drifted file. */
  skills: number;
}

const sha256File = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

function lstatOrUndefined(path: string): ReturnType<typeof lstatSync> | undefined {
  try { return lstatSync(path); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/** The skill roots to check: `.agents` first, then each CLI root, deduplicated by where `<root>/skills` really points. */
function skillRoots(repoRoot: string): string[] {
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const base of [".agents", ...SUPPORTED_CLIS.map((cli) => cli.projectRoot)]) {
    const dir = join(repoRoot, base, "skills");
    let real: string;
    try { real = realpathSync(dir); } catch { continue; }
    if (seen.has(real)) continue;
    seen.add(real);
    roots.push(join(base, "skills"));
  }
  return roots;
}

/** Read-only comparison of the installed skill files with the install's own hashes. */
export function inspectBmadIntegrity(repoRoot: string): BmadIntegrityReport {
  const root = resolve(repoRoot);
  const empty: BmadIntegrityReport = { checked: 0, mismatched: [], missing: [], skills: 0 };
  const inventory = bmadCliProjectionInventory(root);
  if (inventory.error) return { ...empty, skipped: inventory.error };
  const drifted = new Set<string>();
  const report: BmadIntegrityReport = { ...empty };
  for (const skillsRoot of skillRoots(root)) {
    for (const [key, hash] of inventory.files) {
      // key is skills/<canonicalId>/<suffix>; compiled bytecode is rewritten by Python, never installed.
      const [, id, ...rest] = key.split("/");
      const suffix = rest.join("/");
      if (!id || !suffix || /(^|\/)__pycache__(\/|$)/.test(suffix) || suffix.endsWith(".pyc")) continue;
      const skillDir = join(root, skillsRoot, id);
      const stat = lstatOrUndefined(skillDir);
      // Not installed under this root, or a skillex link into the catalog: not the installer's bytes to judge.
      if (!stat || !stat.isDirectory()) continue;
      const file = join(skillDir, suffix);
      const shown = join(skillsRoot, id, suffix);
      const fileStat = lstatOrUndefined(file);
      report.checked++;
      if (!fileStat) { report.missing.push(shown); drifted.add(join(skillsRoot, id)); continue; }
      if (!fileStat.isFile() || sha256File(file) !== hash) { report.mismatched.push(shown); drifted.add(join(skillsRoot, id)); }
    }
  }
  report.skills = drifted.size;
  return report;
}

const driftPaths = (report: BmadIntegrityReport): string[] => [...report.mismatched, ...report.missing].sort();
const driftCount = (report: BmadIntegrityReport): number => report.mismatched.length + report.missing.length;

function driftDetails(report: BmadIntegrityReport): string[] {
  const paths = driftPaths(report);
  return [
    ...paths.slice(0, SHOWN),
    ...(paths.length > SHOWN ? [`...and ${paths.length - SHOWN} more`] : []),
  ];
}

export interface BmadIntegrityOptions {
  /** The pinned installer version bmad.scaffold runs. */
  pin: string;
  /** The version `_bmad/_config/manifest.yaml` records, if any. */
  installedVersion: (repoRoot: string) => string | undefined;
}

/**
 * Wire `bmad.integrity` over the (already wrapped) bmad.scaffold check, so the repair is exactly the
 * pinned, non-interactive installer invocation scaffold uses, not a second one.
 */
export function createBmadIntegrityCheck(scaffold: RecipeOwnedCheck, options: BmadIntegrityOptions): RecipeOwnedCheck {
  const audit = (ctx: Context): AuditFinding => {
    const report = inspectBmadIntegrity(ctx.repoRoot);
    if (report.skipped) return { id: BMAD_INTEGRITY_ID, title: TITLE, status: "skip", summary: report.skipped, details: [], fixable: false };
    const count = driftCount(report);
    if (!count) {
      return { id: BMAD_INTEGRITY_ID, title: TITLE, status: "pass", summary: `${report.checked} installed BMAD skill file(s) match files-manifest.csv`, details: [], fixable: true };
    }
    const installed = options.installedVersion(ctx.repoRoot);
    return {
      id: BMAD_INTEGRITY_ID, title: TITLE, status: "warn", fixable: true,
      summary: `${count} installed BMAD skill file(s) differ from files-manifest.csv (${report.mismatched.length} changed, ${report.missing.length} missing) in ${report.skills} skill(s)`,
      details: [
        ...driftDetails(report),
        ...(installed && installed !== options.pin ? [`installed BMAD ${installed} differs from the pinned installer ${options.pin}; the repair runs the pinned installer`] : []),
        `Run pj migrate ${BMAD_INTEGRITY_ID} to re-run the pinned BMAD installer.`,
      ],
    };
  };

  const migrate = async (ctx: Context, finding: AuditFinding): Promise<MigrationRuleResult> => {
    const base = { id: finding.id, title: finding.title };
    const before = inspectBmadIntegrity(ctx.repoRoot);
    if (before.skipped || !driftCount(before)) {
      return { ...base, status: "noop", summary: before.skipped ?? "No changes required", changedFiles: [], details: [] };
    }
    const drift = driftPaths(before);
    const installed = options.installedVersion(ctx.repoRoot);
    const note = installed && installed !== options.pin ? [`installed BMAD ${installed} differs from the pinned installer ${options.pin}`] : [];
    // Same installer path scaffold repairs through (script restore, g33-free update boundary, skill handoff).
    const result = await scaffold.migrate(ctx, { ...finding, id: scaffold.id, title: scaffold.title });
    const relabeled = { ...result, ...base, details: [...note, ...result.details] };
    if (result.status === "blocked" || result.status === "skipped") return relabeled;
    if (ctx.dryRun) {
      return {
        ...relabeled, status: "applied", summary: `Would re-run the pinned BMAD installer to restore ${drift.length} skill file(s)`,
        changedFiles: [...new Set([...result.changedFiles, ...drift.map((path) => join(resolve(ctx.repoRoot), path))])].sort(),
        details: [...driftDetails(before), ...relabeled.details],
      };
    }
    const after = inspectBmadIntegrity(ctx.repoRoot);
    const remaining = driftCount(after);
    const repaired = drift.filter((path) => !driftPaths(after).includes(path)).map((path) => join(resolve(ctx.repoRoot), path));
    if (remaining) {
      return {
        ...relabeled, status: "partial", summary: `${remaining} of ${drift.length} skill file(s) still differ after the installer ran`,
        changedFiles: [...new Set([...result.changedFiles, ...repaired])].sort(),
        details: [...driftDetails(after), ...relabeled.details],
      };
    }
    return {
      ...relabeled, status: "applied", summary: `Restored ${drift.length} BMAD skill file(s) through the pinned installer`,
      changedFiles: [...new Set([...result.changedFiles, ...repaired])].sort(),
    };
  };

  return { id: BMAD_INTEGRITY_ID, title: TITLE, audit, migrate };
}
