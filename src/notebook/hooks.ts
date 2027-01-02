import { runChild, assertOperationActive } from "../lifecycle/operation";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isRegistryServiceLocation } from "../project/index";
import { PJANGLER_VERSION } from "../utils/version";
import { captureGitSnapshot } from "./git-evidence";
import { sha256Hex } from "./notes";
import type { NotebookModule } from "./module";
import {
  admitCaptureReceipt,
  createOverviewClaim,
  createSessionBaseline,
  deriveSessionKey,
  readOverviewClaim,
  readSessionBaseline,
} from "./state";
import { NOTEBOOK_POLICY_VERSION, NotebookError } from "./types";

export interface ClaudeSessionHookPayloadV1 {
  session_id?: unknown;
  cwd?: unknown;
  hook_event_name?: unknown;
  client_name?: unknown;
  source?: unknown;
  [key: string]: unknown;
}

export interface NotebookHookResultV1 {
  exitCode: 0;
  stdout: string;
  stderr: string;
  outcome: "captured" | "deduplicated" | "retention-pressure" | "state-integrity" | "primed" | "skipped" | "failed-open";
  receiptId?: string;
}

export interface NotebookHookRuntime {
  spawnWorker(receiptId: string, projectSlug: string): void;
  now(): Date;
}

export function captureWorkerEnvironment(
  source: NodeJS.ProcessEnv,
  projectSlug: string,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    PJ_NOTEBOOK_WORKER_PROJECT_SLUG: projectSlug,
  };
  for (const name of [
    "HOME",
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_DATA_HOME",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TZ",
    "OPEN_NOTEBOOK_PASSWORD",
  ] as const) {
    const value = source[name];
    if (typeof value === "string" && value.length > 0) result[name] = value;
  }
  const registryPath = source.PJ_PROJECT_REGISTRY;
  if (typeof registryPath === "string" && (isAbsolute(registryPath) || isRegistryServiceLocation(registryPath)) && !registryPath.includes("\0") && Buffer.byteLength(registryPath, "utf8") <= 4_096) {
    result.PJ_PROJECT_REGISTRY = isRegistryServiceLocation(registryPath) ? registryPath : resolve(registryPath);
  }
  const registryUrl = source.PJ_REGISTRY_URL;
  if (typeof registryUrl === "string" && isRegistryServiceLocation(registryUrl) && !registryUrl.includes("\0") && Buffer.byteLength(registryUrl, "utf8") <= 4_096) {
    result.PJ_REGISTRY_URL = registryUrl;
  }
  return result;
}

const DEFAULT_RUNTIME: NotebookHookRuntime = {
  now: () => new Date(),
  spawnWorker(receiptId, projectSlug) {
    const entry = process.argv[1];
    if (!entry) return;
    const child = spawn(process.execPath, [entry, "notebook", "worker", "capture", "--receipt-id", receiptId], {
      detached: true,
      stdio: "ignore",
      env: captureWorkerEnvironment(process.env, projectSlug),
    });
    child.unref();
  },
};

interface SkillExportManifestV1 {
  schema_version: 1;
  skill: "project-notebook";
  files: Array<{ path: string; sha256: string; mode: "0644" | "0755" }>;
}

function bundledSkillCandidates(): string[] {
  const candidates: string[] = [];
  let cursor = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth++) {
    candidates.push(join(cursor, "dist", "assets", "project-notebook-skill"), join(cursor, "assets", "project-notebook-skill"));
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return [...new Set(candidates.map((candidate) => resolve(candidate)))];
}

function safeSkillRelativePath(value: string): boolean {
  if (!value || value.startsWith("/") || value.includes("\0")) return false;
  const parts = value.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part === ".git" || part === "node_modules" || part === "__pycache__")) return false;
  const leaf = parts.at(-1)!.toLowerCase();
  return !(/\.(?:bak(?:-.+)?|orig|pid|sock|log|db-wal|db-shm)$/u.test(leaf) || leaf.endsWith("~") || leaf === ".env" || leaf.startsWith(".env."));
}

function assertOwnedSkillTree(source: string): void {
  assertNoSymlinkComponents(source);
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  const walk = (directory: string) => {
    const directoryStat = lstatSync(directory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new NotebookError("CONFLICT", "Project Notebook skill source contains a non-directory component");
    if (uid !== undefined && directoryStat.uid !== uid) throw new NotebookError("CONFLICT", "Project Notebook skill source is not owned by the current user");
    if (directoryStat.mode & 0o7002) throw new NotebookError("CONFLICT", "Project Notebook skill source has unsafe directory mode bits");
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && (entry.name === "__pycache__" || entry.name === ".git" || entry.name === "node_modules")) continue;
      const path = join(directory, entry.name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new NotebookError("CONFLICT", "Project Notebook skill source contains a symlink");
      if (entry.isDirectory()) walk(path);
      else if (!entry.isFile()) throw new NotebookError("CONFLICT", "Project Notebook skill source contains a non-regular entry");
      else {
        if (uid !== undefined && stat.uid !== uid) throw new NotebookError("CONFLICT", "Project Notebook skill file is not owned by the current user");
        if (stat.mode & 0o7002) throw new NotebookError("CONFLICT", "Project Notebook skill file has unsafe mode bits");
      }
    }
  };
  walk(source);
}

function enumerateSkillPayload(source: string): SkillExportManifestV1["files"] {
  const result: SkillExportManifestV1["files"] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      if (entry.isDirectory() && (entry.name === "__pycache__" || entry.name === ".git" || entry.name === "node_modules")) continue;
      const path = join(directory, entry.name);
      const rel = relative(source, path).split(sep).join("/");
      // PJAN-84: `.source.yaml` is Skillex's provenance metadata about its own
      // extracted copy, rewritten on every re-sync. It is generated, like the
      // manifest and the checksums, and must not participate in the digest.
      if (!rel.includes("/") && (rel === "export-manifest.json" || rel === "SHA256SUMS" || rel === ".source.yaml")) continue;
      if (!safeSkillRelativePath(rel)) throw new NotebookError("CONFLICT", `Project Notebook skill export path is unsafe: ${rel}`);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new NotebookError("CONFLICT", "Project Notebook skill export contains a symlink");
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const expectedMode = rel.endsWith(".sh") || rel.startsWith("scripts/") ? "0755" : "0644";
        result.push({ path: rel, sha256: createHash("sha256").update(readFileSync(path)).digest("hex"), mode: expectedMode });
      } else throw new NotebookError("CONFLICT", "Project Notebook skill export contains a non-regular entry");
    }
  };
  walk(source);
  return result.sort((a, b) => a.path.localeCompare(b.path, "en"));
}

function parsePackedManifest(source: string): SkillExportManifestV1 | null {
  const manifestPath = join(source, "export-manifest.json");
  if (!existsSync(manifestPath)) return null;
  const value = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new NotebookError("CONFLICT", "Project Notebook skill export manifest is invalid");
  const manifest = value as Partial<SkillExportManifestV1>;
  if (manifest.schema_version !== 1 || manifest.skill !== "project-notebook" || !Array.isArray(manifest.files)) throw new NotebookError("CONFLICT", "Project Notebook skill export manifest is incompatible");
  const paths = new Set<string>();
  for (const entry of manifest.files) {
    if (!entry || typeof entry.path !== "string" || !/^[a-f0-9]{64}$/u.test(entry.sha256) || !/^(?:0644|0755)$/u.test(entry.mode)) throw new NotebookError("CONFLICT", "Project Notebook skill export entry is invalid");
    if (!safeSkillRelativePath(entry.path) || paths.has(entry.path)) throw new NotebookError("CONFLICT", "Project Notebook skill export path is unsafe or duplicated");
    paths.add(entry.path);
    const path = join(source, ...entry.path.split("/"));
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new NotebookError("CONFLICT", "Project Notebook skill export contains a non-regular entry");
    const actual = createHash("sha256").update(readFileSync(path)).digest("hex");
    if (actual !== entry.sha256) throw new NotebookError("CONFLICT", `Project Notebook skill digest mismatch: ${entry.path}`);
    const actualMode = stat.mode & 0o777;
    const executable = entry.mode === "0755";
    // npm may apply the caller's cooperative umask and unpack 0644/0755 as
    // 0664/0775. The manifest mode is the exact installed-payload mode; source
    // verification accepts only that harmless group-write delta, requires the
    // owner executable bit when declared, and still rejects world/special bits
    // through assertOwnedSkillTree().
    if ((executable && (actualMode & 0o100) === 0) || (!executable && (actualMode & 0o111) !== 0)
      || (actualMode & ~((executable ? 0o755 : 0o644) | 0o020)) !== 0) {
      throw new NotebookError("CONFLICT", `Project Notebook skill mode mismatch: ${entry.path}`);
    }
  }
  const actualPaths = enumerateSkillPayload(source).map((entry) => entry.path);
  if (JSON.stringify(actualPaths) !== JSON.stringify(manifest.files.map((entry) => entry.path))) throw new NotebookError("CONFLICT", "Project Notebook skill manifest does not exactly enumerate its payload");
  const sums = `${manifest.files.map((entry) => `${entry.sha256}  ${entry.path}`).join("\n")}\n`;
  if (!existsSync(join(source, "SHA256SUMS")) || readFileSync(join(source, "SHA256SUMS"), "utf8") !== sums) throw new NotebookError("CONFLICT", "Project Notebook skill SHA256SUMS is missing or stale");
  return manifest as SkillExportManifestV1;
}

function expectedPackedSkill(): { source: string; manifest: SkillExportManifestV1; digest: string } {
  for (const candidate of bundledSkillCandidates()) {
    if (!existsSync(join(candidate, "export-manifest.json"))) continue;
    assertOwnedSkillTree(candidate);
    const manifest = parsePackedManifest(candidate);
    if (!manifest) continue;
    const digest = createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
    return { source: candidate, manifest, digest };
  }
  throw new NotebookError("NOT_CONFIGURED", "PJángler package has no verified Project Notebook skill export");
}

function isCanonicalSkillexProjectionPath(path: string): boolean {
  return resolve(path).split(sep).join("/").endsWith("/all-skills/project-notebook");
}

function isVerifiedCanonicalSkillexProjection(path: string): boolean {
  if (!isCanonicalSkillexProjectionPath(path)) return false;
  try { verifyProjectNotebookSkillExport(path); return true; }
  catch { return false; }
}

/**
 * PJAN-82: name the files that actually differ.
 *
 * `verifyProjectNotebookSkillExport` only ever said "does not match the
 * package-pinned export digest", which is unactionable: the operator is told a
 * tree of eleven files is wrong and nothing about which one. A single
 * uncommitted edit to one hook script in the Skillex working copy is what took
 * `pj init` down, and the only way to find it was to hand-diff the trees.
 */
export function describeProjectNotebookSkillDrift(source: string): string[] {
  let expected;
  try { expected = expectedPackedSkill(); }
  catch { return ["the PJángler package carries no verified Project Notebook export to compare against"]; }
  let actual: SkillExportManifestV1["files"];
  try {
    const absolute = resolve(source);
    const packed = parsePackedManifest(absolute);
    actual = packed?.files ?? enumerateSkillPayload(absolute);
  } catch (error) {
    return [boundedDiagnostic(error)];
  }
  const pinned = new Map(expected.manifest.files.map((entry) => [entry.path, entry]));
  const present = new Map(actual.map((entry) => [entry.path, entry]));
  const drift: string[] = [];
  for (const entry of actual) {
    const match = pinned.get(entry.path);
    if (!match) { drift.push(`${entry.path}: not part of the pinned export`); continue; }
    if (match.sha256 !== entry.sha256) drift.push(`${entry.path}: content differs from the pinned export`);
    else if (match.mode !== entry.mode) drift.push(`${entry.path}: mode ${entry.mode} differs from pinned ${match.mode}`);
  }
  for (const entry of expected.manifest.files) {
    if (!present.has(entry.path)) drift.push(`${entry.path}: missing from the projection`);
  }
  return drift.length ? drift.slice(0, 20) : ["no per-file drift detected; the export enumeration itself differs"];
}

export function verifyProjectNotebookSkillExport(source: string): SkillExportManifestV1 {
  const absolute = resolve(source);
  assertOwnedSkillTree(absolute);
  const packed = parsePackedManifest(absolute);
  const actual = packed ?? { schema_version: 1 as const, skill: "project-notebook" as const, files: enumerateSkillPayload(absolute) };
  const expected = expectedPackedSkill();
  if (absolute !== expected.source && JSON.stringify(actual.files) !== JSON.stringify(expected.manifest.files)) {
    throw new NotebookError("CONFLICT", "Configured Project Notebook skill does not match the package-pinned export digest");
  }
  return actual;
}

export function resolveProjectNotebookSkillSource(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.PJ_PROJECT_NOTEBOOK_SKILL_ROOT) {
    const explicit = resolve(env.PJ_PROJECT_NOTEBOOK_SKILL_ROOT);
    if (!existsSync(join(explicit, "SKILL.md"))) throw new NotebookError("NOT_CONFIGURED", "Configured Project Notebook skill source is unavailable");
    verifyProjectNotebookSkillExport(explicit);
    return explicit;
  }
  if (env.PJ_SKILLS_REGISTRY_ROOT) {
    const canonical = resolve(env.PJ_SKILLS_REGISTRY_ROOT, "all-skills", "project-notebook");
    if (existsSync(join(canonical, "SKILL.md"))) {
      verifyProjectNotebookSkillExport(canonical);
      return canonical;
    }
  }
  try { return expectedPackedSkill().source; }
  catch { return null; }
}

/**
 * PJAN-82: the reason PJángler will not touch the host skill projection.
 *
 * This is an advisory about the operator's machine, never a project defect.
 * `repair` is the exact command that clears it.
 */
export interface ProjectNotebookHostBlockV1 {
  code: "projection-drift" | "projection-foreign" | "skills-root-unsupported";
  summary: string;
  details: string[];
  repair: string;
  /** The canonical Skillex projection directory, when one was identified and is repairable. */
  repairable_source?: string;
}

type SkillsRootProbe =
  | { state: "absent" }
  | { state: "plain" }
  | { state: "adopted"; source: string }
  | { state: "declined"; block: ProjectNotebookHostBlockV1 };

const REPAIR_COMMAND = "pj notebook skill --apply";

/**
 * PJAN-82: probe, do not enforce.
 *
 * This used to throw `CONFLICT "Existing skills root is not a verified
 * canonical Skillex projection"` for every non-adoptable host topology. That
 * exception travelled all the way up through `NotebookRecipe.applyLocal` into
 * `ProjectRecipe`'s error list and tripped the fresh-target rollback, so one
 * uncommitted edit in a Skillex working copy `rm -rf`'d a brand-new project
 * that had already been fully rendered. Adoption is opportunistic: declining to
 * adopt must read as "leave the host alone", not "destroy the work".
 */
function probeCanonicalSkillexRootProjection(skillsRoot: string, link: string): SkillsRootProbe {
  let rootLink;
  try { rootLink = lstatSync(skillsRoot); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent" };
    throw error;
  }
  if (!rootLink.isSymbolicLink()) return { state: "plain" };

  const decline = (code: ProjectNotebookHostBlockV1["code"], summary: string, details: string[] = []): SkillsRootProbe =>
    ({ state: "declined", block: { code, summary, details, repair: REPAIR_COMMAND } });

  try {
    // Only the exact user-owned Skillex fanout topology may cross this
    // otherwise strict no-symlink boundary. Nothing is created or replaced
    // through the link: the existing projection is authenticated and kept.
    assertNoSymlinkComponents(dirname(skillsRoot));
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
    if (uid !== undefined && rootLink.uid !== uid) throw new Error("owner");

    const globalRoot = realpathSync(skillsRoot);
    assertNoSymlinkComponents(globalRoot);
    const globalStat = lstatSync(globalRoot);
    if (!globalStat.isDirectory() || globalStat.isSymbolicLink()) throw new Error("root-type");
    if (uid !== undefined && globalStat.uid !== uid) throw new Error("root-owner");
    if (globalStat.mode & 0o7002) throw new Error("root-mode");
    const skillSetsRoot = dirname(globalRoot);
    if (basename(globalRoot) !== "global" || basename(skillSetsRoot) !== "skill-sets") throw new Error("layout");

    const checkoutRoot = dirname(skillSetsRoot);
    const expectedSource = join(checkoutRoot, "all-skills", "project-notebook");
    const linkStat = lstatSync(link);
    if (!linkStat.isSymbolicLink()) throw new Error("projection-type");
    if (uid !== undefined && linkStat.uid !== uid) throw new Error("projection-owner");
    const projectedSource = realpathSync(link);
    if (projectedSource !== realpathSync(expectedSource)) throw new Error("projection-target");
    if (!isVerifiedCanonicalSkillexProjection(projectedSource)) {
      return {
        state: "declined",
        block: {
          code: "projection-drift",
          summary: `Canonical Skillex projection of project-notebook has drifted from the version-pinned export at ${projectedSource}`,
          details: describeProjectNotebookSkillDrift(projectedSource),
          repair: REPAIR_COMMAND,
          repairable_source: projectedSource,
        },
      };
    }
    return { state: "adopted", source: projectedSource };
  } catch (error) {
    if (error instanceof NotebookError) {
      return decline("projection-drift", error.message, describeProjectNotebookSkillDrift(link));
    }
    return decline(
      "skills-root-unsupported",
      `${skillsRoot} is a symlink but not the supported Skillex fanout topology (<checkout>/skill-sets/global with project-notebook projected from <checkout>/all-skills)`,
      [`probe rejected at: ${error instanceof Error ? error.message : String(error)}`],
    );
  }
}

export interface ProjectNotebookSkillInstallV1 {
  installed: boolean;
  path: string;
  digest: string;
  /** Set when the host projection is owned elsewhere and was deliberately left untouched. */
  blocked?: ProjectNotebookHostBlockV1;
}

export function installPackagedProjectNotebookSkill(input: { source?: string; env?: NodeJS.ProcessEnv } = {}): ProjectNotebookSkillInstallV1 {
  const env = input.env ?? process.env;
  const source = input.source ?? resolveProjectNotebookSkillSource(env);
  if (!source) throw new NotebookError("NOT_CONFIGURED", "Project Notebook skill source is unavailable");
  const manifest = verifyProjectNotebookSkillExport(source);
  const digest = createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
  const home = env.HOME;
  if (!home || !resolve(home).startsWith("/")) throw new NotebookError("NOT_CONFIGURED", "A trusted HOME is required to install the Project Notebook skill");
  const skillsRoot = join(home, ".agents", "skills");
  const link = join(skillsRoot, "project-notebook");
  const probe = probeCanonicalSkillexRootProjection(skillsRoot, link);
  if (probe.state === "adopted") return { installed: false, path: link, digest };
  // A symlinked skills root PJángler cannot authenticate is never written
  // through: the fall-through below would `mkdir` and no-symlink-assert the
  // root, which cannot succeed for a symlink. Report and leave it alone.
  if (probe.state === "declined") return { installed: false, path: link, digest, blocked: probe.block };
  const dataRoot = resolve(env.XDG_DATA_HOME || join(home, ".local", "share"), "pjangler", "skills", "project-notebook");
  const payload = join(dataRoot, `${PJANGLER_VERSION}-${digest}`);
  assertNoSymlinkComponents(dirname(dataRoot), true);
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  assertNoSymlinkComponents(dataRoot);
  const dataStat = lstatSync(dataRoot);
  if (!dataStat.isDirectory() || dataStat.isSymbolicLink() || (typeof process.getuid === "function" && dataStat.uid !== process.getuid())) throw new NotebookError("CONFLICT", "Project Notebook skill data root is not a current-user directory");
  chmodSync(dataRoot, 0o700);
  if (!existsSync(payload)) {
    const staging = join(dataRoot, `.staging-${randomUUID()}`);
    mkdirSync(staging, { recursive: false, mode: 0o700 });
    try {
      for (const entry of manifest.files) {
        const destination = join(staging, ...entry.path.split("/"));
        mkdirSync(dirname(destination), { recursive: true, mode: 0o755 });
        copyFileSync(join(source, ...entry.path.split("/")), destination);
        const mode = entry.mode === "0755" ? 0o755 : 0o644;
        chmodSync(destination, mode);
        const fd = openSync(destination, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
          const current = fstatSync(fd);
          if (!current.isFile()) throw new NotebookError("CONFLICT", `Installed skill entry is not regular: ${entry.path}`);
          fsyncSync(fd);
        } finally { closeSync(fd); }
      }
      writeFileSync(join(staging, "export-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644, flag: "wx" });
      writeFileSync(join(staging, "SHA256SUMS"), `${manifest.files.map((entry) => `${entry.sha256}  ${entry.path}`).join("\n")}\n`, { mode: 0o644, flag: "wx" });
      verifyProjectNotebookSkillExport(staging);
      renameSync(staging, payload);
    } finally {
      if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
    }
  } else {
    const stat = lstatSync(payload);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new NotebookError("CONFLICT", "Installed Project Notebook payload is not a real directory");
    verifyProjectNotebookSkillExport(payload);
  }
  assertNoSymlinkComponents(skillsRoot, true);
  mkdirSync(skillsRoot, { recursive: true, mode: 0o700 });
  assertNoSymlinkComponents(skillsRoot);
  let linkExists = existsSync(link);
  if (!linkExists) {
    try { lstatSync(link); linkExists = true; } catch { /* absent */ }
  }
  if (linkExists) {
    // PJAN-82: refusing to replace a foreign path is correct. Throwing about it
    // is not — the safety property is "do not write", and that is satisfied by
    // returning. A customized global skill path is an operator decision, not a
    // reason to fail the project transaction that happened to observe it.
    const foreign = (details: string[]): ProjectNotebookSkillInstallV1 => ({
      installed: false,
      path: link,
      digest,
      blocked: {
        code: "projection-foreign",
        summary: `${link} is customized or foreign; PJángler will not replace it`,
        details,
        repair: REPAIR_COMMAND,
      },
    });
    const stat = lstatSync(link);
    if (!stat.isSymbolicLink()) return foreign(["the path is a real file or directory, not a PJángler-owned link"]);
    const target = realpathSync(link);
    if (target !== realpathSync(payload) && !isVerifiedCanonicalSkillexProjection(target)) {
      return foreign(isCanonicalSkillexProjectionPath(target)
        ? describeProjectNotebookSkillDrift(target)
        : [`the link targets ${target}, which is neither the pinned payload nor a canonical Skillex projection`]);
    }
    try { verifyProjectNotebookSkillExport(target); }
    catch { return foreign(describeProjectNotebookSkillDrift(target)); }
    return { installed: false, path: link, digest };
  }
  symlinkSync(payload, link, "dir");
  collectSupersededPayloads(dataRoot, [payload, link]);
  return { installed: true, path: link, digest };
}

/**
 * PJAN-84: collect superseded payloads.
 *
 * Each re-pin materializes an immutable `<version>-<digest>` directory under the
 * XDG data root and nothing ever removed the previous one, so the store grew by
 * a full copy of the skill on every PJangler release and every content change.
 *
 * Exactly one payload can be in use: the hook command is the fixed path
 * `$HOME/.agents/skills/project-notebook`, a single link. So anything that is
 * neither the payload just written nor the target of that link is unreachable.
 * Deliberately narrow: only direct children of the data root whose names match
 * the `<version>-<64 hex>` shape are considered, a staging directory in flight is
 * skipped, and a failure to remove one is swallowed — reclaiming disk must never
 * be able to fail an install.
 */
function collectSupersededPayloads(dataRoot: string, keep: readonly string[]): string[] {
  const kept = new Set<string>();
  for (const path of keep) {
    try { kept.add(realpathSync(path)); }
    catch { /* absent or unreadable: nothing to keep */ }
  }
  const removed: string[] = [];
  let entries: string[];
  try { entries = readdirSync(dataRoot); }
  catch { return removed; }
  for (const name of entries) {
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?-[0-9a-f]{64}$/u.test(name)) continue;
    const candidate = join(dataRoot, name);
    try {
      const stat = lstatSync(candidate);
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      if (kept.has(realpathSync(candidate))) continue;
      rmSync(candidate, { recursive: true, force: true });
      removed.push(candidate);
    } catch { /* leave anything that resists inspection or removal */ }
  }
  return removed;
}

export interface ProjectNotebookSkillRepairV1 {
  status: "clean" | "planned" | "repaired" | "blocked";
  summary: string;
  source: string | null;
  drift: string[];
  changed_files: string[];
}

/**
 * PJAN-82: repair a drifted canonical Skillex projection from the pinned export.
 *
 * PJángler owns these bytes: `dist/assets/project-notebook-skill` is tracked in
 * this repository and `<skillex>/all-skills/project-notebook` carries a
 * `.source.yaml` recording itself as an extraction of it. So the projection is
 * downstream, and reconciling it means writing PJángler's pinned content back
 * over the local edit — not adopting the local edit.
 *
 * Only the exact manifest payload is written, and only into a path proved to be
 * the canonical projection through the same topology probe the installer uses.
 * Files not in the manifest are removed because their presence is itself the
 * drift; anything that is not a regular file blocks the repair rather than
 * being deleted.
 */
export function repairProjectNotebookSkillProjection(input: { env?: NodeJS.ProcessEnv; apply?: boolean } = {}): ProjectNotebookSkillRepairV1 {
  const env = input.env ?? process.env;
  const home = env.HOME;
  if (!home || !resolve(home).startsWith("/")) throw new NotebookError("NOT_CONFIGURED", "A trusted HOME is required to repair the Project Notebook skill projection");
  const skillsRoot = join(home, ".agents", "skills");
  const link = join(skillsRoot, "project-notebook");
  const probe = probeCanonicalSkillexRootProjection(skillsRoot, link);
  if (probe.state === "adopted") return { status: "clean", summary: "Canonical Skillex projection already matches the version-pinned export", source: probe.source, drift: [], changed_files: [] };
  if (probe.state !== "declined") {
    return { status: "clean", summary: "No canonical Skillex projection is in use; the version-pinned payload is installed directly", source: null, drift: [], changed_files: [] };
  }
  const source = probe.block.repairable_source;
  if (!source) return { status: "blocked", summary: probe.block.summary, source: null, drift: probe.block.details, changed_files: [] };

  const expected = expectedPackedSkill();
  const wanted = new Set(expected.manifest.files.map((entry) => entry.path));
  assertOwnedSkillTree(source);
  const present: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const rel = relative(source, path).split(sep).join("/");
      if (entry.isDirectory()) { walk(path); continue; }
      if (!entry.isFile()) throw new NotebookError("CONFLICT", `Refusing to repair a projection containing a non-regular entry: ${rel}`);
      // PJAN-84: `.source.yaml` is Skillex's provenance metadata about its own
      // extracted copy, rewritten on every re-sync. It is generated, like the
      // manifest and the checksums, and must not participate in the digest.
      if (!rel.includes("/") && (rel === "export-manifest.json" || rel === "SHA256SUMS" || rel === ".source.yaml")) continue;
      present.push(rel);
    }
  };
  walk(source);
  const stale = present.filter((rel) => !wanted.has(rel)).sort();
  const changed = expected.manifest.files
    .filter((entry) => {
      const path = join(source, ...entry.path.split("/"));
      if (!existsSync(path)) return true;
      const stat = lstatSync(path);
      if (!stat.isFile()) return true;
      if (createHash("sha256").update(readFileSync(path)).digest("hex") !== entry.sha256) return true;
      const mode = stat.mode & 0o777;
      const executable = entry.mode === "0755";
      return (executable && (mode & 0o100) === 0) || (!executable && (mode & 0o111) !== 0);
    })
    .map((entry) => entry.path);

  const affected = [...new Set([...changed, ...stale])].sort();
  if (!affected.length) {
    return { status: "blocked", summary: `${source} does not verify against the pinned export, but no per-file difference was found`, source, drift: probe.block.details, changed_files: [] };
  }
  if (!input.apply) {
    return {
      status: "planned",
      summary: `Would restore ${affected.length} file(s) in ${source} from the version-pinned export`,
      source,
      drift: probe.block.details,
      changed_files: affected.map((rel) => join(source, ...rel.split("/"))),
    };
  }
  for (const rel of stale) rmSync(join(source, ...rel.split("/")), { force: true });
  for (const rel of changed) {
    const destination = join(source, ...rel.split("/"));
    const entry = expected.manifest.files.find((item) => item.path === rel)!;
    mkdirSync(dirname(destination), { recursive: true, mode: 0o755 });
    copyFileSync(join(expected.source, ...rel.split("/")), destination);
    chmodSync(destination, entry.mode === "0755" ? 0o755 : 0o644);
  }
  verifyProjectNotebookSkillExport(source);
  return {
    status: "repaired",
    summary: `Restored ${affected.length} file(s) in ${source} from the version-pinned export; commit the change in the Skillex checkout`,
    source,
    drift: probe.block.details,
    changed_files: affected.map((rel) => join(source, ...rel.split("/"))),
  };
}

export interface ProjectNotebookHookCheckV1 {
  ok: boolean;
  findings: Array<{ kind: string; event: string; message: string }>;
}

export interface ProjectNotebookIntegrationObservationV1 {
  skill_installed: boolean;
  hooks_projected: boolean;
  details: string[];
  /**
   * PJAN-82: set when the global skill projection is owned outside PJángler.
   * Audits must report this as a host advisory, never as a defect of the
   * repository being audited — the repository cannot fix it and must not be
   * failed for it.
   */
  blocked?: ProjectNotebookHostBlockV1;
}

export async function inspectProjectNotebookIntegrationAsync(env: NodeJS.ProcessEnv = process.env): Promise<ProjectNotebookIntegrationObservationV1> {
  const home = env.HOME;
  if (!home) return { skill_installed: false, hooks_projected: false, details: ["HOME is unavailable"] };
  const skillsRoot = join(home, ".agents", "skills");
  const link = join(skillsRoot, "project-notebook");
  try {
    const expected = expectedPackedSkill();
    const dataRoot = resolve(env.XDG_DATA_HOME || join(home, ".local", "share"), "pjangler", "skills", "project-notebook");
    const expectedPayload = join(dataRoot, `${PJANGLER_VERSION}-${expected.digest}`);
    const probe = probeCanonicalSkillexRootProjection(skillsRoot, link);
    if (probe.state === "declined") return { skill_installed: false, hooks_projected: false, details: probe.block.details, blocked: probe.block };
    const stat = lstatSync(link);
    if (!stat.isSymbolicLink()) return { skill_installed: false, hooks_projected: false, details: ["Project Notebook skill path is not an owned link"], blocked: { code: "projection-foreign", summary: `${link} is not a PJángler-owned link`, details: ["the path is a real file or directory"], repair: REPAIR_COMMAND } };
    const source = realpathSync(link);
    const packedPayloadMatches = existsSync(expectedPayload) && source === realpathSync(expectedPayload);
    if (!packedPayloadMatches && !isVerifiedCanonicalSkillexProjection(source)) {
      const details = isCanonicalSkillexProjectionPath(source) ? describeProjectNotebookSkillDrift(source) : [`the link targets ${source}, which is neither the version-pinned payload nor a canonical Skillex projection`];
      return { skill_installed: false, hooks_projected: false, details, blocked: { code: isCanonicalSkillexProjectionPath(source) ? "projection-drift" : "projection-foreign", summary: `Project Notebook skill link targets a foreign or stale payload: ${source}`, details, repair: REPAIR_COMMAND } };
    }
    verifyProjectNotebookSkillExport(source);
    const hooks = await checkProjectNotebookHooksAsync({ source, env });
    return { skill_installed: true, hooks_projected: hooks.ok, details: hooks.findings.map((finding) => `${finding.kind}:${finding.event}:${finding.message}`).slice(0, 20) };
  } catch (error) {
    assertOperationActive();
    return { skill_installed: false, hooks_projected: false, details: [boundedDiagnostic(error)] };
  }
}

export function inspectProjectNotebookIntegration(env: NodeJS.ProcessEnv = process.env): ProjectNotebookIntegrationObservationV1 {
  const home = env.HOME;
  if (!home) return { skill_installed: false, hooks_projected: false, details: ["HOME is unavailable"] };
  const skillsRoot = join(home, ".agents", "skills");
  const link = join(skillsRoot, "project-notebook");
  try {
    const expected = expectedPackedSkill();
    const dataRoot = resolve(env.XDG_DATA_HOME || join(home, ".local", "share"), "pjangler", "skills", "project-notebook");
    const expectedPayload = join(dataRoot, `${PJANGLER_VERSION}-${expected.digest}`);
    const probe = probeCanonicalSkillexRootProjection(skillsRoot, link);
    if (probe.state === "declined") return { skill_installed: false, hooks_projected: false, details: probe.block.details, blocked: probe.block };
    const stat = lstatSync(link);
    if (!stat.isSymbolicLink()) {
      return {
        skill_installed: false,
        hooks_projected: false,
        details: ["Project Notebook skill path is not an owned link"],
        blocked: { code: "projection-foreign", summary: `${link} is not a PJángler-owned link`, details: ["the path is a real file or directory"], repair: REPAIR_COMMAND },
      };
    }
    const source = realpathSync(link);
    const packedPayloadMatches = existsSync(expectedPayload) && source === realpathSync(expectedPayload);
    if (!packedPayloadMatches && !isVerifiedCanonicalSkillexProjection(source)) {
      const details = isCanonicalSkillexProjectionPath(source)
        ? describeProjectNotebookSkillDrift(source)
        : [`the link targets ${source}, which is neither the version-pinned payload nor a canonical Skillex projection`];
      return {
        skill_installed: false,
        hooks_projected: false,
        details,
        blocked: {
          code: isCanonicalSkillexProjectionPath(source) ? "projection-drift" : "projection-foreign",
          summary: `Project Notebook skill link targets a foreign or stale payload: ${source}`,
          details,
          repair: REPAIR_COMMAND,
        },
      };
    }
    verifyProjectNotebookSkillExport(source);
    const hooks = checkProjectNotebookHooks({ source, env });
    return {
      skill_installed: true,
      hooks_projected: hooks.ok,
      details: hooks.findings.map((finding) => `${finding.kind}:${finding.event}:${finding.message}`).slice(0, 20),
    };
  } catch (error) {
    return { skill_installed: false, hooks_projected: false, details: [boundedDiagnostic(error)] };
  }
}

/** Hard deadline of one projector child (check or install). PJAN-197 names it; the value is unchanged. */
const PROJECTOR_TIMEOUT_MS = 5_000;

/**
 * Any spawnSync `error` (ETIMEDOUT, ENOBUFS, EPERM) makes the child's outcome
 * unverified, whatever its status: a child that exited 0 before the parent's
 * kill timer ran reports status 0 with its stdout dropped.
 */
function projectorUnverified(result: { error?: Error }): boolean {
  return result.error !== undefined;
}

function projectorUnverifiedMessage(action: string, result: { error?: Error }): string {
  const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ETIMEDOUT" ? `${action} timed out after ${PROJECTOR_TIMEOUT_MS} ms` : `${action} did not complete (${code ?? result.error?.message ?? "unknown error"})`;
}

function projectorArguments(source: string, command: "check" | "install", input: { target: string; stateHome?: string }): string[] {
  const script = join(source, "scripts", "project-hooks.py");
  const args = [script, command, "--master", join(source, "hooks", "hooks.master.json"), "--fragment", join(source, "hooks", "claude.settings.json"), "--target", input.target];
  if (command === "check") args.push("--json");
  else if (input.stateHome) args.push("--state-home", input.stateHome);
  return args;
}

function projectorEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
  };
  if (env.HOME) result.HOME = env.HOME;
  if (env.XDG_STATE_HOME) result.XDG_STATE_HOME = env.XDG_STATE_HOME;
  return result;
}

export async function checkProjectNotebookHooksAsync(input: { source?: string; env?: NodeJS.ProcessEnv; target?: string } = {}): Promise<ProjectNotebookHookCheckV1> {
  const env = input.env ?? process.env;
  const source = input.source ?? resolveProjectNotebookSkillSource(env);
  if (!source) throw new NotebookError("NOT_CONFIGURED", "Project Notebook skill source is unavailable; reinstall or rebuild PJangler");
  verifyProjectNotebookSkillExport(source);
  const home = env.HOME;
  if (!home) throw new NotebookError("NOT_CONFIGURED", "HOME is required to check Project Notebook hooks");
  const target = resolve(input.target ?? env.PJ_PROJECT_NOTEBOOK_CLAUDE_SETTINGS ?? join(home, ".claude", "settings.json"));
  const result = await runChild("/usr/bin/python3", ["-I", ...projectorArguments(source, "check", { target })], { env: projectorEnvironment(env), timeoutMs: PROJECTOR_TIMEOUT_MS, maxBuffer: 1_048_576 });
  // Same rule as checkProjectNotebookHooks() below (PJAN-197): unverified, not "failed".
  if (projectorUnverified(result)) throw new NotebookError("TIMEOUT", `${projectorUnverifiedMessage("Project Notebook projector check", result)}; the hook projection could not be verified`, true);
  if (result.status !== 0 && result.status !== 1) throw new NotebookError("CONFLICT", (result.stderr || "Project Notebook projector check failed").trim().slice(0, 512));
  try {
    const parsed = JSON.parse(result.stdout) as ProjectNotebookHookCheckV1;
    if (typeof parsed.ok !== "boolean" || !Array.isArray(parsed.findings)) throw new Error("shape");
    return parsed;
  } catch { throw new NotebookError("INTERNAL_ERROR", "Project Notebook projector returned invalid check JSON"); }
}

export function checkProjectNotebookHooks(input: { source?: string; env?: NodeJS.ProcessEnv; target?: string } = {}): ProjectNotebookHookCheckV1 {
  const env = input.env ?? process.env;
  const source = input.source ?? resolveProjectNotebookSkillSource(env);
  if (!source) throw new NotebookError("NOT_CONFIGURED", "Project Notebook skill source is unavailable; reinstall or rebuild PJangler");
  verifyProjectNotebookSkillExport(source);
  const home = env.HOME;
  if (!home) throw new NotebookError("NOT_CONFIGURED", "HOME is required to check Project Notebook hooks");
  const target = resolve(input.target ?? env.PJ_PROJECT_NOTEBOOK_CLAUDE_SETTINGS ?? join(home, ".claude", "settings.json"));
  const result = spawnSync("/usr/bin/python3", ["-I", ...projectorArguments(source, "check", { target })], { encoding: "utf8", env: projectorEnvironment(env), timeout: PROJECTOR_TIMEOUT_MS, maxBuffer: 1_048_576 });
  // PJAN-197: a timed-out check is unverified, not "failed" and not "ok"; a
  // child that exited before the kill timer ran still reports status 0 with its
  // stdout dropped, so the timeout is read from `error`, never from status.
  if (projectorUnverified(result)) throw new NotebookError("TIMEOUT", `${projectorUnverifiedMessage("Project Notebook projector check", result)}; the hook projection could not be verified`, true);
  if (result.status !== 0 && result.status !== 1) throw new NotebookError("CONFLICT", (result.stderr || "Project Notebook projector check failed").trim().slice(0, 512));
  try {
    const parsed = JSON.parse(result.stdout) as ProjectNotebookHookCheckV1;
    if (typeof parsed.ok !== "boolean" || !Array.isArray(parsed.findings)) throw new Error("shape");
    return parsed;
  } catch {
    throw new NotebookError("INTERNAL_ERROR", "Project Notebook projector returned invalid check JSON");
  }
}

export async function installProjectNotebookIntegrationAsync(input: { source?: string; env?: NodeJS.ProcessEnv; target?: string } = {}): Promise<{ skill: ProjectNotebookSkillInstallV1; hooksChanged: boolean; blocked?: ProjectNotebookHostBlockV1 }> {
  const env = input.env ?? process.env;
  assertOperationActive();
  const skill = installPackagedProjectNotebookSkill({ source: input.source, env });
  if (skill.blocked) return { skill, hooksChanged: false, blocked: skill.blocked };
  const source = realpathSync(skill.path);
  const home = env.HOME;
  if (!home) throw new NotebookError("NOT_CONFIGURED", "HOME is required to install Project Notebook hooks");
  const target = resolve(input.target ?? env.PJ_PROJECT_NOTEBOOK_CLAUDE_SETTINGS ?? join(home, ".claude", "settings.json"));
  const stateHome = resolve(env.XDG_STATE_HOME || join(home, ".local", "state"));
  const result = await runChild("/usr/bin/python3", ["-I", ...projectorArguments(source, "install", { target, stateHome })], { env: projectorEnvironment(env), timeoutMs: PROJECTOR_TIMEOUT_MS, maxBuffer: 1_048_576 });
  const unverified = projectorUnverified(result);
  if (unverified || result.status !== 0) {
    if (skill.installed) {
      try {
        const stat = lstatSync(skill.path);
        if (stat.isSymbolicLink() && realpathSync(skill.path) === source) unlinkSync(skill.path);
      } catch { /* Preserve the projector failure. */ }
    }
    // Same rule as installProjectNotebookIntegration() below (PJAN-197): outcome unknown, not a rejected install.
    if (unverified) throw new NotebookError("TIMEOUT", `${projectorUnverifiedMessage("Project Notebook hook installation", result)}; the hook projection was not verified and the skill link was rolled back, rerun the install`, true);
    throw new NotebookError("CONFLICT", (result.stderr || "Project Notebook hook installation failed").trim().slice(0, 512));
  }
  assertOperationActive();
  return { skill, hooksChanged: /\bchanged\b/u.test(result.stdout) };
}

export function installProjectNotebookIntegration(input: { source?: string; env?: NodeJS.ProcessEnv; target?: string } = {}): { skill: ProjectNotebookSkillInstallV1; hooksChanged: boolean; blocked?: ProjectNotebookHostBlockV1 } {
  const env = input.env ?? process.env;
  const skill = installPackagedProjectNotebookSkill({ source: input.source, env });
  // The projected hook command is the fixed path $HOME/.agents/skills/
  // project-notebook/hooks/session-*.sh (see EVENT_WRAPPERS in the projector),
  // so projecting hooks while that path is unverified would arm a SessionStart
  // command pointing at content PJángler has not authenticated. Report and stop.
  if (skill.blocked) return { skill, hooksChanged: false, blocked: skill.blocked };
  const source = realpathSync(skill.path);
  const home = env.HOME;
  if (!home) throw new NotebookError("NOT_CONFIGURED", "HOME is required to install Project Notebook hooks");
  const target = resolve(input.target ?? env.PJ_PROJECT_NOTEBOOK_CLAUDE_SETTINGS ?? join(home, ".claude", "settings.json"));
  const stateHome = resolve(env.XDG_STATE_HOME || join(home, ".local", "state"));
  const result = spawnSync("/usr/bin/python3", ["-I", ...projectorArguments(source, "install", { target, stateHome })], { encoding: "utf8", env: projectorEnvironment(env), timeout: PROJECTOR_TIMEOUT_MS, maxBuffer: 1_048_576 });
  const unverified = projectorUnverified(result);
  if (unverified || result.status !== 0) {
    if (skill.installed) {
      try {
        const stat = lstatSync(skill.path);
        if (stat.isSymbolicLink() && realpathSync(skill.path) === source) unlinkSync(skill.path);
      } catch { /* preserve the projector error and never remove an unproved path */ }
    }
    // PJAN-197: a lost projector is "outcome unknown", not a rejected install.
    // The deadline itself is unchanged. The skill link is rolled back (hooks in
    // settings.json may already be projected; install is idempotent), so rerun.
    if (unverified) throw new NotebookError("TIMEOUT", `${projectorUnverifiedMessage("Project Notebook hook installation", result)}; the hook projection was not verified and the skill link was rolled back, rerun the install`, true);
    throw new NotebookError("CONFLICT", (result.stderr || "Project Notebook hook installation failed").trim().slice(0, 512));
  }
  return { skill, hooksChanged: /\bchanged\b/u.test(result.stdout) };
}

function boundedDiagnostic(value: unknown, max = 512): string {
  const message = value instanceof NotebookError
    ? value.message
    : "Project Notebook encountered an unexpected internal error";
  return message.replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").slice(0, max);
}

function parsePayload(value: string, maxBytes: number): ClaudeSessionHookPayloadV1 {
  if (Buffer.byteLength(value, "utf8") > maxBytes) throw new NotebookError("INVALID_INPUT", "Hook payload exceeds its configured ceiling");
  let parsed: unknown;
  try { parsed = JSON.parse(value) as unknown; }
  catch { throw new NotebookError("INVALID_INPUT", "Hook payload must be valid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new NotebookError("INVALID_INPUT", "Hook payload must be a JSON object");
  return parsed as ClaudeSessionHookPayloadV1;
}

export function readBoundedHookStdin(maxBytes: number, fd = 0): string {
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const chunk = Buffer.allocUnsafe(Math.min(8_192, maxBytes + 1 - total));
    const count = readSync(fd, chunk, 0, chunk.length, null);
    if (count === 0) break;
    total += count;
    if (total > maxBytes) throw new NotebookError("INVALID_INPUT", "Hook stdin exceeds its configured ceiling");
    chunks.push(chunk.subarray(0, count));
  }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, total)); }
  catch { throw new NotebookError("INVALID_INPUT", "Hook stdin must be valid UTF-8"); }
}

function assertNoSymlinkComponents(path: string, allowMissing = false): void {
  const absolute = resolve(path);
  const root = parse(absolute).root;
  let cursor = root;
  for (const component of absolute.slice(root.length).split(sep).filter(Boolean)) {
    cursor = join(cursor, component);
    let stat;
    try { stat = lstatSync(cursor); }
    catch (error) {
      if (allowMissing && (error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (stat.isSymbolicLink()) throw new NotebookError("INVALID_INPUT", "Hook payload path contains a symlink component");
  }
}

export function readHookPayload(input: { payloadFile?: string; stateRoot: string; maxBytes: number; stdin?: string }): { payload: ClaudeSessionHookPayloadV1; bytes: number } {
  if (!input.payloadFile) {
    const value = input.stdin ?? readBoundedHookStdin(input.maxBytes);
    return { payload: parsePayload(value, input.maxBytes), bytes: Buffer.byteLength(value, "utf8") };
  }
  const root = resolve(input.stateRoot);
  const path = resolve(input.payloadFile);
  const rel = relative(root, path);
  if (rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith(sep)) throw new NotebookError("INVALID_INPUT", "Hook payload file is outside Notebook XDG state");
  assertNoSymlinkComponents(root);
  assertNoSymlinkComponents(path);
  const before = lstatSync(path);
  if (!before.isFile() || before.isSymbolicLink() || (before.mode & 0o777) !== 0o600 || before.nlink !== 1) throw new NotebookError("INVALID_INPUT", "Hook payload file must be a contained mode-0600 regular file");
  if (typeof process.getuid === "function" && before.uid !== process.getuid()) throw new NotebookError("INVALID_INPUT", "Hook payload file must be owned by the current user");
  if (before.size > input.maxBytes) throw new NotebookError("INVALID_INPUT", "Hook payload file exceeds its configured ceiling");
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw new NotebookError("INVALID_INPUT", "Hook payload file changed while opening");
    const value = readBoundedHookStdin(input.maxBytes, fd);
    return { payload: parsePayload(value, input.maxBytes), bytes: Buffer.byteLength(value, "utf8") };
  } finally { closeSync(fd); }
}

const ALLOWED_CLIENT_NAMES = new Set([
  "claude",
  "claude-code",
  "gemini",
  "antigravity",
  "codex",
  "opencode",
  "kimi",
  "hermes",
]);

function identity(payload: ClaudeSessionHookPayloadV1): { sessionId: string; repo: string; client: string } | null {
  const sessionId = typeof payload.session_id === "string" ? payload.session_id.trim() : "";
  const repo = typeof payload.cwd === "string" ? payload.cwd.trim() : "";
  const rawClient = typeof payload.client_name === "string" ? payload.client_name.trim().toLowerCase() : "claude-code";
  if (!sessionId || !repo) return null;
  if (!ALLOWED_CLIENT_NAMES.has(rawClient)) return null;
  const client = rawClient === "claude" ? "claude-code" : rawClient;
  return { sessionId, repo, client };
}

function eventAllowed(payload: ClaudeSessionHookPayloadV1, expected: "SessionStart" | "SessionEnd"): boolean {
  if (payload.hook_event_name === undefined) return true;
  return payload.hook_event_name === expected;
}

function truncateCodePoints(value: string, max: number): { text: string; truncated: boolean } {
  const points = Array.from(value);
  if (points.length <= max) return { text: value, truncated: false };
  return { text: points.slice(0, max).join(""), truncated: true };
}

export async function runSessionStartHook(module: NotebookModule, payload: ClaudeSessionHookPayloadV1, runtime: NotebookHookRuntime = DEFAULT_RUNTIME): Promise<NotebookHookResultV1> {
  const hookStarted = performance.now();
  try {
    if (!eventAllowed(payload, "SessionStart")) return { exitCode: 0, stdout: "", stderr: "project-notebook: unsupported non-SessionStart event skipped", outcome: "skipped" };
    const id = identity(payload);
    if (!id) return { exitCode: 0, stdout: "", stderr: "project-notebook: missing or unsupported session identity; skipped", outcome: "skipped" };
    const ctx = module.context(id.repo, false);
    if (ctx.config.binding.state !== "linked" || (!ctx.config.policy.session_start_enabled && !ctx.config.policy.session_capture_enabled)) return { exitCode: 0, stdout: "", stderr: "", outcome: "skipped" };
    const budget = ctx.config.limits.hook_session_start_timeout_ms;
    const safetyMargin = Math.min(50, Math.max(1, Math.floor(budget * 0.05)));
    const deadline = hookStarted + Math.max(1, budget - safetyMargin);
    const sessionKey = deriveSessionKey(ctx.config.project_slug, id.client, id.sessionId);
    let baseline = readSessionBaseline(module.stateRoot, ctx.config.project_slug, sessionKey, ctx.config.limits);
    if (!baseline) {
      const snapshot = captureGitSnapshot(ctx.config.repo_path, ctx.config, deadline);
      baseline = createSessionBaseline(module.stateRoot, {
        limits: ctx.config.limits,
        session_key: sessionKey,
        project_slug: ctx.config.project_slug,
        client: id.client,
        created_at: runtime.now().toISOString(),
        repo_path: ctx.config.repo_path,
        git_head: snapshot.head,
        git_status_digest: snapshot.status_digest,
        policy_version: NOTEBOOK_POLICY_VERSION,
        tracked_path_digests: snapshot.tracked_path_digests,
        pre_dirty_paths: snapshot.dirty_paths,
        complete: snapshot.complete,
        incomplete_reasons: snapshot.reasons,
      }).baseline;
    } else if (runtime.now().getTime() >= Date.parse(baseline.created_at) + ctx.config.limits.receiptless_session_retention_seconds * 1_000) {
      return { exitCode: 0, stdout: "", stderr: "project-notebook: SessionStart resume is older than the receiptless baseline grace; skipped without inventing a new boundary", outcome: "failed-open" };
    }
    if (performance.now() >= deadline) return { exitCode: 0, stdout: "", stderr: `project-notebook: SessionStart budget exhausted${baseline.complete ? "" : " with an incomplete baseline"}; failed open`, outcome: "failed-open" };
    if (!ctx.config.policy.session_start_enabled || ctx.config.binding.state !== "linked") return { exitCode: 0, stdout: "", stderr: "", outcome: "primed" };
    if (readOverviewClaim(module.stateRoot, ctx.config.project_slug, sessionKey)) return { exitCode: 0, stdout: "", stderr: "", outcome: "primed" };
    try {
      const overview = await module.overview(id.repo, undefined, deadline);
      const stale = overview.data.drift.length > 0;
      const warning = stale
        ? `PROJECT NOTEBOOK OVERVIEW DRIFT\n${overview.data.drift.map((item) => `${item.path}: ${item.reason}`).join("\n")}\n\n[Stored Overview is stale]\n`
        : "";
      const bounded = truncateCodePoints(overview.data.note.content, ctx.config.policy.overview_max_chars);
      const content = `PROJECT NOTEBOOK\n${warning}${bounded.text}${bounded.truncated ? "\n[Project Notebook Overview truncated]" : ""}\n`;
      const claim = createOverviewClaim(module.stateRoot, {
        session_key: sessionKey,
        project_slug: ctx.config.project_slug,
        created_at: runtime.now().toISOString(),
        overview_note_id: overview.data.note.id,
        content_sha256: sha256Hex(content),
      });
      return claim.created
        ? { exitCode: 0, stdout: content, stderr: "", outcome: "primed" }
        : { exitCode: 0, stdout: "", stderr: "", outcome: "primed" };
    } catch (error) {
      return { exitCode: 0, stdout: "", stderr: `project-notebook: Overview unavailable: ${boundedDiagnostic(error)}`, outcome: "failed-open" };
    }
  } catch (error) {
    return { exitCode: 0, stdout: "", stderr: `project-notebook: SessionStart failed open: ${boundedDiagnostic(error)}`, outcome: "failed-open" };
  }
}

export function runSessionCloseHook(module: NotebookModule, payload: ClaudeSessionHookPayloadV1, runtime: NotebookHookRuntime = DEFAULT_RUNTIME): NotebookHookResultV1 {
  const started = Date.now();
  try {
    if (!eventAllowed(payload, "SessionEnd")) return { exitCode: 0, stdout: "", stderr: "project-notebook: unsupported non-SessionEnd event skipped", outcome: "skipped" };
    const id = identity(payload);
    if (!id) return { exitCode: 0, stdout: "", stderr: "project-notebook: missing or unsupported session identity; skipped", outcome: "skipped" };
    const ctx = module.context(id.repo, false);
    if (ctx.config.binding.state !== "linked" || !ctx.config.policy.session_capture_enabled) return { exitCode: 0, stdout: "", stderr: "", outcome: "skipped" };
    const sessionKey = deriveSessionKey(ctx.config.project_slug, id.client, id.sessionId);
    const admission = admitCaptureReceipt({
      root: module.stateRoot,
      projectSlug: ctx.config.project_slug,
      repoPath: ctx.config.repo_path,
      sessionKey,
      endRevision: null,
      endStatusDigest: null,
      limits: ctx.config.limits,
      now: runtime.now(),
    });
    if (admission.outcome === "state-integrity") return { exitCode: 0, stdout: "", stderr: admission.diagnostic.slice(0, 2_048), outcome: "state-integrity" };
    if (admission.outcome === "retention-pressure") return { exitCode: 0, stdout: "", stderr: admission.diagnostic.slice(0, 2_048), outcome: "retention-pressure" };
    if (admission.outcome === "deduplicated") return { exitCode: 0, stdout: "", stderr: "", outcome: "deduplicated", receiptId: admission.receipt.receipt_id };
    runtime.spawnWorker(admission.receipt.receipt_id, ctx.config.project_slug);
    const elapsed = Date.now() - started;
    return {
      exitCode: 0,
      stdout: "",
      stderr: elapsed > ctx.config.limits.hook_session_end_timeout_ms ? "project-notebook: capture was durably queued but foreground budget was exceeded" : "",
      outcome: "captured",
      receiptId: admission.receipt.receipt_id,
    };
  } catch (error) {
    return { exitCode: 0, stdout: "", stderr: `project-notebook: SessionEnd failed open: ${boundedDiagnostic(error)}`, outcome: "failed-open" };
  }
}
