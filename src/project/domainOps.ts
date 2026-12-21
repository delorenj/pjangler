import { existsSync, linkSync, lstatSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  isRegistryServiceLocation,
  loadProjectRegistry,
  registryRequest,
  resolveRegistryLocation,
  type ProjectRegistry,
} from "./index";
import {
  danglingEdges,
  isDomainManifest,
  isSpecialistId,
  normalizeDomainBlock,
  specialistDir,
  type DomainBlock,
  type DomainRecord,
} from "./domain";
import { normalizeProjectId } from "./registryClient";
import { readManifest, RegistryError, validateManifestShape, writeManifest } from "./manifestIndex";

/** A refusal with a stable code, printed by the CLI as `[code] message` (and as `{ok:false,error,code}` with --json). */
export class DomainError extends Error {
  constructor(message: string, public readonly code: string = "error") { super(message); this.name = "DomainError"; }
}

function asDomainError(error: unknown): never {
  if (error instanceof DomainError) throw error;
  if (error instanceof RegistryError) throw new DomainError(error.message, error.code);
  throw error;
}

type Json = Record<string, any>;

export function listDomains(registry: ProjectRegistry): DomainRecord[] {
  return Object.values(registry.domains ?? {}).sort((a, b) => a.slug.localeCompare(b.slug));
}

export function getDomain(registry: ProjectRegistry, id: string): DomainRecord {
  let key: string;
  try { key = normalizeProjectId(id); }
  catch (error) { throw new DomainError(error instanceof Error ? error.message : String(error), "invalid_id"); }
  const domain = registry.domains && Object.hasOwn(registry.domains, key) ? registry.domains[key] : undefined;
  if (!domain) {
    const hint = Object.hasOwn(registry.projects, key) ? ` (${key} is a project; use pj info ${key})` : "";
    throw new DomainError(`Domain not found in registry: ${id}${hint}`, "unknown_domain");
  }
  return domain;
}

export interface DomainShow {
  ok: true;
  domain_id: string;
  name: string;
  description: string;
  repo_path: string;
  manifest_path: string;
  /** The flume portable specialist bound to this domain, or null when none is hired yet. */
  specialist: { id: string | null; path: string | null; exists: boolean | null };
  about: string;
  aliases: string[];
  edges: {
    /** The manifest's `domain.projects`, in declared order. */
    declared: string[];
    /** Declared edges that name a registered project. */
    resolved: Array<{ project_id: string; name: string; repo_path: string }>;
    /** Declared edges that name no registered project. Kept; `pj doctor` warns. */
    dangling: string[];
  };
  /** Reverse edges: the registered projects whose derived `domains` list names this domain. */
  reverse: string[];
  index: { status: string; error?: string | null };
}

export function showDomain(registry: ProjectRegistry, id: string, home = homedir()): DomainShow {
  const record = getDomain(registry, id);
  const block = normalizeDomainBlock(record.domain);
  const status = (registry.__registry_status as Record<string, { status?: string; error?: string | null; manifest_path?: string }> | undefined)?.[record.slug];
  const dangling = danglingEdges(record, registry.projects);
  const reverse = Object.values(registry.projects)
    .filter((project) => Array.isArray(project.domains) && (project.domains as unknown[]).includes(record.slug))
    .map((project) => project.slug)
    .sort();
  return {
    ok: true,
    domain_id: record.slug,
    name: record.name,
    description: record.description,
    repo_path: record.repo_path,
    manifest_path: status?.manifest_path ?? join(record.repo_path, ".project.json"),
    specialist: {
      id: block.specialist,
      path: block.specialist ? specialistDir(block.specialist, home) : null,
      exists: block.specialist ? existsSync(specialistDir(block.specialist, home)) : null,
    },
    about: block.about,
    aliases: block.aliases,
    edges: {
      declared: block.projects,
      resolved: block.projects.filter((project) => !dangling.includes(project)).map((project) => {
        const found = registry.projects[project]!;
        return { project_id: project, name: found.name, repo_path: found.repo_path };
      }),
      dangling,
    },
    reverse,
    index: { status: status?.status ?? "ok", ...(status?.error ? { error: status.error } : {}) },
  };
}

function requireService(location: string, what: string): void {
  if (!isRegistryServiceLocation(location)) throw new DomainError(`${what} needs the project registry service, not a registry fixture file`, "registry_unavailable");
}

function reindex(location: string, manifestPath: string): void {
  try { registryRequest(location, "POST", "/v1/index", { manifest_path: manifestPath }); }
  catch (error) {
    throw new DomainError(`${manifestPath} was written but the registry did not index it: ${error instanceof Error ? error.message : String(error)}. Run pj reindex there.`, "index_stale");
  }
}

function normalizeIds(values: readonly string[], label: string): string[] {
  const ids: string[] = [];
  for (const value of values) {
    let id: string;
    try { id = normalizeProjectId(value); }
    catch (error) { throw new DomainError(`${label}: ${error instanceof Error ? error.message : String(error)}`, "invalid_id"); }
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

export interface DomainEdgeResult {
  ok: true;
  apply: boolean;
  action: "link" | "unlink";
  domain_id: string;
  manifest_path: string;
  registryPath: string;
  requested: string[];
  /** Edges this run adds (link) or removes (unlink). */
  changes: string[];
  /** Requested ids already linked (link) or not linked (unlink): nothing to do for them. */
  unchanged: string[];
  /** The domain's declared edges once the run is applied. */
  projects: string[];
  changed: boolean;
  warnings: string[];
}

/**
 * Edit one domain's declared edges in its own `.project.json` (atomically, and
 * only if the file has not changed under us), then reindex it. The registry
 * holds nothing the manifest does not: the edge list is the manifest's, and the
 * project-side `domains` list is derived from every domain's edges at load time.
 * A dry run reports the change and writes nothing.
 */
export async function editDomainEdges(input: {
  action: "link" | "unlink";
  domain: string;
  projects: readonly string[];
  apply?: boolean;
  allowDangling?: boolean;
  registryPath?: string;
}): Promise<DomainEdgeResult> {
  const location = resolveRegistryLocation(input.registryPath);
  const registry = loadProjectRegistry(location);
  const record = getDomain(registry, input.domain);
  const requested = normalizeIds(input.projects, "project");
  if (!requested.length) throw new DomainError(`pj domain ${input.action} needs at least one project id`, "invalid_id");
  const warnings: string[] = [];
  if (input.action === "link") {
    const unknown = requested.filter((id) => !Object.hasOwn(registry.projects, id));
    if (unknown.length && !input.allowDangling) {
      const domainNote = unknown.filter((id) => registry.domains && Object.hasOwn(registry.domains, id));
      throw new DomainError(
        `Not a registered project: ${unknown.join(", ")}${domainNote.length ? ` (${domainNote.join(", ")} is a domain; a domain links to projects only)` : ""}. Register it first, or pass --allow-dangling to record the edge anyway`,
        "unknown_project",
      );
    }
    for (const id of unknown) warnings.push(`${id} is not a registered project; the edge is dangling until it is`);
  }
  const manifestPath = join(record.repo_path, ".project.json");
  let read;
  try { read = await readManifest(manifestPath); }
  catch (error) { return asDomainError(error instanceof RegistryError ? error : new DomainError(`Cannot read ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`, "manifest_missing")); }
  if (read.id !== record.slug || !isDomainManifest(read.manifest)) {
    throw new DomainError(`${manifestPath} no longer declares domain ${record.slug}; run pj reindex there`, "manifest_invalid");
  }
  const current = normalizeDomainBlock(read.manifest.domain).projects;
  const changes = input.action === "link" ? requested.filter((id) => !current.includes(id)) : requested.filter((id) => current.includes(id));
  const unchanged = requested.filter((id) => !changes.includes(id));
  const projects = input.action === "link" ? [...current, ...changes] : current.filter((id) => !changes.includes(id));
  const result: DomainEdgeResult = {
    ok: true,
    apply: Boolean(input.apply),
    action: input.action,
    domain_id: record.slug,
    manifest_path: read.path,
    registryPath: location,
    requested,
    changes,
    unchanged,
    projects,
    changed: changes.length > 0,
    warnings,
  };
  if (!input.apply || !result.changed) return result;
  requireService(location, input.action === "link" ? "pj domain link --apply" : "pj domain unlink --apply");
  const next: Json = structuredClone(read.manifest);
  next.domain = { ...(next.domain as Json), projects };
  try { await writeManifest(read, next); } catch (error) { asDomainError(error); }
  reindex(location, read.path);
  return result;
}

export interface DomainInitInput {
  dir?: string;
  id?: string;
  name?: string;
  /** A flume portable-specialist id, or "none" (also null) for a domain with no one hired yet. */
  specialist?: string | null;
  about?: string;
  description?: string;
  aliases?: readonly string[];
  projects?: readonly string[];
  apply?: boolean;
  allowDangling?: boolean;
  registryPath?: string;
}

export interface DomainInitResult {
  ok: true;
  apply: boolean;
  /** "create" writes a new manifest; "update" merges into an existing domain manifest; "noop" changes nothing. */
  action: "create" | "update" | "noop";
  domain_id: string;
  manifest_path: string;
  registryPath: string;
  manifest: Json;
  indexed: boolean;
  warnings: string[];
}

function serialize(manifest: Json): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * Make an existing directory a registered domain: write a minimal `.project.json`
 * with `kind: "domain"` and index it. No board, no PM hire and no scaffold. Run
 * again on a domain manifest it merges what was passed (lists are unioned); it
 * never turns a project manifest into a domain.
 */
export async function initDomain(input: DomainInitInput): Promise<DomainInitResult> {
  const location = resolveRegistryLocation(input.registryPath);
  const dirInput = resolve(input.dir ?? process.cwd());
  if (!existsSync(dirInput) || !statSync(dirInput).isDirectory()) throw new DomainError(`Not a directory: ${dirInput}. pj domain init writes into an existing directory or repo`, "invalid_dir");
  const dir = realpathSync(dirInput);
  const manifestPath = join(dir, ".project.json");

  let existing: Json | undefined;
  let existingRaw: string | undefined;
  if (existsSync(manifestPath)) {
    if (lstatSync(manifestPath).isSymbolicLink()) throw new DomainError(`${manifestPath} is a symlink; the manifest must be a regular file`, "manifest_invalid");
    existingRaw = readFileSync(manifestPath, "utf8");
    try { existing = JSON.parse(existingRaw) as Json; }
    catch { throw new DomainError(`Malformed JSON: ${manifestPath}`, "manifest_invalid"); }
    if (!existing || typeof existing !== "object" || Array.isArray(existing)) throw new DomainError(`Expected a JSON object: ${manifestPath}`, "manifest_invalid");
    if (!isDomainManifest(existing)) {
      throw new DomainError(`${manifestPath} is a project manifest; pj domain init never converts a project into a domain. Pick a directory that is not already a project`, "not_a_domain");
    }
  }

  const need = (value: string | undefined, flag: string): string => {
    if (value === undefined || !value.trim()) throw new DomainError(`${flag} is required`, "missing_option");
    return value.trim();
  };
  const idSource = input.id ?? (typeof existing?.project_id === "string" ? existing.project_id : undefined);
  let id: string;
  try { id = normalizeProjectId(need(idSource, "--id")); }
  catch (error) { throw error instanceof DomainError ? error : new DomainError(error instanceof Error ? error.message : String(error), "invalid_id"); }
  if (existing && typeof existing.project_id === "string" && normalizeProjectId(existing.project_id) !== id) {
    throw new DomainError(`${manifestPath} already declares domain ${existing.project_id}, not ${id}`, "identity_conflict");
  }
  const existingBlock = existing ? normalizeDomainBlock(existing.domain) : undefined;
  const name = input.name?.trim() || (typeof existing?.project_name === "string" ? existing.project_name : "") || need(undefined, "--name");
  const about = input.about?.trim() ?? existingBlock?.about ?? need(undefined, "--about");
  const specialistInput = input.specialist === undefined ? undefined : input.specialist === null || input.specialist.trim().toLowerCase() === "none" ? null : input.specialist.trim();
  if (specialistInput === undefined && !existing) throw new DomainError("--specialist is required (a flume portable-specialist id, or none)", "missing_option");
  const specialist = specialistInput === undefined ? existingBlock!.specialist : specialistInput;
  if (specialist !== null && !isSpecialistId(specialist)) throw new DomainError(`Invalid --specialist ${JSON.stringify(specialist)}; use a portable-specialist id (letters, digits, hyphens) or none`, "invalid_specialist");
  const aliases = [...new Set([...(existingBlock?.aliases ?? []), ...(input.aliases ?? []).map((alias) => alias.trim()).filter(Boolean)])];
  const projects = [...new Set([...(existingBlock?.projects ?? []), ...normalizeIds(input.projects ?? [], "--project")])];

  const registry = loadProjectRegistry(location);
  if (Object.hasOwn(registry.projects, id)) throw new DomainError(`${id} is already a registered project (${registry.projects[id]!.repo_path}); domains and projects share one id namespace`, "identity_collision");
  const registered = registry.domains && Object.hasOwn(registry.domains, id) ? registry.domains[id] : undefined;
  if (registered && resolve(registered.repo_path) !== dir) throw new DomainError(`Domain ${id} is already registered at ${registered.repo_path}`, "identity_collision");
  const warnings: string[] = [];
  const unknown = projects.filter((project) => !Object.hasOwn(registry.projects, project));
  if (unknown.length && !input.allowDangling) {
    throw new DomainError(`Not a registered project: ${unknown.join(", ")}. Register it first, or pass --allow-dangling to record the edge anyway`, "unknown_project");
  }
  for (const project of unknown) warnings.push(`${project} is not a registered project; the edge is dangling until it is`);
  if (specialist !== null && !existsSync(specialistDir(specialist))) warnings.push(`specialist ${specialist} has no ${specialistDir(specialist)} yet`);

  const block: DomainBlock = { specialist, about, aliases, projects };
  const description = input.description?.trim() || (typeof existing?.project_description === "string" && existing.project_description ? existing.project_description : about);
  const manifest: Json = existing
    ? { ...existing, project_id: id, project_name: name, project_description: description, kind: "domain", domain: { ...(existing.domain as Json), ...block } }
    : { project_id: id, project_name: name, project_description: description, repo_path: dir, kind: "domain", domain: block };
  delete manifest.project_slug;
  try { validateManifestShape(manifest, manifestPath); } catch (error) { asDomainError(error); }

  const text = serialize(manifest);
  const action: DomainInitResult["action"] = existingRaw === undefined ? "create" : existingRaw === text ? "noop" : "update";
  const result: DomainInitResult = { ok: true, apply: Boolean(input.apply), action, domain_id: id, manifest_path: manifestPath, registryPath: location, manifest, indexed: false, warnings };
  if (!input.apply) return result;
  requireService(location, "pj domain init --apply");
  if (action === "create") {
    // Create-only: link() fails with EEXIST if another writer made the manifest first, and the temp file never shows as .project.json.
    const temp = join(dir, `.project.json.${randomUUID()}.tmp`);
    try {
      writeFileSync(temp, text, { flag: "wx", mode: 0o644 });
      try { linkSync(temp, manifestPath); }
      catch (error) { throw new DomainError(`Cannot create ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`, "manifest_exists"); }
    } finally { try { unlinkSync(temp); } catch { /* temp may already be gone */ } }
  } else if (action === "update") {
    let read;
    try { read = await readManifest(manifestPath); } catch (error) { return asDomainError(error); }
    try { await writeManifest(read, manifest); } catch (error) { asDomainError(error); }
  }
  reindex(location, manifestPath);
  result.indexed = true;
  return result;
}

