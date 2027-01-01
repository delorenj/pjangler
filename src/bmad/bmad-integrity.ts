import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { bmadCliProjectionInventory } from "../parity/bmad-attestation";
import type { AuditFinding, Context, MigrationRuleResult, RecipeOwnedCheck } from "../parity/rules";
import { SUPPORTED_CLIS } from "../recipes/supported-clis";

/**
 * `bmad.integrity`: every installed BMAD skill file under the CLI skill roots must hold the bytes
 * `_bmad/_config/files-manifest.csv` recorded when the installer wrote it. A mismatch means something
 * (the retired g33 companion's capture/restore, a stale restore, a hand edit) left the skill off the installed
 * version. The repair is bmad.scaffold's own migrate, run at the installed version when that version is
 * verified (see bmadRepairTarget), so it restores the install instead of changing its version.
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
  /** Skills the manifest lists that no skill root holds at all (`.agents/skills/<id>`): a fresh clone, or a deleted copy. */
  absent: string[];
  /** Skill roots that exist but cannot be resolved (a link cycle, no permission): what they hold is unknown, so nothing is called absent. */
  unreadable: string[];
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
function skillRoots(repoRoot: string): { roots: string[]; unreadable: string[] } {
  const seen = new Set<string>();
  const roots: string[] = [];
  const unreadable: string[] = [];
  for (const base of [".agents", ...SUPPORTED_CLIS.map((cli) => cli.projectRoot)]) {
    const dir = join(repoRoot, base, "skills");
    let real: string;
    try { real = realpathSync(dir); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") unreadable.push(`${join(base, "skills")} (${code ?? "unreadable"})`);
      continue;
    }
    if (seen.has(real)) continue;
    seen.add(real);
    roots.push(join(base, "skills"));
  }
  return { roots, unreadable };
}

/** Read-only comparison of the installed skill files with the install's own hashes. */
export function inspectBmadIntegrity(repoRoot: string): BmadIntegrityReport {
  const root = resolve(repoRoot);
  const empty: BmadIntegrityReport = { checked: 0, mismatched: [], missing: [], absent: [], unreadable: [], skills: 0 };
  const inventory = bmadCliProjectionInventory(root);
  if (inventory.error) return { ...empty, skipped: inventory.error };
  const drifted = new Set<string>();
  const { roots, unreadable } = skillRoots(root);
  const report: BmadIntegrityReport = { ...empty, unreadable };
  // A link counts as present: skillex provides that skill.
  const listed = unreadable.length ? [] : new Set([...inventory.files.keys()].map((key) => key.split("/")[1]!));
  for (const id of listed) {
    if (roots.some((skillsRoot) => lstatOrUndefined(join(root, skillsRoot, id)))) continue;
    report.absent.push(join(".agents", "skills", id));
    drifted.add(join(".agents", "skills", id));
  }
  for (const skillsRoot of roots) {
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

const driftPaths = (report: BmadIntegrityReport): string[] => [...report.mismatched, ...report.missing, ...report.absent].sort();
const driftCount = (report: BmadIntegrityReport): number => report.mismatched.length + report.missing.length + report.absent.length;

function driftSummary(report: BmadIntegrityReport): string {
  const files = report.mismatched.length + report.missing.length;
  return [
    ...(files ? [`${files} installed BMAD skill file(s) differ from files-manifest.csv (${report.mismatched.length} changed, ${report.missing.length} missing) in ${report.skills - report.absent.length} skill(s)`] : []),
    ...(report.absent.length ? [`${report.absent.length} BMAD skill(s) the install lists are not installed here`] : []),
  ].join("; ");
}

function driftDetails(report: BmadIntegrityReport): string[] {
  const paths = driftPaths(report);
  return [
    ...paths.slice(0, SHOWN),
    ...(paths.length > SHOWN ? [`...and ${paths.length - SHOWN} more`] : []),
  ];
}

export interface BmadRepairOptions {
  /** The pinned installer version: what a fresh install gets. */
  pin: string;
  /** bmad-method versions pjangler has verified (VERIFIED_BMAD_INSTALLERS). */
  verifiedVersions: readonly string[];
  /** Version order: negative, zero or positive, like a sort comparator. */
  compareVersions: (a: string, b: string) => number;
}

export interface BmadIntegrityOptions extends BmadRepairOptions {
  /** The version `_bmad/_config/manifest.yaml` records, if any. */
  installedVersion: (repoRoot: string) => string | undefined;
}

export type BmadRepairTarget = { version: string; note?: string } | { refused: string };

/**
 * Which installer may repair an existing install, for bmad.integrity and bmad.scaffold alike. files-manifest.csv holds the hashes of the version
 * that wrote it, so the repair runs that same version when pjangler has verified it. Running the pin
 * over a different install is not a repair: over a newer one it is a silent downgrade (gruvato at 6.12.4,
 * pin 6.12.1). The pin is used only for an install at the pin, or behind it (bmad.version's own direction).
 */
export function bmadRepairTarget(installed: string | undefined, options: BmadRepairOptions): BmadRepairTarget {
  if (!installed || installed === options.pin) return { version: options.pin };
  if (options.verifiedVersions.includes(installed)) {
    return { version: installed, note: `repairs with the installed BMAD ${installed} (a verified installer), not the pin ${options.pin}` };
  }
  if (options.compareVersions(installed, options.pin) < 0) {
    return { version: options.pin, note: `installed BMAD ${installed} is behind the pinned installer ${options.pin} and unverified; the repair upgrades it to the pin` };
  }
  return {
    refused: `installed BMAD ${installed} is newer than the pinned installer ${options.pin} and is not a verified installer, so the pin would downgrade it; verify it (mise run bmad:verify-surface ${installed}) or re-run bmad-method@${installed} by hand`,
  };
}

/**
 * Wire `bmad.integrity` over the (already wrapped) bmad.scaffold check, so the repair is exactly the
 * non-interactive installer invocation scaffold uses, not a second one, at the version repairTarget picks.
 */
export function createBmadIntegrityCheck(scaffold: RecipeOwnedCheck, options: BmadIntegrityOptions): RecipeOwnedCheck {
  const audit = (ctx: Context): AuditFinding => {
    const report = inspectBmadIntegrity(ctx.repoRoot);
    if (report.skipped) return { id: BMAD_INTEGRITY_ID, title: TITLE, status: "skip", summary: report.skipped, details: [], fixable: false };
    const unknown = report.unreadable.length ? [`cannot read ${report.unreadable.join(", ")}, so missing BMAD skills cannot be told apart from unreadable ones`] : [];
    if (!driftCount(report) && unknown.length) {
      return { id: BMAD_INTEGRITY_ID, title: TITLE, status: "warn", summary: unknown[0]!, details: ["Repair the skill root, then audit again."], fixable: false };
    }
    if (!driftCount(report)) {
      return { id: BMAD_INTEGRITY_ID, title: TITLE, status: "pass", summary: `${report.checked} installed BMAD skill file(s) match files-manifest.csv`, details: [], fixable: true };
    }
    const target = bmadRepairTarget(options.installedVersion(ctx.repoRoot), options);
    const refused = "refused" in target;
    return {
      id: BMAD_INTEGRITY_ID, title: TITLE, status: "warn", fixable: !refused,
      summary: driftSummary(report),
      details: [
        ...driftDetails(report),
        ...unknown,
        ...(refused ? [target.refused] : [
          ...(target.note ? [target.note] : []),
          `Run pj migrate ${BMAD_INTEGRITY_ID} to re-run the bmad-method@${target.version} installer.`,
        ]),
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
    const target = bmadRepairTarget(options.installedVersion(ctx.repoRoot), options);
    if ("refused" in target) {
      return { ...base, status: "blocked", summary: target.refused, changedFiles: [], details: driftDetails(before), wroteNothing: true };
    }
    const note = target.note ? [target.note] : [];
    // Same installer path scaffold repairs through (script restore, installer, skill handoff), at the target version.
    const result = await scaffold.migrate({ ...ctx, bmadInstallerVersion: target.version }, { ...finding, id: scaffold.id, title: scaffold.title });
    const relabeled = { ...result, ...base, details: [...note, ...result.details] };
    if (result.status === "blocked" || result.status === "skipped") return relabeled;
    if (ctx.dryRun) {
      return {
        ...relabeled, status: "applied", summary: `Would re-run the bmad-method@${target.version} installer to restore ${drift.length} skill path(s)`,
        changedFiles: [...new Set([...result.changedFiles, ...drift.map((path) => join(resolve(ctx.repoRoot), path))])].sort(),
        details: [...driftDetails(before), ...relabeled.details],
      };
    }
    const after = inspectBmadIntegrity(ctx.repoRoot);
    const remaining = driftCount(after);
    const repaired = drift.filter((path) => !driftPaths(after).includes(path)).map((path) => join(resolve(ctx.repoRoot), path));
    if (remaining) {
      return {
        ...relabeled, status: "partial", summary: `${remaining} of ${drift.length} skill path(s) still differ after the installer ran`,
        changedFiles: [...new Set([...result.changedFiles, ...repaired])].sort(),
        details: [...driftDetails(after), ...relabeled.details],
      };
    }
    return {
      ...relabeled, status: "applied", summary: `Restored ${drift.length} BMAD skill path(s) through the bmad-method@${target.version} installer`,
      changedFiles: [...new Set([...result.changedFiles, ...repaired])].sort(),
    };
  };

  return { id: BMAD_INTEGRITY_ID, title: TITLE, audit, migrate };
}
