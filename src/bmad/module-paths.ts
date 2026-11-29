import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import YAML from "yaml";
import { parse as parseToml } from "smol-toml";
import type { AuditFinding, Context, MigrationRuleResult, RecipeOwnedCheck } from "../parity/rules";

/**
 * `bmad.module-paths` (PJAN-236): module config values the bmad-method installer resolved wrong.
 *
 * bmad-method 6.12.4 resolves `{output_folder}` for a module default through
 * `OfficialModules.resolveConfigValue`, which falls back to the FIRST answer key ending in
 * `_output_folder` when `core_output_folder` is missing. pj always passes `--set core.project_name`,
 * and any `--set core.*` takes ui.js's `hasCoreCliOptions` branch, which never writes `core_*` answers.
 * With bmb installed that first key is `bmb_bmad_builder_output_folder` ("skills"), so gds's
 * `planning_artifacts` became `{project-root}/skills/planning-artifacts`. The same install wrote a
 * list default (`primary_platform`) as the string `'["unity", ...]'`. gds skills read
 * `_bmad/<module>/config.yaml` directly, so every one of their workflows writes to the wrong place.
 *
 * Two shapes are repaired, in `_bmad/<module>/config.yaml` and the `[core]`/`[modules.<m>]` tables
 * of `_bmad/config.toml` (both installer output; `_bmad/custom/` is owner-edited and never touched):
 *   1. path: a value under ANOTHER module's `*_output_folder` (that module's own keys, such as
 *      bmb's `bmad_builder_reports`, are its business). It moves back under core `output_folder`,
 *      keeping the rest of the path.
 *   2. list: a string that parses as a JSON array of strings becomes that list.
 *
 * The edit is line-level (whole-line and trailing comments and every other line survive), and it is verified by parsing:
 * the edited file must parse to the original with exactly the repaired keys changed, or nothing is
 * written. runBmadInstall applies the same repair after every successful install, so a migrate that
 * reinstalls BMAD never leaves the damage for the next audit to find.
 */

export const BMAD_MODULE_PATHS_ID = "bmad.module-paths";
const TITLE = "BMAD module config paths";
const PROJECT_ROOT = "{project-root}/";

export interface ModuleConfigRepair {
  /** Absolute path of the config file. */
  file: string;
  /** `yaml` for `_bmad/<module>/config.yaml`, `toml` for `_bmad/config.toml`. */
  format: "yaml" | "toml";
  /** The module the key belongs to (`core` for core keys). */
  module: string;
  /** The TOML table holding the key (`modules.gds`, `core`); undefined for YAML. */
  table?: string;
  key: string;
  kind: "path" | "list";
  current: string;
  expected: string | string[];
  /** For a path repair, the module whose output folder the value was resolved through. */
  foreignModule?: string;
}

const stripRoot = (value: string): string => value.startsWith(PROJECT_ROOT) ? value.slice(PROJECT_ROOT.length) : value;
const trimSlash = (value: string): string => value.replace(/\/+$/, "");

const readText = (path: string): string | undefined => {
  try { return readFileSync(path, "utf8"); } catch { return undefined; }
};
const parseYamlRecord = (raw: string | undefined): Record<string, unknown> | undefined => {
  if (raw === undefined) return undefined;
  try {
    const parsed = YAML.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch { return undefined; }
};
const parseTomlRecord = (raw: string | undefined): Record<string, unknown> | undefined => {
  if (raw === undefined) return undefined;
  try { return parseToml(raw) as Record<string, unknown>; } catch { return undefined; }
};
const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** A string the installer wrote for a list default: a JSON array of strings. */
export function stringifiedList(value: unknown): string[] | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text.startsWith("[") || !text.endsWith("]")) return undefined;
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) && parsed.length > 0 && parsed.every((item) => typeof item === "string") ? parsed as string[] : undefined;
  } catch { return undefined; }
}

interface ModuleTables {
  /** module -> its flat key/value table, from config.yaml. */
  yaml: Map<string, Record<string, unknown>>;
  /** module (or `core`) -> its table, from config.toml. */
  toml: Map<string, Record<string, unknown>>;
}

function readModuleTables(repoRoot: string): ModuleTables {
  const bmad = join(repoRoot, "_bmad");
  const yaml = new Map<string, Record<string, unknown>>();
  let names: string[] = [];
  try { names = readdirSync(bmad, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort(); } catch { /* no _bmad */ }
  for (const name of names) {
    if (name.startsWith("_") || name === "custom") continue;
    const record = parseYamlRecord(readText(join(bmad, name, "config.yaml")));
    if (record) yaml.set(name, record);
  }
  const toml = new Map<string, Record<string, unknown>>();
  const central = parseTomlRecord(readText(join(bmad, "config.toml")));
  if (central) {
    const core = asRecord(central.core);
    if (core) toml.set("core", core);
    for (const [name, table] of Object.entries(asRecord(central.modules) ?? {})) {
      const record = asRecord(table);
      if (record) toml.set(name, record);
    }
  }
  return { yaml, toml };
}

/** Read-only: every misresolved path and stringified list in the installer's module configs. */
export function inspectModuleConfigPaths(repoRoot: string): ModuleConfigRepair[] {
  const { yaml, toml } = readModuleTables(repoRoot);
  const coreOutput = [toml.get("core")?.output_folder, yaml.get("core")?.output_folder]
    .find((value): value is string => typeof value === "string" && value.trim() !== "");
  // Each non-core module's own `<x>_output_folder` values (plain `output_folder` is core's, copied in).
  const foreign: Array<{ module: string; folder: string }> = [];
  const coreFolder = coreOutput ? trimSlash(stripRoot(coreOutput)) : undefined;
  // A folder that contains core's, or sits inside it, is a nesting the owner chose, never the misresolution:
  // the installer bug resolved `{output_folder}` to the foreign folder itself, which is outside core's.
  const nested = (folder: string): boolean => Boolean(coreFolder)
    && (folder === coreFolder || folder.startsWith(`${coreFolder}/`) || coreFolder!.startsWith(`${folder}/`));
  if (coreFolder) {
    const seen = new Set<string>();
    for (const tables of [yaml, toml]) {
      for (const [module, table] of tables) {
        if (module === "core") continue;
        for (const [key, value] of Object.entries(table)) {
          if (key === "output_folder" || !key.endsWith("_output_folder") || typeof value !== "string") continue;
          const folder = trimSlash(stripRoot(value.trim()));
          if (!folder || folder === "." || nested(folder) || seen.has(`${module}\0${folder}`)) continue;
          seen.add(`${module}\0${folder}`);
          foreign.push({ module, folder });
        }
      }
    }
  }
  const repairs: ModuleConfigRepair[] = [];
  const consider = (file: string, format: "yaml" | "toml", module: string, table: string | undefined, key: string, value: unknown) => {
    const list = stringifiedList(value);
    if (list) {
      repairs.push({ file, format, module, ...(table ? { table } : {}), key, kind: "list", current: value as string, expected: list });
      return;
    }
    if (typeof value !== "string" || !coreFolder || key.endsWith("output_folder")) return;
    const bare = stripRoot(value);
    // Already under core's output folder: correct by definition, so a repair can never compound.
    if (bare === coreFolder || bare.startsWith(`${coreFolder}/`)) return;
    for (const owner of foreign) {
      if (owner.module === module || !bare.startsWith(`${owner.folder}/`)) continue;
      const prefix = coreFolder.startsWith("/") ? "" : value.startsWith(PROJECT_ROOT) ? PROJECT_ROOT : "";
      const expected = `${prefix}${coreFolder}${bare.slice(owner.folder.length)}`;
      repairs.push({ file, format, module, ...(table ? { table } : {}), key, kind: "path", current: value, expected, foreignModule: owner.module });
      return;
    }
  };
  for (const [module, table] of yaml) {
    const file = join(repoRoot, "_bmad", module, "config.yaml");
    for (const [key, value] of Object.entries(table)) consider(file, "yaml", module, undefined, key, value);
  }
  for (const [module, table] of toml) {
    const file = join(repoRoot, "_bmad", "config.toml");
    const name = module === "core" ? "core" : `modules.${module}`;
    for (const [key, value] of Object.entries(table)) consider(file, "toml", module, name, key, value);
  }
  return repairs;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const yamlItem = (item: string): string =>
  /^[A-Za-z][A-Za-z0-9_./-]*$/.test(item) && !/^(true|false|null|yes|no|on|off)$/i.test(item) ? item : JSON.stringify(item);

/** A `# comment` after a scalar value token (quoted or plain), kept across the edit; "" when there is none. */
function trailingComment(token: string): string {
  const quoted = /^"(?:[^"\\]|\\.)*"(.*)$/.exec(token) ?? /^'(?:[^']|'')*'(.*)$/.exec(token);
  const tail = quoted ? quoted[1]! : /(\s+#.*)$/.exec(token)?.[1] ?? "";
  return /^\s+#/.test(tail) ? tail : "";
}

/** The YAML text with each repair applied to its top-level key line, or undefined when a line is not found. */
function editYaml(raw: string, repairs: ModuleConfigRepair[]): string | undefined {
  const lines = raw.split(/(?<=\n)/);
  for (const repair of repairs) {
    const pattern = new RegExp(`^${escapeRegExp(repair.key)}:[ \\t]*(.*?)(\\r?\\n)?$`);
    const index = lines.findIndex((line) => pattern.test(line));
    if (index < 0) return undefined;
    const [, token = ""] = pattern.exec(lines[index]!)!;
    // A folded or multi-line scalar continues on the indented lines below the key; they are part of the value.
    let end = index + 1;
    while (end < lines.length && /^[ \t]+[^\s#]/.test(lines[end]!)) end++;
    const eol = /(\r?\n)$/.exec(lines[end - 1]!)?.[1];
    const comment = end === index + 1 ? trailingComment(token) : "";
    let text: string;
    if (repair.kind === "list") {
      const nl = eol || (raw.includes("\r\n") ? "\r\n" : "\n");
      const items = (repair.expected as string[]).map((item) => `  - ${yamlItem(item)}`);
      text = `${repair.key}:${comment}${nl}${items.join(nl)}${eol ?? ""}`;
    } else {
      // Single quotes are kept; a double-quoted, plain or folded value is written double-quoted.
      const quote = token.startsWith("'") ? "'" : "\"";
      const expected = repair.expected as string;
      const scalar = quote === "'" ? `'${expected.replace(/'/g, "''")}'` : JSON.stringify(expected);
      text = `${repair.key}: ${scalar}${comment}${eol ?? ""}`;
    }
    lines.splice(index, end - index, text);
  }
  return lines.join("");
}

/** The TOML text with each repair applied inside its own table, or undefined when a line is not found. */
function editToml(raw: string, repairs: ModuleConfigRepair[]): string | undefined {
  const lines = raw.split(/(?<=\n)/);
  for (const repair of repairs) {
    const header = new RegExp(`^\\s*\\[\\s*${escapeRegExp(repair.table!)}\\s*\\]\\s*(#.*)?\\r?\\n?$`);
    const start = lines.findIndex((line) => header.test(line));
    if (start < 0) return undefined;
    const key = new RegExp(`^(\\s*)${escapeRegExp(repair.key)}\\s*=[ \\t]*(.*?)(\\r?\\n)?$`);
    let index = -1;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^\s*\[/.test(lines[i]!)) break;
      if (key.test(lines[i]!)) { index = i; break; }
    }
    if (index < 0) return undefined;
    const [, indent = "", token = "", eol = ""] = key.exec(lines[index]!)!;
    const value = repair.kind === "list"
      ? `[${(repair.expected as string[]).map((item) => JSON.stringify(item)).join(", ")}]`
      : JSON.stringify(repair.expected);
    lines[index] = `${indent}${repair.key} = ${value}${trailingComment(token)}${eol}`;
  }
  return lines.join("");
}

/** The parsed value at a repair's key, for the post-edit verification. */
function valueAt(parsed: Record<string, unknown> | undefined, repair: ModuleConfigRepair): unknown {
  if (!parsed) return undefined;
  if (repair.format === "yaml") return parsed[repair.key];
  const table = repair.table === "core" ? asRecord(parsed.core) : asRecord(asRecord(parsed.modules)?.[repair.module]);
  return table?.[repair.key];
}
function withRepairs(parsed: Record<string, unknown>, repairs: ModuleConfigRepair[]): Record<string, unknown> {
  const copy = structuredClone(parsed);
  for (const repair of repairs) {
    if (repair.format === "yaml") { copy[repair.key] = repair.expected; continue; }
    const table = repair.table === "core" ? asRecord(copy.core) : asRecord(asRecord(copy.modules)?.[repair.module]);
    if (table) table[repair.key] = repair.expected;
  }
  return copy;
}

export interface ModuleConfigRepairResult {
  repairs: ModuleConfigRepair[];
  /** Files written (or that would be written on a dry run). */
  changedFiles: string[];
  details: string[];
  /** Files whose edit could not be verified; nothing was written to them. */
  refused: string[];
}

const describe = (repoRoot: string, repair: ModuleConfigRepair): string => {
  const where = `${relative(repoRoot, repair.file)}${repair.table ? ` [${repair.table}]` : ""} ${repair.key}`;
  return repair.kind === "list"
    ? `${where}: the list ${JSON.stringify(repair.expected)} was written as a string`
    : `${where}: ${repair.current} -> ${repair.expected as string} (resolved through ${repair.foreignModule}'s output folder)`;
};

/** Repair every misresolved module config value; a dry run reports without writing. */
export function repairModuleConfigPaths(repoRoot: string, dryRun: boolean): ModuleConfigRepairResult {
  const repairs = inspectModuleConfigPaths(repoRoot);
  const result: ModuleConfigRepairResult = { repairs, changedFiles: [], details: [], refused: [] };
  const byFile = new Map<string, ModuleConfigRepair[]>();
  for (const repair of repairs) byFile.set(repair.file, [...(byFile.get(repair.file) ?? []), repair]);
  for (const [file, group] of byFile) {
    const raw = readText(file);
    const format = group[0]!.format;
    const parse = format === "yaml" ? parseYamlRecord : parseTomlRecord;
    const before = parse(raw);
    const text = raw === undefined ? undefined : format === "yaml" ? editYaml(raw, group) : editToml(raw, group);
    const after = parse(text);
    const verified = before && after && text !== undefined
      && JSON.stringify(after) === JSON.stringify(withRepairs(before, group))
      && group.every((repair) => JSON.stringify(valueAt(after, repair)) === JSON.stringify(repair.expected));
    if (!verified) {
      result.refused.push(file);
      result.details.push(`${relative(repoRoot, file)}: the edit did not parse back to exactly the repaired values; left untouched`);
      continue;
    }
    if (!dryRun) writeFileSync(file, text!, "utf8");
    result.changedFiles.push(file);
    for (const repair of group) result.details.push(`${dryRun ? "would repair" : "repaired"} ${describe(repoRoot, repair)}`);
  }
  return result;
}

export function createBmadModulePathsCheck(): RecipeOwnedCheck {
  return {
    id: BMAD_MODULE_PATHS_ID,
    title: TITLE,
    audit: (ctx: Context): AuditFinding => {
      if (!existsSync(join(ctx.repoRoot, "_bmad"))) {
        return { id: BMAD_MODULE_PATHS_ID, title: TITLE, status: "skip", summary: "No _bmad install", details: [], fixable: false };
      }
      const repairs = inspectModuleConfigPaths(ctx.repoRoot);
      if (!repairs.length) {
        return { id: BMAD_MODULE_PATHS_ID, title: TITLE, status: "pass", summary: "Module config paths resolve under core output_folder", details: [], fixable: false };
      }
      return {
        id: BMAD_MODULE_PATHS_ID,
        title: TITLE,
        status: "fail",
        summary: `${repairs.length} module config value(s) the BMAD installer resolved wrong`,
        details: [...repairs.map((repair) => describe(ctx.repoRoot, repair)), "run `pj migrate bmad.module-paths` to repair (PJAN-236)"],
        fixable: true,
      };
    },
    migrate: (ctx: Context, finding: AuditFinding): MigrationRuleResult => {
      if (!existsSync(join(ctx.repoRoot, "_bmad"))) {
        return { id: finding.id, title: finding.title, status: "noop", summary: "No _bmad install", changedFiles: [], details: [], wroteNothing: true };
      }
      const repaired = repairModuleConfigPaths(ctx.repoRoot, ctx.dryRun);
      if (!repaired.repairs.length) {
        return { id: finding.id, title: finding.title, status: "noop", summary: "No changes required", changedFiles: [], details: [], wroteNothing: true };
      }
      const status = repaired.refused.length ? (repaired.changedFiles.length ? "partial" : "blocked") : "applied";
      return {
        id: finding.id,
        title: finding.title,
        status,
        summary: status === "applied"
          ? `${ctx.dryRun ? "Would repair" : "Repaired"} ${repaired.repairs.length} module config value(s)`
          : `Could not safely edit ${repaired.refused.length} config file(s)`,
        changedFiles: repaired.changedFiles,
        details: repaired.details,
        ...(repaired.changedFiles.length && !ctx.dryRun ? {} : { wroteNothing: true }),
      };
    },
  };
}
