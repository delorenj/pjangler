import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { LifecycleAuditFinding } from "../recipes/types";
import type { ProjectRecord } from "./index";
import { normalizeProjectId } from "./registryClient";

/**
 * Registered domains (Jarad, 2026-12-18).
 *
 * A repository is a registered PROJECT (a bound PM) or a registered DOMAIN (a
 * bound portable specialist). Both live in the same manifest namespace: a
 * domain id is a pjangler project_id and obeys every project_id rule. The
 * manifest says which it is with a top-level `kind` ("domain"; absent means
 * "project"), and a domain carries one `domain` block:
 *
 *   "domain": {
 *     "specialist": "bluey" | null,   flume portable-specialist id, null until one is hired
 *     "about": "...",                 what the domain covers; classifiers read this
 *     "aliases": ["blender"],         short hint phrases
 *     "projects": ["tolt"]            DECLARED edges, by project_id; the many-to-many's source of truth
 *   }
 *
 * The registry serves projects and domains in two maps. Each project record
 * gains a DERIVED `domains` list (the reverse of every domain's `projects`),
 * computed at load time, never stored. Dangling edges stay in the domain
 * record; `pj doctor` reports them as warnings.
 */

export type ManifestKind = "project" | "domain";
export const MANIFEST_KINDS: readonly ManifestKind[] = ["project", "domain"];

export interface DomainBlock {
  /** Flume portable-specialist id (`~/.agents/workforce/<id>`), or null when none is hired yet. */
  specialist: string | null;
  about: string;
  aliases: string[];
  /** Declared project_ids. Source of truth for the many-to-many. */
  projects: string[];
}

export interface DomainRecord extends ProjectRecord {
  kind: "domain";
  domain: DomainBlock;
}

type Json = Record<string, any>;
function isObject(value: unknown): value is Json {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The kind a manifest or record declares. Anything but "domain" is a project. */
export function manifestKind(manifest: unknown): ManifestKind {
  return isObject(manifest) && manifest.kind === "domain" ? "domain" : "project";
}

export function isDomainManifest(manifest: unknown): boolean {
  return manifestKind(manifest) === "domain";
}

/** True when `<repoRoot>/.project.json` is a readable domain manifest. Never throws. */
export function isDomainRepo(repoRoot: string): boolean {
  try {
    return isDomainManifest(JSON.parse(readFileSync(join(repoRoot, ".project.json"), "utf8")));
  } catch {
    return false;
  }
}

/** The one place a specialist id is checked: the same shape as a project_id. */
export function isSpecialistId(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]*$/.test(value) && !value.endsWith("-") && value.length <= 128;
}

/**
 * Why a manifest's `domain` block is not acceptable, as the registry's own
 * `<field> must be <shape>` pair, or undefined when it is. `validateManifestShape`
 * and the parity rule both call this, so a domain the registry refuses is refused
 * with the same words everywhere.
 */
export function domainBlockProblem(value: unknown): { field: string; shape: string } | undefined {
  if (!isObject(value)) return { field: "domain", shape: "an object" };
  if (value.specialist !== undefined && value.specialist !== null && typeof value.specialist !== "string") {
    return { field: "domain.specialist", shape: "a string or null" };
  }
  if (typeof value.specialist === "string" && value.specialist.trim() && !isSpecialistId(value.specialist.trim())) {
    return { field: "domain.specialist", shape: "a portable-specialist id (letters, digits, hyphens) or null" };
  }
  if (typeof value.about !== "string") return { field: "domain.about", shape: "a string" };
  if (value.aliases !== undefined && (!Array.isArray(value.aliases) || value.aliases.some((alias) => typeof alias !== "string"))) {
    return { field: "domain.aliases", shape: "an array of strings" };
  }
  if (value.projects !== undefined) {
    if (!Array.isArray(value.projects) || value.projects.some((id) => typeof id !== "string")) {
      return { field: "domain.projects", shape: "an array of project_id strings" };
    }
    for (const id of value.projects as string[]) {
      try { normalizeProjectId(id); }
      catch { return { field: "domain.projects", shape: `an array of valid project_ids (${JSON.stringify(id)} is not one)` }; }
    }
  }
  return undefined;
}

function uniqueInOrder<T>(values: Iterable<T>): T[] {
  return [...new Set(values)];
}

/** A `domain` block in its served shape: every field present, ids canonical, nothing duplicated. */
export function normalizeDomainBlock(value: unknown): DomainBlock {
  const block = isObject(value) ? value : {};
  const specialist = typeof block.specialist === "string" && block.specialist.trim() ? block.specialist.trim() : null;
  const aliases = Array.isArray(block.aliases)
    ? uniqueInOrder(block.aliases.filter((alias): alias is string => typeof alias === "string").map((alias) => alias.trim()).filter(Boolean))
    : [];
  const projects = Array.isArray(block.projects)
    ? uniqueInOrder(block.projects.filter((id): id is string => typeof id === "string").map((id) => id.trim().toLowerCase()).filter(Boolean))
    : [];
  return { specialist, about: typeof block.about === "string" ? block.about : "", aliases, projects };
}

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * project_id -> sorted domain ids, the reverse of every domain's declared
 * `projects`. A project no domain names maps to []. Edges to ids that are not in
 * `projects` contribute nothing here (they are dangling; see danglingEdges).
 */
export function deriveProjectDomains(
  projects: Record<string, unknown>,
  domains: Record<string, { domain?: unknown }>,
): Record<string, string[]> {
  const derived: Record<string, string[]> = Object.create(null);
  for (const id of Object.keys(projects)) derived[id] = [];
  for (const [domainId, record] of Object.entries(domains)) {
    for (const project of normalizeDomainBlock(record.domain).projects) {
      if (Object.hasOwn(derived, project) && !derived[project]!.includes(domainId)) derived[project]!.push(domainId);
    }
  }
  for (const list of Object.values(derived)) list.sort(byCodeUnit);
  return derived;
}

/** Declared edges that name no registered project. Kept in the record, warned about, never fatal. */
export function danglingEdges(domain: { domain?: unknown }, projects: Record<string, unknown>): string[] {
  return normalizeDomainBlock(domain.domain).projects.filter((id) => !Object.hasOwn(projects, id));
}

export function workforceRoot(home = homedir()): string {
  return join(home, ".agents", "workforce");
}

export function specialistDir(specialist: string, home = homedir()): string {
  return join(workforceRoot(home), specialist);
}

export interface DomainDoctorIssue {
  level: "error" | "warn";
  slug?: string;
  message: string;
}

/**
 * Doctor findings for registered domains. A domain is checked only on what a
 * domain is: it is never asked for a ticket_provider, an agents map or a board.
 * Every edge problem is a warning, never an error.
 */
export function domainDoctorIssues(
  registry: { projects: Record<string, unknown>; domains?: Record<string, any>; __registry_status?: unknown },
  only?: readonly string[],
  home = homedir(),
): DomainDoctorIssue[] {
  const issues: DomainDoctorIssue[] = [];
  const domains = registry.domains ?? {};
  const statuses = registry.__registry_status as Record<string, { status?: string; error?: string }> | undefined;
  for (const [id, record] of Object.entries(domains)) {
    if (only !== undefined && !only.includes(id)) continue;
    const indexed = statuses?.[id];
    if (indexed && indexed.status !== "ok") issues.push({ level: "error", slug: id, message: indexed.error || `Manifest index is ${indexed.status}` });
    const repoPath = String(record.repo_path ?? "");
    if (!repoPath || !existsSync(repoPath)) issues.push({ level: "warn", slug: id, message: `repo_path does not exist: ${repoPath}` });
    else if (!statSync(repoPath).isDirectory()) issues.push({ level: "error", slug: id, message: `repo_path is not a directory: ${repoPath}` });
    else if (!existsSync(join(repoPath, ".project.json"))) issues.push({ level: "warn", slug: id, message: ".project.json is missing" });
    const block = normalizeDomainBlock(record.domain);
    if (!block.about.trim()) issues.push({ level: "warn", slug: id, message: "domain.about is empty; classifiers read it to decide what the domain covers" });
    if (block.specialist && !existsSync(specialistDir(block.specialist, home))) {
      issues.push({ level: "warn", slug: id, message: `specialist ${block.specialist} has no ${specialistDir(block.specialist, home)}` });
    }
    for (const edge of danglingEdges(record, registry.projects)) {
      issues.push({ level: "warn", slug: id, message: `domain.projects names ${edge}, which is not a registered project (dangling edge)` });
    }
  }
  return issues;
}

function repoPathNamesRoot(value: unknown, repoRoot: string, home: string): boolean {
  if (typeof value !== "string" || !value) return false;
  const expanded = value === "~" ? home : value.startsWith("~/") ? join(home, value.slice(2)) : value;
  const real = (path: string) => { try { return realpathSync(path); } catch { return resolve(path); } };
  return real(expanded) === real(repoRoot);
}

/**
 * The `sot.project-json` audit for a registered domain. A domain's canonical
 * manifest needs project_id, project_name, project_description, repo_path, kind
 * and a valid `domain` block; it is never asked for ticket_provider or agents.
 */
export function domainManifestFinding(repoRoot: string, home = homedir()): LifecycleAuditFinding {
  const base = { id: "sot.project-json", title: "Canonical .project.json" };
  const path = join(repoRoot, ".project.json");
  if (!existsSync(path)) return { ...base, status: "fail", summary: ".project.json missing", details: [], fixable: false };
  let data: unknown;
  try { data = JSON.parse(readFileSync(path, "utf8")); }
  catch { return { ...base, status: "fail", summary: ".project.json is not valid JSON", details: [], fixable: false }; }
  if (!isObject(data)) return { ...base, status: "fail", summary: ".project.json is not a JSON object", details: [], fixable: false };
  const details: string[] = [];
  for (const key of ["project_name", "project_description", "project_id", "repo_path", "kind", "domain"]) {
    if (!(key in data)) details.push(`missing key: ${key}`);
  }
  if (typeof data.project_id === "string" && data.project_id !== data.project_id.toLowerCase()) details.push("project_id must be lowercase");
  if ("project_slug" in data) details.push("legacy project_slug should be migrated to project_id");
  if (!repoPathNamesRoot(data.repo_path, repoRoot, home)) details.push(`repo_path should be ${repoRoot}`);
  if ("domain" in data) {
    const problem = domainBlockProblem(data.domain);
    if (problem) details.push(`${problem.field} must be ${problem.shape}`);
  }
  return {
    ...base,
    status: details.length === 0 ? "pass" : "fail",
    summary: details.length === 0 ? "registered-domain .project.json matches the canonical contract" : `${details.length} domain manifest issue(s) detected`,
    details,
    // Domain manifests are authored (pj domain init/link/unlink or by hand); parity never rewrites one.
    fixable: false,
  };
}

/** A registered-domain repo has no board, agents, scaffold or toolchain, so every other parity rule is not applicable. */
export function domainRuleSkip(id: string, title: string): LifecycleAuditFinding {
  return {
    id,
    title,
    status: "skip",
    summary: "Registered domain: this parity rule applies to projects, not domains",
    details: [],
    fixable: false,
  };
}
