import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import YAML from "yaml";


export interface LifecycleEligibilityResult {
  ok: boolean;
  error?: string;
}


export interface TrustedCopierResult extends LifecycleEligibilityResult {
  executable?: string;
  realExecutable?: string;
  layout?: string;
  identity?: TrustedCopierIdentity;
  /**
   * The PATH entry passed over, never executed, before the candidate that was
   * attested (or before PATH ran out). Only a mise shim in the OS account's own
   * shims directory is ever skipped, and the recognition rule (one fixed
   * directory, one fixed basename) makes more than one distinct skipped entry
   * impossible, so the report is a single entry rather than a list; see
   * preflightTrustedCopier.
   */
  skipped?: TrustedCopierSkippedEntry;
}


/** A `copier` PATH entry the resolver passed over without executing it. */
export interface TrustedCopierSkippedEntry {
  /** The PATH entry as resolved (`<shims>/copier`). */
  path: string;
  /** Where the symlink points: a binary named `mise`. Never executed. */
  realPath: string;
  /**
   * Activation-independent: the resolver never executes or probes the shim,
   * so it cannot know (and does not check) whether mise would dispatch it.
   * The same shim shape is skipped whether the shim is active or inactive.
   */
  reason: "mise-shim";
}


export interface TrustedCopierFileIdentity {
  path: string;
  realPath: string;
  sha256: string;
  size: number;
  device: number;
  inode: number;
  mode: number;
  uid: number;
  gid: number;
}


/**
 * Read-only provenance captured before an MCP apply.
 *
 * `executable` is the canonical launcher, not the PATH entry. Callers must
 * revalidate the full identity immediately before their first write and then
 * invoke this exact path. This makes a PATH swap irrelevant and detects a
 * package/launcher replacement between the handler preflight and execution.
 */
export interface TrustedCopierIdentity {
  executable: string;
  resolvedFrom: string;
  layout: "uv-tool";
  version: string;
  toolRoot: string;
  interpreter: TrustedCopierFileIdentity;
  files: readonly TrustedCopierFileIdentity[];
}


export interface TrustedCopierOptions {
  targetDir: string;
  env?: NodeJS.ProcessEnv;
  /**
   * Test-only dependency injection. MCP callers always use the OS account home,
   * which anchors both the UV trust root and the mise shims directory.
   */
  homeDir?: string;
  temporaryDir?: string;
  /** Kept for API compatibility; mutable layout allowlists are no longer trusted. */
  systemRoots?: readonly string[];
}


function containedBy(parent: string, candidate: string): boolean {
  const rel = relative(resolve(parent), resolve(candidate));
  // A bare `startsWith("..")` would misread a child directory named `..hidden`
  // as an escape; only `..` itself or `../...` leaves the parent.
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}


/**
 * `realpath` of the nearest existing ancestor of `path`, with the missing tail
 * re-appended. A target directory that does not exist yet still has a physical
 * location: its parent may be reached through a symlink.
 */
function physicalPath(path: string): string {
  const absolute = resolve(path);
  const missing: string[] = [];
  let probe = absolute;
  for (;;) {
    try {
      return join(realpathSync(probe), ...missing);
    } catch {
      const parent = dirname(probe);
      if (parent === probe) return absolute;
      missing.unshift(basename(probe));
      probe = parent;
    }
  }
}


/**
 * The OS account's mise shims directory. Anchored to the same account home as
 * the UV attestation and never derived from $HOME, MISE_DATA_DIR, XDG_* or any
 * other environment variable: an environment that could relocate it could
 * nominate any directory's `copier` for skipping.
 */
function accountMiseShimsDir(home: string): string {
  return resolve(join(home, ".local", "share", "mise", "shims"));
}


/**
 * Recognize an account mise shim from link metadata alone: a symlink sitting
 * directly in the account's shims directory whose realpath's basename is
 * `mise`. A regular file there, or a mise-shaped symlink anywhere else, is not
 * a shim and stays an ordinary candidate (which then fails closed).
 *
 * Recognition is activation-independent by design. The resolver never executes
 * or probes the shim, so it cannot know whether mise would dispatch it to an
 * installed tool, and it does not try: the same shim shape is skipped whether
 * the shim is active or inactive. An active shim here is selection/version
 * drift -- MCP selects the attested UV Copier while a bare `copier` in that
 * cwd may select another version through mise -- not evidence that MCP
 * executed an unattested shadow.
 */
function recognizedMiseShim(candidate: string, shimsDir: string): TrustedCopierSkippedEntry | undefined {
  if (dirname(candidate) !== shimsDir) return undefined;
  try {
    if (!lstatSync(candidate).isSymbolicLink()) return undefined;
    const realPath = realpathSync(candidate);
    if (basename(realPath) !== "mise") return undefined;
    return { path: candidate, realPath, reason: "mise-shim" };
  } catch {
    return undefined;
  }
}


/**
 * Walk PATH for the first executable `copier` that is a candidate, recording
 * an account mise shim passed over on the way. Nothing here executes: it is
 * accessSync/lstat/realpath only, because a shadowed program is exactly what
 * this gate rejects and a shim is exactly what it must not run.
 *
 * The recognition rule (one fixed directory, one fixed basename) means at most
 * one distinct shim can ever be skipped: the first one is kept, and repeated
 * PATH entries that resolve to it are not reported again.
 */
function resolveCopierOnPath(
  env: NodeJS.ProcessEnv,
  shimsDir: string,
): { candidate?: string; skipped?: TrustedCopierSkippedEntry } {
  let skipped: TrustedCopierSkippedEntry | undefined;
  for (const rawEntry of (env.PATH ?? "").split(delimiter)) {
    const entry = rawEntry || process.cwd();
    const candidate = resolve(entry, process.platform === "win32" ? "copier.exe" : "copier");
    try {
      accessSync(candidate, constants.X_OK);
    } catch {
      // Continue to the next PATH entry.
      continue;
    }
    const shim = recognizedMiseShim(candidate, shimsDir);
    if (shim) {
      // A shims directory listed twice on PATH is still one skipped shim.
      skipped ??= shim;
      continue;
    }
    try {
      const stat = lstatSync(candidate);
      if (!stat.isFile() && !stat.isSymbolicLink()) continue;
    } catch {
      continue;
    }
    return { candidate, skipped };
  }
  return { skipped };
}


function describeSkipped(skipped: TrustedCopierSkippedEntry): string {
  return `${skipped.path} -> ${skipped.realPath}`;
}


function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("base64url");
}


function fingerprint(path: string): TrustedCopierFileIdentity {
  const absolute = resolve(path);
  const realPath = realpathSync(absolute);
  const stat = statSync(realPath);
  if (!stat.isFile()) throw new Error(`${absolute} is not a regular file`);
  return {
    path: absolute,
    realPath,
    sha256: sha256(realPath),
    size: stat.size,
    device: stat.dev,
    inode: stat.ino,
    mode: stat.mode,
    uid: stat.uid,
    gid: stat.gid,
  };
}


function sameFingerprint(expected: TrustedCopierFileIdentity): LifecycleEligibilityResult {
  try {
    const actual = fingerprint(expected.path);
    for (const key of ["realPath", "sha256", "size", "device", "inode", "mode", "uid", "gid"] as const) {
      if (actual[key] !== expected[key]) {
        return { ok: false, error: `trusted Copier identity changed at ${expected.path} (${key})` };
      }
    }
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: `trusted Copier identity is unavailable at ${expected.path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}


function consoleScriptContract(path: string): LifecycleEligibilityResult & { interpreter?: string } {
  let text: string;
  try {
    text = readFileSync(path, "utf8").slice(0, 32 * 1024);
  } catch (error) {
    return { ok: false, error: `cannot read Copier launcher: ${error instanceof Error ? error.message : String(error)}` };
  }
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  if (!firstLine.startsWith("#!")) return { ok: false, error: "Copier launcher has no executable shebang" };
  const shebang = firstLine.slice(2).trim().split(/\s+/);
  if (shebang.length !== 1 || !isAbsolute(shebang[0] ?? "")) {
    return { ok: false, error: "Copier launcher must use one absolute Python interpreter" };
  }
  const interpreterPath = resolve(shebang[0]!);
  const interpreter = basename(interpreterPath);
  if (!/^python(?:\d+(?:\.\d+)*)?$/.test(interpreter)) {
    return { ok: false, error: "Copier launcher is not an absolute Python console script" };
  }
  if (!/from\s+copier\.__main__\s+import\s+CopierApp/.test(text) || !/CopierApp\.run\s*\(/.test(text)) {
    return { ok: false, error: "Copier launcher does not match the Copier 9 console-script contract" };
  }
  return { ok: true, interpreter: interpreterPath };
}


function defaultUvToolRoots(home: string): string[] {
  return [
    join(home, ".local", "share", "uv", "tools", "copier"),
    join(home, "Library", "Application Support", "uv", "tools", "copier"),
  ].map((path) => resolve(path));
}


function locateUvSitePackages(toolRoot: string): string {
  const lib = join(toolRoot, "lib");
  const candidates: string[] = [];
  for (const entry of readdirSync(lib, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^python\d+(?:\.\d+)*$/.test(entry.name)) continue;
    const sitePackages = join(lib, entry.name, "site-packages");
    if (existsSync(sitePackages)) candidates.push(sitePackages);
  }
  if (candidates.length !== 1) throw new Error(`expected one UV Copier site-packages directory, found ${candidates.length}`);
  return realpathSync(candidates[0]!);
}


function parseRecordLine(line: string): { relativePath: string; digest: string; size: number } | undefined {
  // Copier's wheel paths contain no CSV quoting. Reject rather than attempting
  // a permissive parse if a future/unexpected distribution does.
  if (!line || line.includes('"')) return undefined;
  const parts = line.split(",");
  if (parts.length !== 3 || !parts[1]?.startsWith("sha256=") || !/^\d+$/.test(parts[2] ?? "")) return undefined;
  return {
    relativePath: parts[0]!,
    digest: parts[1]!.slice("sha256=".length),
    size: Number(parts[2]),
  };
}


function attestUvCopier(candidate: string, realCandidate: string, home: string): TrustedCopierResult {
  const toolRoot = defaultUvToolRoots(home).find((root) => realCandidate === join(root, "bin", "copier"));
  if (!toolRoot) {
    return { ok: false, error: `refusing untrusted PATH-shadowed Copier executable: ${candidate}` };
  }

  const supportedEntries = new Set([
    join(home, ".local", "bin", "copier"),
    join(toolRoot, "bin", "copier"),
  ].map((path) => resolve(path)));
  if (!supportedEntries.has(resolve(candidate))) {
    return { ok: false, error: `refusing non-canonical UV Copier entry point: ${candidate}` };
  }

  try {
    const launcher = consoleScriptContract(realCandidate);
    if (!launcher.ok || !launcher.interpreter) {
      return { ...launcher, executable: realCandidate, realExecutable: realCandidate };
    }
    const expectedInterpreter = join(toolRoot, "bin", basename(launcher.interpreter));
    if (resolve(launcher.interpreter) !== resolve(expectedInterpreter)) {
      return { ok: false, error: "UV Copier launcher interpreter is outside the attested tool environment" };
    }

    const interpreterReal = realpathSync(launcher.interpreter);
    const uvPythonRoots = [
      join(home, ".local", "share", "uv", "python"),
      join(home, "Library", "Application Support", "uv", "python"),
    ];
    if (!uvPythonRoots.some((root) => containedBy(root, interpreterReal))) {
      return { ok: false, error: "UV Copier interpreter is not managed by the canonical UV Python installation" };
    }

    const receiptPath = join(toolRoot, "uv-receipt.toml");
    const receipt = readFileSync(receiptPath, "utf8");
    if (!/requirements\s*=\s*\[[\s\S]*?name\s*=\s*["']copier["']/.test(receipt)
      || !/entrypoints\s*=\s*\[[\s\S]*?name\s*=\s*["']copier["'][\s\S]*?from\s*=\s*["']copier["']/.test(receipt)) {
      return { ok: false, error: "UV tool receipt does not bind the copier entry point to the Copier package" };
    }

    const sitePackages = locateUvSitePackages(toolRoot);
    const distInfos = readdirSync(sitePackages, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^copier-[^-]+\.dist-info$/i.test(entry.name))
      .map((entry) => join(sitePackages, entry.name));
    if (distInfos.length !== 1) {
      return { ok: false, error: `expected one installed Copier distribution, found ${distInfos.length}` };
    }
    const distInfo = realpathSync(distInfos[0]!);
    const metadataPath = join(distInfo, "METADATA");
    const entryPointsPath = join(distInfo, "entry_points.txt");
    const recordPath = join(distInfo, "RECORD");
    const metadata = readFileSync(metadataPath, "utf8");
    const name = metadata.match(/^Name:\s*(.+)$/mi)?.[1]?.trim();
    const version = metadata.match(/^Version:\s*(.+)$/mi)?.[1]?.trim();
    if (name?.toLowerCase() !== "copier" || !version || !/^9(?:\.|$)/.test(version)) {
      return { ok: false, error: "installed distribution is not a Copier 9 package" };
    }
    const entryPoints = readFileSync(entryPointsPath, "utf8");
    if (!/^copier\s*=\s*copier\.__main__:CopierApp\.run\s*$/m.test(entryPoints)) {
      return { ok: false, error: "installed Copier distribution has an unexpected console entry point" };
    }

    const recordEntries = readFileSync(recordPath, "utf8")
      .split(/\r?\n/)
      .map(parseRecordLine)
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    const selected = recordEntries.filter((entry) => {
      const normalized = entry.relativePath.replaceAll("\\", "/");
      return normalized.startsWith("copier/")
        || normalized === `${basename(distInfo)}/METADATA`
        || normalized === `${basename(distInfo)}/entry_points.txt`
        || normalized === "../../../bin/copier";
    });
    if (!selected.some((entry) => entry.relativePath === "../../../bin/copier")
      || !selected.some((entry) => entry.relativePath.replaceAll("\\", "/") === "copier/__main__.py")) {
      return { ok: false, error: "Copier RECORD does not bind its launcher and package entry point" };
    }

    const attestedFiles = new Map<string, TrustedCopierFileIdentity>();
    for (const entry of selected) {
      const path = resolve(sitePackages, entry.relativePath);
      const allowed = path === realCandidate || containedBy(sitePackages, path);
      if (!allowed) return { ok: false, error: `Copier RECORD path escapes the tool environment: ${entry.relativePath}` };
      const actualDigest = sha256(path);
      const actualSize = statSync(path).size;
      if (actualDigest !== entry.digest || actualSize !== entry.size) {
        return { ok: false, error: `Copier RECORD integrity mismatch: ${entry.relativePath}` };
      }
      attestedFiles.set(resolve(path), fingerprint(path));
    }
    for (const path of [realCandidate, join(toolRoot, "pyvenv.cfg"), receiptPath, metadataPath, entryPointsPath, recordPath]) {
      attestedFiles.set(resolve(path), fingerprint(path));
    }

    const identity: TrustedCopierIdentity = {
      executable: realCandidate,
      resolvedFrom: resolve(candidate),
      layout: "uv-tool",
      version,
      toolRoot,
      interpreter: fingerprint(launcher.interpreter),
      files: [...attestedFiles.values()].sort((left, right) => left.path.localeCompare(right.path)),
    };
    return {
      ok: true,
      executable: identity.executable,
      realExecutable: identity.executable,
      layout: identity.layout,
      identity,
    };
  } catch (error) {
    return { ok: false, error: `cannot attest UV Copier installation: ${error instanceof Error ? error.message : String(error)}` };
  }
}


export function verifyTrustedCopierIdentity(identity: TrustedCopierIdentity): LifecycleEligibilityResult {
  if (!isAbsolute(identity.executable) || resolve(identity.executable) !== resolve(identity.files.find((file) => file.path === identity.executable)?.path ?? "")) {
    return { ok: false, error: "trusted Copier identity has no canonical absolute launcher" };
  }
  const interpreter = sameFingerprint(identity.interpreter);
  if (!interpreter.ok) return interpreter;
  for (const file of identity.files) {
    const verified = sameFingerprint(file);
    if (!verified.ok) return verified;
  }
  return { ok: true };
}


interface ContainmentRoot {
  label: "target" | "temporary";
  root: string;
}


/**
 * The one containment gate for every Copier PATH entry this resolver accepts
 * or passes over: the skipped account shim and the selected launcher use it
 * identically, so both enforce the same fail-closed target/temporary
 * containment with the same diagnostics. Returns the refusal message for the
 * first root that physically contains any of `paths`, or undefined when every
 * path stays outside every root.
 */
function copierContainmentRefusal(roots: readonly ContainmentRoot[], subject: string, paths: readonly string[]): string | undefined {
  for (const { label, root } of roots) {
    for (const path of paths) {
      if (containedBy(root, path)) {
        // Name the offending path when it is not the subject itself (a shims
        // directory or mise binary that resolves into the root): otherwise the
        // message calls a path outside the root "local" with no explanation.
        const via = resolve(path) === resolve(subject) ? "" : ` (resolves to ${path})`;
        return `refusing ${label}-local Copier executable: ${subject}${via}`;
      }
    }
  }
  return undefined;
}


/**
 * Resolve and attest Copier without executing it.
 *
 * MCP apply paths accept the first PATH candidate only when it resolves to the
 * canonical Copier UV tool for the operating-system account. Layout or
 * launcher text alone is not provenance: the UV receipt, absolute interpreter,
 * Copier 9 distribution metadata, entry point, PEP-376 RECORD hashes, package
 * files, venv metadata, and interpreter are bound into an identity. pip-user,
 * pipx, pyenv, Homebrew, and arbitrary system locations remain usable by the
 * interactive CLI but fail closed for MCP apply unless a future implementation
 * can establish an equally strong package identity. An earlier shadow is never
 * skipped in favor of a later executable, with exactly one exception.
 *
 * Account mise shim (PJAN-150, named truthfully in PJAN-151). A `copier` entry
 * directly in the OS account's mise shims directory --
 * `<userInfo().homedir>/.local/share/mise/shims`, never derived from $HOME,
 * MISE_DATA_DIR, XDG_* or any other environment -- that is a symlink whose
 * realpath's basename is `mise` is not an executable candidate. It appears
 * when a Python that mise manages has Copier pip-installed into it. The skip
 * is activation-independent: preflight never executes or probes the shim, so
 * it does not and cannot check whether mise would dispatch it, and it passes
 * over the shim whether that shim is active or inactive. When such a shim IS
 * active, MCP still attests and selects the UV Copier while a bare `copier`
 * invocation in that cwd may resolve through mise to a different version.
 * That is selection/version drift between MCP's pinned choice and the
 * operator's shell, not evidence that MCP executed an unattested shadow --
 * preflight passes over the shim without executing it, and the unchanged UV
 * attestation, target/temporary containment, identity pin, and pre-exec
 * revalidation apply to the next PATH match. A skipped shim is reported in
 * `skipped`, is itself subject to target/temporary containment (a shims
 * directory inside either root -- lexically, or physically through a symlinked
 * shims directory -- is refused, not skipped), and when no Copier follows it
 * the not-found error says a mise shim was skipped and names it.
 *
 * Every other earlier Copier still fails closed: a regular file in the shims
 * directory, a mise-shaped symlink in any other directory, repository-local
 * PATH entries (mise `_.path`), and target- or temporary-local executables.
 * Resolution never executes any candidate.
 */
export function preflightTrustedCopier(options: TrustedCopierOptions): TrustedCopierResult {
  const env = options.env ?? process.env;
  // Do not let an ambient HOME redirect the trust root. Tests can inject a
  // synthetic account home explicitly; production MCP callers cannot.
  const home = resolve(options.homeDir ?? userInfo().homedir);
  const temporary = resolve(options.temporaryDir ?? tmpdir());
  const target = resolve(options.targetDir);
  const { candidate, skipped } = resolveCopierOnPath(env, accountMiseShimsDir(home));
  // Every root is checked by its lexical spelling and by its physical
  // location: the paths compared against it are realpaths, which never sit
  // lexically under a root that is itself reached through a symlink (a
  // symlinked parent of the target, macOS /var -> /private/var for tmpdir()).
  const roots: ContainmentRoot[] = [];
  for (const [label, root] of [["target", target], ["temporary", temporary]] as const) {
    roots.push({ label, root });
    const physical = physicalPath(root);
    if (physical !== root) roots.push({ label, root: physical });
  }

  // A skipped shim precedes the candidate on PATH, so it is contained first.
  if (skipped) {
    // The shims directory itself may be a symlink into a refused tree. The
    // shim's lexical PATH spelling and its mise binary's realpath do not cover
    // that: check the directory's physical location too.
    let shimsDirReal: string;
    try {
      shimsDirReal = realpathSync(dirname(skipped.path));
    } catch (error) {
      return {
        ok: false,
        error: `cannot verify the shims directory location of skipped mise shim ${skipped.path}: ${error instanceof Error ? error.message : String(error)}`,
        skipped,
      };
    }
    const refusal = copierContainmentRefusal(roots, skipped.path, [skipped.path, skipped.realPath, shimsDirReal]);
    if (refusal) return { ok: false, error: refusal, skipped };
  }

  if (!candidate) {
    return {
      ok: false,
      error: skipped
        ? `copier not found on PATH: skipped mise shim ${describeSkipped(skipped)} and no Copier follows it; put the UV tool entry point (~/.local/bin/copier) on PATH`
        : "copier not found on PATH",
      skipped,
    };
  }

  let realCandidate: string;
  try {
    realCandidate = realpathSync(candidate);
  } catch (error) {
    return { ok: false, error: `cannot resolve Copier launcher: ${error instanceof Error ? error.message : String(error)}`, skipped };
  }

  const refusal = copierContainmentRefusal(roots, candidate, [candidate, realCandidate]);
  if (refusal) return { ok: false, error: refusal, skipped };

  const attested = attestUvCopier(candidate, realCandidate, home);
  if (attested.ok || !skipped) return { ...attested, skipped };
  return { ...attested, error: `${attested.error} (after skipping mise shim ${describeSkipped(skipped)})`, skipped };
}


function regularContainedFile(root: string, path: string, label: string): LifecycleEligibilityResult {
  try {
    const rootReal = realpathSync(root);
    const fileReal = realpathSync(path);
    if (!containedBy(rootReal, fileReal)) return { ok: false, error: `${label} escapes its vendored template root` };
    if (!lstatSync(path).isFile()) return { ok: false, error: `${label} is not a regular file` };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `${label} is unavailable: ${error instanceof Error ? error.message : String(error)}` };
  }
}


function parseCopierConfig(templateRoot: string, label: string): { result: LifecycleEligibilityResult; config?: Record<string, unknown> } {
  const configPath = join(templateRoot, "copier.yml");
  const file = regularContainedFile(templateRoot, configPath, `${label} copier.yml`);
  if (!file.ok) return { result: file };
  try {
    const parsed = YAML.parse(readFileSync(configPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { result: { ok: false, error: `${label} copier.yml must contain a mapping` } };
    }
    const config = parsed as Record<string, unknown>;
    if (config._subdirectory !== "template") {
      return { result: { ok: false, error: `${label} copier.yml must render the template subdirectory` } };
    }
    if (!/^9(?:\.|$)/.test(String(config._min_copier_version ?? ""))) {
      return { result: { ok: false, error: `${label} requires an unsupported Copier contract` } };
    }
    return { result: { ok: true }, config };
  } catch (error) {
    return { result: { ok: false, error: `${label} copier.yml is invalid: ${error instanceof Error ? error.message : String(error)}` } };
  }
}


function requireFiles(templateRoot: string, files: readonly string[], label: string): LifecycleEligibilityResult {
  for (const rel of files) {
    const result = regularContainedFile(templateRoot, join(templateRoot, rel), `${label} ${rel}`);
    if (!result.ok) return result;
  }
  return { ok: true };
}


export function preflightCommonProjectTemplate(pjanglerRoot: string): LifecycleEligibilityResult {
  const templateRoot = join(resolve(pjanglerRoot), "templates", "commonproject");
  const parsed = parseCopierConfig(templateRoot, "CommonProject template");
  if (!parsed.result.ok) return parsed.result;
  const files = requireFiles(templateRoot, [
    "template/.project.json.jinja",
    "template/.copier-answers.yml.jinja",
    "template/.env.op",
    "template/AGENTS.md.jinja",
    "template/mise.toml.jinja",
  ], "CommonProject template");
  if (!files.ok) return files;
  const projectJson = readFileSync(join(templateRoot, "template", ".project.json.jinja"), "utf8");
  for (const key of ["project_name", "repo_path", "ticket_provider", "agents"]) {
    if (!projectJson.includes(`\"${key}\"`)) return { ok: false, error: `CommonProject projection is missing ${key}` };
  }
  if (!projectJson.includes('"project_id"') && !projectJson.includes('"project_slug"')) {
    return { ok: false, error: "CommonProject manifest is missing project_id" };
  }
  return { ok: true };
}


export function preflightMcpLifecycle(options: {
  pjanglerRoot: string;
  targetDir: string;
  commonProject: boolean;
  env?: NodeJS.ProcessEnv;
}): TrustedCopierResult {
  const copier = preflightTrustedCopier({ targetDir: options.targetDir, env: options.env });
  if (!copier.ok) return copier;
  if (options.commonProject) {
    const common = preflightCommonProjectTemplate(options.pjanglerRoot);
    if (!common.ok) return { ...common, executable: copier.executable, realExecutable: copier.realExecutable, skipped: copier.skipped };
  }
  return copier;
}
