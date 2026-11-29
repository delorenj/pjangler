import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { disableSelection } from "@delorenj/skillex";
import { parse as parseToml } from "smol-toml";
import YAML from "yaml";
import { skillCoreOptions, skillDiagnostics } from "../parity/skills";
import type { AuditFinding, Context, MigrationRuleResult, RecipeOwnedCheck } from "../parity/rules";
import { stripModuleItems } from "./reserved-modules";

/**
 * g33 is retired, and the companion layer that installed and preserved it (enrollment, the owner
 * adapter, the BMAD update boundary and its pre-update capture/restore) is deleted. This module is the
 * one place pjangler still names g33: it knows the footprint so it can remove it.
 *
 * `bmad.g33-retire` finds every footprint the g33 installer ever wrote into a project and removes it:
 * the five team override files, the `[modules.g33]` table, the `g33:` config.yaml section, `_bmad/g33`,
 * the mapping file, the manifest module entry, the help CSV rows, the `.project.json` companion block
 * and the skill selection plus its link. It plans first (pure, read-only) and applies second, so the
 * audit, the dry run and the real run are the same plan.
 */

export const G33_RETIRE_ID = "bmad.g33-retire";
const TITLE = "g33 retirement";
const SKILL = "g33-33god-integration";
const MODULE_LABEL = "33GOD Integration";

type OverrideSkill = "bmad-build" | "bmad-prd" | "bmad-spec" | "bmad-architecture" | "bmad-code-review";

/** sha256 of the exact override bytes the g33 installer writes (g33_install.py), per skill. */
const OVERRIDE_SHA256: Readonly<Record<OverrideSkill, string>> = Object.freeze({
  "bmad-build": "424a53e9625159d24ed75b463ace87a3e800f5cc51ffdd4aa988ede2ff70f719",
  "bmad-code-review": "f68f66c04b95a532f36f9aa4d0ca4fd16a10968b3db1989784a5bd1615c05606",
  "bmad-prd": "a13123fa6803d3fa035560464dfb2347185d30002340df62f5e5dcdf21fda3ae",
  "bmad-spec": "7c50e1ad82452fbe5ece26c8d192de634374a3c4076439c801f617a32dbba0a4",
  "bmad-architecture": "a2726c0a6f11293dd73e9c12ada63fba1a7e75ca1771c6d38f55fdb12f7e9dfc",
});

const ARTIFACT_ENTRY = (kind: string): [string, string] => [
  `Consult the g33 ecosystem owner map (assets/ecosystem-map.toml) before producing ${kind} artifacts; route ownership via g33 ecosystem-route.`,
  `33GOD: ${kind} artifacts belong to the owning BMAD workflow; the g33 module map (modules.g33 in _bmad/custom/config.toml) records the ecosystem routing and doctrine pointer.`,
];

/** The two strings (activation prepend, persistent fact) the g33 installer put in each override. */
const OVERRIDE_ENTRIES: Readonly<Record<OverrideSkill, readonly [string, string]>> = Object.freeze({
  "bmad-build": [
    "Consult the g33 33GOD Integration module: run its preflight and ecosystem-route before planning the build.",
    "33GOD: run g33 preflight before build; route via g33 ecosystem-route; see modules.g33 in _bmad/custom/config.toml.",
  ],
  "bmad-code-review": [
    "Consult the g33 evidence-to-handoff separation (implemented/tested/installed/deployed/outstanding) when reviewing claims.",
    "33GOD: reviewer must not be the implementer; check evidence paths in the handoff, see modules.g33 in _bmad/custom/config.toml.",
  ],
  "bmad-prd": ARTIFACT_ENTRY("PRD"),
  "bmad-spec": ARTIFACT_ENTRY("spec"),
  "bmad-architecture": ARTIFACT_ENTRY("architecture"),
});

/** The comment header the installer puts on its override files. */
const OVERRIDE_HEADER = /^#\s*(g33 team override for |Sparse: scalars would replace defaults)/;

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

type Op = "delete" | "write" | "rmtree" | "unlink";
interface Edit {
  path: string;
  op: Op;
  /** The full new text, for a write. */
  text?: string;
  /** One audit/dry-run line. */
  detail: string;
}

export interface G33RetirePlan {
  edits: Edit[];
  /** Footprint this retirement refuses to touch, each naming the file and why. */
  conflicts: string[];
  /** `.agents/skills.json` lists the g33 skill (needs skillex, not a raw edit). */
  skillSelected: boolean;
  /** The project root the plan was read from. */
  repoRoot: string;
}

const rel = (repoRoot: string, path: string): string => path.startsWith(repoRoot) ? path.slice(repoRoot.length).replace(/^\//, "") : path;

function lstatOrUndefined(path: string): ReturnType<typeof lstatSync> | undefined {
  try { return lstatSync(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return undefined; throw error; }
}

/** The text of a regular file, undefined when absent, null when present but not a regular file. */
function readRegular(path: string): string | undefined | null {
  const stat = lstatOrUndefined(path);
  if (!stat) return undefined;
  if (!stat.isFile()) return null;
  return readFileSync(path, "utf8");
}

const jsonEqual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------------------------------------
// team override files

function planOverride(repoRoot: string, skill: OverrideSkill, edits: Edit[], conflicts: string[]): void {
  const path = join(repoRoot, "_bmad", "custom", `${skill}.toml`);
  const display = rel(repoRoot, path);
  const stat = lstatOrUndefined(path);
  if (!stat) return;
  if (!stat.isFile()) { conflicts.push(`${display}: not a regular file; left in place`); return; }
  const bytes = readFileSync(path);
  if (sha256(bytes) === OVERRIDE_SHA256[skill]) {
    edits.push({ path, op: "delete", detail: `${display}: delete the g33 override (byte-identical to the g33 template)` });
    return;
  }
  const text = bytes.toString("utf8");
  if (!/g33/i.test(text)) return; // a hand-written override with no g33 in it is not ours
  const stripped = stripOverride(skill, text);
  if (!stripped.ok) { conflicts.push(`${display}: hand-edited g33 override, ${stripped.reason}; left in place, edit it by hand`); return; }
  if (stripped.empty) edits.push({ path, op: "delete", detail: `${display}: delete the g33 override (only g33 lines remained after normalizing whitespace)` });
  else edits.push({ path, op: "write", text: stripped.text, detail: `${display}: strip the g33 lines, keep the hand-written ones` });
}

type StripResult = { ok: true; text: string; empty: boolean } | { ok: false; reason: string };

/** Drop the g33 header comments and the exact g33 entry lines; accept only a provably lossless result. */
function stripOverride(skill: OverrideSkill, text: string): StripResult {
  const strings = new Set<string>(OVERRIDE_ENTRIES[skill]);
  const lines = text.split(/(?<=\n)/);
  const kept = lines.filter((line) => {
    const trimmed = line.trim();
    if (OVERRIDE_HEADER.test(trimmed)) return false;
    const entry = /^"((?:[^"\\]|\\.)*)",?$/.exec(trimmed);
    if (!entry) return true;
    let value: string;
    try { value = JSON.parse(`"${entry[1]}"`) as string; } catch { return true; }
    return !strings.has(value);
  });
  const next = kept.join("");
  if (/g33/i.test(next)) return { ok: false, reason: "g33 text remains that is not one of the installer's own lines" };
  let before: unknown;
  let after: unknown;
  try { before = parseToml(text); after = parseToml(next); }
  catch (error) { return { ok: false, reason: `it does not parse as TOML after stripping (${error instanceof Error ? error.message : String(error)})` }; }
  const expected = dropStrings(before, strings);
  if (!jsonEqual(expected, after)) return { ok: false, reason: "stripping the g33 lines would change something else" };
  return { ok: true, text: next, empty: isEmptyOverride(after) };
}

function dropStrings(value: unknown, strings: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.filter((item) => !(typeof item === "string" && strings.has(item))).map((item) => dropStrings(item, strings));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, dropStrings(item, strings)]));
  return value;
}

/** Nothing but empty tables and empty arrays: the skeleton the g33 installer leaves. */
function isEmptyOverride(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0;
  if (value && typeof value === "object") return Object.values(value).every(isEmptyOverride);
  return false;
}

// ---------------------------------------------------------------------------------------------
// [modules.g33] in config.toml

const G33_TABLE = /^\[modules\.g33\]\s*(?:#.*)?$/;
const G33_SUBTABLE = /^\[+\s*modules\.g33\./;
const TABLE_HEADER = /^\s*\[/;

function planTomlTable(repoRoot: string, path: string, edits: Edit[], conflicts: string[]): void {
  const display = rel(repoRoot, path);
  const text = readRegular(path);
  if (text === undefined) return;
  if (text === null) { conflicts.push(`${display}: not a regular file; left in place`); return; }
  const lines = text.split(/(?<=\n)/);
  const start = lines.findIndex((line) => G33_TABLE.test(line.replace(/\r?\n$/, "")));
  if (start < 0) return;
  if (lines.some((line) => G33_SUBTABLE.test(line.trim()))) {
    conflicts.push(`${display}: has a [modules.g33.*] subtable; left in place, remove the g33 tables by hand`);
    return;
  }
  let parsed: Record<string, unknown>;
  try { parsed = parseToml(text) as Record<string, unknown>; }
  catch (error) { conflicts.push(`${display}: does not parse as TOML (${error instanceof Error ? error.message : String(error)}); left in place`); return; }
  const table = (parsed.modules as Record<string, unknown> | undefined)?.g33 as Record<string, unknown> | undefined;
  if (!table || table.code !== "g33") {
    conflicts.push(`${display}: [modules.g33] is not the g33 installer's table (code is ${JSON.stringify(table?.code)}); left in place`);
    return;
  }
  let end = start + 1;
  while (end < lines.length && !TABLE_HEADER.test(lines[end]!)) end++;
  // The installer writes no comments in its body, so a comment block right above the next table header
  // (or at the end of the file) is the operator's, or that table's: it stays.
  let cut = end;
  while (cut > start + 1 && /^\s*#/.test(lines[cut - 1]!)) cut--;
  // The installer's own comment line sits directly above the header.
  let first = start;
  if (first > 0 && /^#\s*g33 managed table/.test(lines[first - 1]!.trim())) first--;
  const before = lines.slice(0, first);
  const after = lines.slice(cut);
  let nextText: string;
  if (after.length === 0) {
    while (before.length && before.at(-1)!.trim() === "") before.pop();
    nextText = before.join("");
  } else {
    // Keep one blank line between what stays before and after, never two.
    while (before.length && before.at(-1)!.trim() === "") before.pop();
    nextText = `${before.join("")}${before.length ? "\n" : ""}${after.join("")}`;
  }
  if (nextText.trim() && !nextText.endsWith("\n")) nextText += "\n";
  let rest: Record<string, unknown>;
  try { rest = nextText.trim() ? parseToml(nextText) as Record<string, unknown> : {}; }
  catch (error) { conflicts.push(`${display}: removing [modules.g33] would leave invalid TOML (${error instanceof Error ? error.message : String(error)}); left in place`); return; }
  const expected = structuredClone(parsed);
  const modules = expected.modules as Record<string, unknown>;
  delete modules.g33;
  if (!Object.keys(modules).length) delete expected.modules;
  if (!jsonEqual(expected, rest)) { conflicts.push(`${display}: removing [modules.g33] would change something else; left in place`); return; }
  if (!nextText.trim()) edits.push({ path, op: "delete", detail: `${display}: delete (the g33 table was all it held)` });
  else edits.push({ path, op: "write", text: nextText, detail: `${display}: remove the [modules.g33] table and its comment` });
}

// ---------------------------------------------------------------------------------------------
// g33: section in config.yaml

function planYamlSection(repoRoot: string, edits: Edit[], conflicts: string[]): void {
  const path = join(repoRoot, "_bmad", "config.yaml");
  const display = rel(repoRoot, path);
  const text = readRegular(path);
  if (text === undefined) return;
  if (text === null) { conflicts.push(`${display}: not a regular file; left in place`); return; }
  const lines = text.split(/(?<=\n)/);
  const start = lines.findIndex((line) => /^(?:g33|"g33"|'g33')\s*:/.test(line));
  if (start < 0) return;
  let end = start + 1;
  // The section runs while lines are indented or blank; a column-0 line (key or comment) ends it.
  while (end < lines.length && (lines[end]!.trim() === "" || /^\s/.test(lines[end]!))) end++;
  // Blank lines that trail the body are the gap to the next key, not part of the section.
  let bodyEnd = end;
  while (bodyEnd > start + 1 && lines[bodyEnd - 1]!.trim() === "") bodyEnd--;
  const nextText = [...lines.slice(0, start), ...lines.slice(bodyEnd)].join("");
  let before: unknown;
  let after: unknown;
  try { before = YAML.parse(text, { uniqueKeys: false }); after = YAML.parse(nextText, { uniqueKeys: false }); }
  catch (error) { conflicts.push(`${display}: does not parse as YAML (${error instanceof Error ? error.message : String(error)}); left in place`); return; }
  const expected = before && typeof before === "object" && !Array.isArray(before) ? { ...(before as Record<string, unknown>) } : undefined;
  if (!expected) { conflicts.push(`${display}: not a YAML mapping; left in place`); return; }
  delete expected.g33;
  if (!jsonEqual(expected, after ?? {})) { conflicts.push(`${display}: removing the g33 section would change something else; left in place`); return; }
  if (!nextText.trim()) edits.push({ path, op: "delete", detail: `${display}: delete (the g33 section was all it held)` });
  else edits.push({ path, op: "write", text: nextText, detail: `${display}: remove the g33 section` });
}

// ---------------------------------------------------------------------------------------------
// _bmad/_config/manifest.yaml module entry

/**
 * BMAD module ids that are retired: never passed to the bmad-method installer (it cannot fetch them),
 * and their manifest entries are removed by bmad.g33-retire.
 */
export const RETIRED_BMAD_MODULES: readonly string[] = Object.freeze(["g33"]);

const isG33ModuleEntry = (entry: unknown): string | undefined => {
  if (entry === "g33") return "g33";
  return entry && typeof entry === "object" && !Array.isArray(entry) && (entry as Record<string, unknown>).name === "g33" ? "g33" : undefined;
};

function planManifest(repoRoot: string, edits: Edit[], conflicts: string[]): void {
  const path = join(repoRoot, "_bmad", "_config", "manifest.yaml");
  const display = rel(repoRoot, path);
  const text = readRegular(path);
  if (text === undefined) return;
  if (text === null) { conflicts.push(`${display}: not a regular file; left in place`); return; }
  let stripped: ReturnType<typeof stripModuleItems>;
  try { stripped = stripModuleItems(text, isG33ModuleEntry); }
  catch (error) { conflicts.push(`${display}: could not be edited (${error instanceof Error ? error.message : String(error)}); left in place`); return; }
  if (!stripped) {
    // A g33 declaration the line-level edit cannot see (flow style, anchors) is reported, not guessed at.
    let parsed: { modules?: unknown } | undefined;
    try { parsed = YAML.parse(text) as { modules?: unknown } | undefined; } catch { return; }
    if (Array.isArray(parsed?.modules) && parsed.modules.some((entry) => isG33ModuleEntry(entry))) {
      conflicts.push(`${display}: declares the g33 module in a shape this edit cannot remove line by line; left in place`);
    }
    return;
  }
  try {
    const before = YAML.parse(text) as { modules?: unknown[] } | undefined;
    const after = YAML.parse(stripped.text) as { modules?: unknown[] } | undefined;
    const expected = { ...(before ?? {}), modules: (before?.modules ?? []).filter((entry) => !isG33ModuleEntry(entry)) };
    if (!jsonEqual(expected, after)) throw new Error("the edit would change another module entry");
  } catch (error) {
    conflicts.push(`${display}: removing the g33 module entry would not be lossless (${error instanceof Error ? error.message : String(error)}); left in place`);
    return;
  }
  edits.push({ path, op: "write", text: stripped.text, detail: `${display}: remove the g33 module entry` });
}

// ---------------------------------------------------------------------------------------------
// help CSVs

interface CsvRecord { raw: string; cells: string[] }

/** Split CSV text into records keeping each record's exact bytes (quoted newlines stay inside a record). */
function csvRecords(text: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let begin = 0;
  const flush = (end: number): void => {
    cells.push(cell);
    records.push({ raw: text.slice(begin, end), cells });
    cells = [];
    cell = "";
    begin = end;
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') { cell += '"'; index++; } else quoted = false;
      } else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { cells.push(cell); cell = ""; }
    else if (char === "\n") flush(index + 1);
    else if (char === "\r" && text[index + 1] !== "\n") cell += char;
    else if (char !== "\r") cell += char;
  }
  if (begin < text.length) flush(text.length);
  return records;
}

function planHelpCsv(repoRoot: string, path: string, edits: Edit[], conflicts: string[]): void {
  const display = rel(repoRoot, path);
  const text = readRegular(path);
  if (text === undefined) return;
  if (text === null) { conflicts.push(`${display}: not a regular file; left in place`); return; }
  const records = csvRecords(text);
  const header = records[0]?.cells.map((cell) => cell.trim().toLowerCase()) ?? [];
  const moduleColumn = header.indexOf("module");
  const skillColumn = header.indexOf("skill");
  if (moduleColumn < 0 && skillColumn < 0) return;
  const ours = (record: CsvRecord): boolean =>
    (moduleColumn >= 0 && record.cells[moduleColumn]?.trim() === MODULE_LABEL) || (skillColumn >= 0 && record.cells[skillColumn]?.trim() === SKILL);
  const dropped = records.slice(1).filter(ours);
  if (!dropped.length) return;
  const kept = records.filter((record, index) => index === 0 || !ours(record));
  let nextText = kept.map((record) => record.raw).join("");
  if (nextText && !nextText.endsWith("\n") && text.endsWith("\n")) nextText += "\n";
  edits.push({ path, op: "write", text: nextText, detail: `${display}: remove ${dropped.length} g33 help row(s)` });
}

// ---------------------------------------------------------------------------------------------
// .project.json and the skill selection

function planProjectJson(repoRoot: string, edits: Edit[], conflicts: string[]): void {
  const path = join(repoRoot, ".project.json");
  const text = readRegular(path);
  if (text === undefined) return;
  if (text === null) { conflicts.push(".project.json: not a regular file; left in place"); return; }
  let manifest: unknown;
  try { manifest = JSON.parse(text); }
  catch (error) { if (/"companion"/.test(text)) conflicts.push(`.project.json: does not parse (${error instanceof Error ? error.message : String(error)}); left in place`); return; }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return;
  const bmad = (manifest as Record<string, unknown>).bmad;
  if (!bmad || typeof bmad !== "object" || Array.isArray(bmad) || !Object.hasOwn(bmad, "companion")) return;
  const next = structuredClone(manifest) as Record<string, unknown>;
  const nextBmad = next.bmad as Record<string, unknown>;
  delete nextBmad.companion;
  if (!Object.keys(nextBmad).length) delete next.bmad;
  edits.push({ path, op: "write", text: `${JSON.stringify(next, null, 2)}\n`, detail: `.project.json: remove bmad.companion${Object.keys(nextBmad).length ? "" : " (and the empty bmad block)"}` });
}

function skillIsSelected(repoRoot: string): boolean {
  const text = readRegular(join(repoRoot, ".agents", "skills.json"));
  if (!text) return false;
  try {
    const parsed = JSON.parse(text) as { skills?: unknown };
    return Array.isArray(parsed.skills) && parsed.skills.includes(SKILL);
  } catch { return false; }
}

/** A link into the skill catalog (".../all-skills/g33-33god-integration"), the only link this removes. */
function catalogLinkTarget(link: string): string | undefined {
  let target: string;
  try { target = readlinkSync(link); } catch { return undefined; }
  const absolute = isAbsolute(target) ? target : resolve(dirname(link), target);
  return basename(absolute) === SKILL && basename(dirname(absolute)) === "all-skills" ? absolute : undefined;
}

function planSkillLink(repoRoot: string, edits: Edit[], conflicts: string[]): void {
  const link = join(repoRoot, ".agents", "skills", SKILL);
  const display = rel(repoRoot, link);
  const stat = lstatOrUndefined(link);
  if (!stat) return;
  if (stat.isSymbolicLink()) {
    if (catalogLinkTarget(link)) edits.push({ path: link, op: "unlink", detail: `${display}: unlink the g33 skill link` });
    else conflicts.push(`${display}: a symlink that does not point into the skill catalog; left in place`);
    return;
  }
  conflicts.push(`${display}: a real directory, not a catalog link; left in place`);
}

// ---------------------------------------------------------------------------------------------
// plan, audit, apply

/** Read-only: everything g33 left in this project, and what retiring it would do. */
export function planG33Retirement(repoRoot: string): G33RetirePlan {
  const root = resolve(repoRoot);
  const edits: Edit[] = [];
  const conflicts: string[] = [];
  const bmad = join(root, "_bmad");
  for (const skill of Object.keys(OVERRIDE_SHA256) as OverrideSkill[]) planOverride(root, skill, edits, conflicts);
  planTomlTable(root, join(bmad, "custom", "config.toml"), edits, conflicts);
  planTomlTable(root, join(bmad, "config.toml"), edits, conflicts);
  planYamlSection(root, edits, conflicts);
  const tree = join(bmad, "g33");
  const treeStat = lstatOrUndefined(tree);
  if (treeStat) edits.push({ path: tree, op: treeStat.isDirectory() ? "rmtree" : "unlink", detail: `${rel(root, tree)}: remove the g33 module tree` });
  const mapping = join(bmad, "_config", "g33-mapping.json");
  if (lstatOrUndefined(mapping)) edits.push({ path: mapping, op: "delete", detail: `${rel(root, mapping)}: delete the g33 module mapping` });
  planManifest(root, edits, conflicts);
  planHelpCsv(root, join(bmad, "_config", "bmad-help.csv"), edits, conflicts);
  planHelpCsv(root, join(bmad, "module-help.csv"), edits, conflicts);
  planProjectJson(root, edits, conflicts);
  const skillSelected = skillIsSelected(root);
  planSkillLink(root, edits, conflicts);
  return { edits, conflicts, skillSelected, repoRoot: root };
}

const planLines = (plan: G33RetirePlan): string[] => [
  ...plan.edits.map((edit) => edit.detail),
  ...(plan.skillSelected ? [`.agents/skills.json: deselect ${SKILL} (pj skills disable skill ${SKILL})`] : []),
  ...plan.conflicts.map((conflict) => `conflict: ${conflict}`),
];

const hasWork = (plan: G33RetirePlan): boolean => plan.edits.length > 0 || plan.skillSelected;

function writeAtomic(path: string, text: string): void {
  const temp = `${path}.g33-retire-${process.pid}.tmp`;
  const mode = statSync(path).mode & 0o777;
  writeFileSync(temp, text, { encoding: "utf8", mode });
  renameSync(temp, path);
}

function applyEdit(edit: Edit): void {
  if (edit.op === "write") writeAtomic(edit.path, edit.text ?? "");
  else if (edit.op === "rmtree") rmSync(edit.path, { recursive: true, force: true });
  else unlinkSync(edit.path);
}

function audit(ctx: Context): AuditFinding {
  const plan = planG33Retirement(ctx.repoRoot);
  if (!hasWork(plan) && !plan.conflicts.length) {
    return { id: G33_RETIRE_ID, title: TITLE, status: "pass", summary: "No g33 footprint", details: [], fixable: true };
  }
  const removable = hasWork(plan);
  return {
    id: G33_RETIRE_ID, title: TITLE, status: "warn",
    summary: `g33 is retired; ${plan.edits.length + (plan.skillSelected ? 1 : 0)} g33 footprint item(s) remain${plan.conflicts.length ? `, ${plan.conflicts.length} conflict(s)` : ""}`,
    details: [...planLines(plan), ...(removable ? [`Run pj migrate ${G33_RETIRE_ID} to remove them.`] : [`Edit the conflicting file(s) by hand, then run pj migrate ${G33_RETIRE_ID}.`])],
    fixable: removable,
  };
}

async function migrate(ctx: Context, finding: AuditFinding): Promise<MigrationRuleResult> {
  const base = { id: finding.id, title: finding.title };
  const plan = planG33Retirement(ctx.repoRoot);
  if (!hasWork(plan) && !plan.conflicts.length) return { ...base, status: "noop", summary: "No g33 footprint", changedFiles: [], details: [] };
  const lines = planLines(plan);
  const changedFiles = [...plan.edits.map((edit) => edit.path), ...(plan.skillSelected ? [join(plan.repoRoot, ".agents", "skills.json")] : [])];
  if (!hasWork(plan)) {
    return { ...base, status: "blocked", summary: `g33 footprint left in ${plan.conflicts.length} file(s) that need a hand edit`, changedFiles: [], details: lines, wroteNothing: true };
  }
  if (ctx.dryRun) {
    return {
      ...base, status: plan.conflicts.length ? "partial" : "applied",
      summary: `Would retire g33: ${plan.edits.length + (plan.skillSelected ? 1 : 0)} item(s)${plan.conflicts.length ? `, ${plan.conflicts.length} conflict(s) left` : ""}`,
      changedFiles, details: lines,
    };
  }

  const details: string[] = [];
  let skillFailed = false;
  if (plan.skillSelected) {
    // skillex owns skills.json and the receipt-owned links, so the deselect goes through it.
    try {
      const result = await disableSelection("skill", SKILL, { ...skillCoreOptions(ctx), dryRun: false });
      if (result.ok) {
        details.push(`${SKILL}: deselected through skillex`);
      } else {
        skillFailed = true;
        changedFiles.splice(changedFiles.indexOf(join(plan.repoRoot, ".agents", "skills.json")), 1);
        details.push(`${SKILL}: skillex refused the deselect`, ...skillDiagnostics(result.findings), `Run: pj skills disable skill ${SKILL}`);
      }
    } catch (error) {
      skillFailed = true;
      details.push(`${SKILL}: deselect failed (${error instanceof Error ? error.message : String(error)})`, `Run: pj skills disable skill ${SKILL}`);
    }
  }
  const failures: string[] = [];
  for (const edit of plan.edits) {
    // skillex prunes the links it owns, so the planned link may already be gone.
    if (edit.op === "unlink" && !lstatOrUndefined(edit.path)) continue;
    try { applyEdit(edit); details.push(edit.detail); }
    catch (error) { failures.push(`${rel(plan.repoRoot, edit.path)}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  const unfinished = skillFailed || failures.length > 0 || plan.conflicts.length > 0;
  details.push(...failures.map((failure) => `failed: ${failure}`), ...plan.conflicts.map((conflict) => `conflict: ${conflict}`));
  return {
    ...base,
    status: unfinished ? "partial" : "applied",
    summary: unfinished ? "g33 retired except for the items listed below" : "g33 retired: footprint removed",
    changedFiles: [...new Set(changedFiles)].sort(),
    details,
  };
}

/**
 * `bmad.g33-retire`: ordered ahead of bmad.scaffold/bmad.version so one `pj migrate --all` removes the
 * footprint before the installer runs. Nothing waits on it: a BMAD update proceeds with or without it.
 */
export function createG33RetireCheck(): RecipeOwnedCheck {
  return { id: G33_RETIRE_ID, title: TITLE, audit, migrate };
}
