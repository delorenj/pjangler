import { linkSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import type { AuditFinding, Context, MigrationRuleResult, RecipeOwnedCheck } from "./rules";

/**
 * `lifecycle.declaration`: every project commits a `.launch.yaml`, so its lifecycle is declared, not guessed.
 *
 * Every reader (flume `launch`/`mode`, Krebs, the pj status line, pjangler's prompt) already treats an absent
 * file as `mode: develop`. Holocene's Products hub, though, can only say "lifecycle is unknown" for a project
 * with no committed declaration. This rule makes the default explicit and puts it with the project bootstrap:
 * `pj init` seeds it through its migrate-all step, `pj migrate --all` adds it to a project that has none.
 *
 * Three properties, because migrateAll auto-selects every fixable finding and init runs it as a postcondition:
 *   1. The file is owner-edited. This rule only ever CREATES it. A present file is never rewritten, under
 *      any flag; one that cannot be read, is a symlink or names an unknown mode fails and is NOT fixable.
 *   2. It never gates on a remote service: the audit reads one local path.
 *   3. After its own migrate it passes (the default text declares `mode: develop`).
 */

export const LIFECYCLE_DECLARATION_ID = "lifecycle.declaration";
const TITLE = "Lifecycle declaration (.launch.yaml)";
export const LAUNCH_DECLARATION_FILE = ".launch.yaml";

/** The modes the readers accept; `steady` is the legacy alias of `develop`. Matching is case-insensitive. */
const MODES: readonly string[] = ["develop", "launch", "polish", "live", "steady"];

/** The default declaration, with the write date filled in. */
export function defaultLaunchDeclaration(declared: string): string {
  return [
    "# Lifecycle declaration. Owner-edited: agents propose a mode change in a ticket, never edit this file.",
    "# develop is the default: building, no finish line declared, no PM pass runs.",
    "# Other modes: launch (race a finish line), polish (15-minute QA passes), live (in production, people buy/use it).",
    "# Readers: flume launch|mode, Krebs, the pj status line, Holocene Products and Live. Docs: flume docs/project-modes.md.",
    "mode: develop",
    `declared: ${declared}`,
    'source: "pj migrate lifecycle.declaration: explicit default; no declaration had been committed"',
    "",
  ].join("\n");
}

const pad = (value: number): string => String(value).padStart(2, "0");

/** Today's LOCAL date, YYYY-MM-DD. */
function localDate(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

type State =
  | { kind: "absent" }
  | { kind: "valid"; mode: string }
  | { kind: "invalid"; problem: string };

function inspect(repoRoot: string): State {
  const path = join(repoRoot, LAUNCH_DECLARATION_FILE);
  let stat: ReturnType<typeof lstatSync>;
  try { stat = lstatSync(path); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "absent" };
    return { kind: "invalid", problem: `${LAUNCH_DECLARATION_FILE} cannot be inspected (${(error as Error).message})` };
  }
  if (stat.isSymbolicLink()) return { kind: "invalid", problem: `${LAUNCH_DECLARATION_FILE} is a symlink; the declaration must be a committed regular file` };
  if (!stat.isFile()) return { kind: "invalid", problem: `${LAUNCH_DECLARATION_FILE} is not a regular file` };
  let doc: unknown;
  try { doc = YAML.parse(readFileSync(path, "utf8")); }
  catch (error) { return { kind: "invalid", problem: `${LAUNCH_DECLARATION_FILE} is unreadable (${(error as Error).message.split("\n")[0]})` }; }
  const raw = doc && typeof doc === "object" && !Array.isArray(doc) ? (doc as Record<string, unknown>).mode : undefined;
  const mode = typeof raw === "string" ? raw.trim().toLowerCase() : undefined;
  if (!mode || !MODES.includes(mode)) {
    return { kind: "invalid", problem: `${LAUNCH_DECLARATION_FILE} has a missing or unknown mode (${JSON.stringify(raw ?? null)}); expected one of ${MODES.join("|")}` };
  }
  return { kind: "valid", mode };
}

function audit(ctx: Context): AuditFinding {
  const base = { id: LIFECYCLE_DECLARATION_ID, title: TITLE };
  const state = inspect(ctx.repoRoot);
  if (state.kind === "valid") return { ...base, status: "pass", summary: `${LAUNCH_DECLARATION_FILE} declares mode ${state.mode}`, details: [], fixable: true };
  if (state.kind === "absent") {
    return {
      ...base, status: "fail", fixable: true,
      summary: `No committed ${LAUNCH_DECLARATION_FILE}; lifecycle is unknown to Holocene`,
      details: [`Run pj migrate ${LIFECYCLE_DECLARATION_ID} to commit the explicit default (mode: develop).`],
    };
  }
  return {
    ...base, status: "fail", fixable: false, summary: state.problem,
    details: ["The owner edits this file; pjangler never rewrites it. Fix it by hand (mode: develop|launch|polish|live)."],
  };
}

function migrate(ctx: Context, finding: AuditFinding): MigrationRuleResult {
  const base = { id: finding.id, title: finding.title };
  const state = inspect(ctx.repoRoot);
  if (state.kind === "valid") return { ...base, status: "noop", summary: `${LAUNCH_DECLARATION_FILE} already declares mode ${state.mode}`, changedFiles: [], details: [] };
  if (state.kind === "invalid") {
    return { ...base, status: "blocked", summary: state.problem, changedFiles: [], details: ["Never overwritten: the owner edits this file."], wroteNothing: true };
  }
  const path = join(ctx.repoRoot, LAUNCH_DECLARATION_FILE);
  const text = defaultLaunchDeclaration(localDate());
  if (ctx.dryRun) {
    return { ...base, status: "applied", summary: `Would write ${LAUNCH_DECLARATION_FILE} (mode: develop)`, changedFiles: [path], details: text.split("\n").filter(Boolean) };
  }
  // Temp file, then an atomic NO-CLOBBER publish: link(2) fails with EEXIST when the name is taken, where
  // rename(2) would silently replace a declaration that appeared since the audit. A filesystem without hard
  // links falls back to an exclusive create (`wx`), which also never overwrites.
  const temp = `${path}.lifecycle-${process.pid}.tmp`;
  try {
    writeFileSync(temp, text, { encoding: "utf8", flag: "wx" });
    try {
      linkSync(temp, path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") throw new Error(`${LAUNCH_DECLARATION_FILE} appeared while writing; left as is`);
      if (code !== "EPERM" && code !== "ENOSYS" && code !== "EOPNOTSUPP" && code !== "EXDEV") throw error;
      writeFileSync(path, text, { encoding: "utf8", flag: "wx" });
    }
    try { unlinkSync(temp); } catch { /* published; a leftover temp is harmless */ }
  } catch (error) {
    try { unlinkSync(temp); } catch { /* temp already gone */ }
    return { ...base, status: "blocked", summary: `Could not write ${LAUNCH_DECLARATION_FILE}: ${(error as Error).message}`, changedFiles: [], details: [], wroteNothing: true };
  }
  return { ...base, status: "applied", summary: `Wrote ${LAUNCH_DECLARATION_FILE} (mode: develop, declared ${localDate()})`, changedFiles: [path], details: [] };
}

export function createLifecycleDeclarationChecks(): RecipeOwnedCheck[] {
  return [{ id: LIFECYCLE_DECLARATION_ID, title: TITLE, audit, migrate }];
}
