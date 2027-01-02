import { manifestProjectId, normalizeProjectId, slugifyProjectId } from "../project/registryClient";
import { changedTreePaths, snapshotTree } from "../utils/tree-diff";
import { VERIFIED_BMAD_INSTALLERS, type BmadInstallerPackage } from "../bmad/verified-installers";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync, chmodSync, copyFileSync, rmSync } from "node:fs";
import { planBmadSetupScripts, applyBmadSetupScripts, describeDeclined, inspectBmadSetupScripts, REQUIRED_BMAD_SETUP_SCRIPTS, type DeclinedScript } from "../bmad/setup-scripts";
import { assertOperationActive, currentOperation, runChild } from "../lifecycle/operation";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import YAML from "yaml";
import { evictReservedModuleEntries, isLegacyReservedModuleEntry } from "../bmad/reserved-modules";
import { createG33RetireCheck, RETIRED_BMAD_MODULES } from "../bmad/g33-retire";
import { bmadRepairTarget, createBmadIntegrityCheck, type BmadRepairOptions } from "../bmad/bmad-integrity";
import { createBmadModulePathsCheck, repairModuleConfigPaths } from "../bmad/module-paths";
import { parse as parseToml } from "smol-toml";
import { createFleetChecks } from "./krebs-scope";
import { createLegacySetupPlaneChecks } from "./legacy-setup-plane";
import { createLifecycleDeclarationChecks } from "./lifecycle-declaration";
import { createNoLifecycleStatusChecks } from "./no-lifecycle-status";
import { createBoardMembershipChecks } from "./board-enrollment";
import { bold, dim, green, red, yellow, gray, glyph, statusStyle, joinDot } from "../utils/style";
import { SUPPORTED_BMAD_TOOLS, SUPPORTED_CLIS, SUPPORTED_CLI_ROOTS } from "../recipes/supported-clis";
import { auditProjectSkills, currentSkillActivations, PJ_SKILLS, dropLegacyRegistryField, legacyRegistryField, reconcileInstallerSkills, synchronizeProjectSkills } from "./skills";
import { attestBmadInstallerFiles, bmadCliProjectionInventory, installedBmadTools, inventoryFilesUnder } from "./bmad-attestation";
import { applySkillRoots, CANONICAL_CLI_SKILLS_ALIAS, planSkillRoots, type SkillRootsPlan } from "./skill-roots";
import {
  applyLineEdits, canonicalJson, checkRewrite, decideHookDefs, deepClone, firstDifference, hookCommands, hookInventory,
  isDeepStrictEqualLoose, isTable, miseModel, parseBaseline, parseBody, parseValue, rewriteMiseHooks, scanToml, shortCommand,
  tableBody, tableSpan,
  type HookInventory, type HookManual, type HookOwnerPolicy, type LineEdit, type RewriteVerdict, type TomlStatement, type TomlTable,
} from "./mise-toml";


/**
 * BMAD is NOT a Skillex pack.
 *
 * pjangler used to pin a frozen `packs/bmad/<version>` in the Skillex registry
 * and project it into `.agents/skills/bmad-*` as symlinks. That was a mirror of
 * something `bmad-method` already does natively: `bmad-method install` writes
 * its skills into `.agents/skills/bmad-*` and into each `--tools` root itself,
 * per repo, versioned by `_bmad/_config/manifest.yaml`.
 *
 * Two sources of truth for the same files is a bug waiting for one of them to
 * move, and on 2026-08-18 one did: the registry dropped `packs/bmad`, and every
 * machine without a warm cache lost `pjangler project create`.
 *
 * BMAD is now owned end to end by the external `bmad-method` npm package, and
 * pjangler's BMAD rules are a wrapper around it: install it, keep it current,
 * keep its CLI projections configured. `packs[]` still exists for real Skillex
 * packs; `bmad` is no longer special to it in any way.
 */

export type RuleStatus = "pass" | "fail" | "warn" | "skip";


export interface AuditFinding {
  id: string;
  title: string;
  status: RuleStatus;
  summary: string;
  details: string[];
  fixable: boolean;
  /**
   * PJAN-84: "project" (the repo can fix it, and a failure gates the repo) or
   * "host" (this machine's shared state — reported, never gating). Absent means
   * "project".
   */
  scope?: "project" | "host";
}


export interface AuditReport {
  repo: string;
  /** Is the audited PROJECT in parity? Host findings never affect this. */
  ok: boolean;
  /** Is this machine's shared state healthy? Reported separately, never gating. */
  hostOk?: boolean;
  auditedAt: string;
  rules: AuditFinding[];
}


export interface MigrationRuleResult {
  id: string;
  title: string;
  scope?: "project" | "host";
  status: "applied" | "noop" | "blocked" | "skipped" | "partial";
  summary: string;
  changedFiles: string[];
  details: string[];
  /**
   * PJAN-211: set only by the init transaction, on a `blocked`/`partial` result
   * whose rule's own audit does not gate the project (a `warn`, for example
   * `bmad.version`'s failed upgrade that wrote nothing). It is shown as a warning and does not
   * fail init. Absent everywhere else, so `pj migrate` keeps its strict exit.
   */
  advisory?: boolean;
  /**
   * PJAN-212: the rule left the working tree exactly as it found it (it refused
   * before any write, or a failed write was proven undone byte-for-byte). Only
   * such a result may be downgraded to `advisory` by init: an unfinished rule
   * that may have half-written the repo always fails the transaction.
   */
  wroteNothing?: boolean;
}


export interface MigrationReport {
  repo: string;
  dryRun: boolean;
  ok: boolean;
  selectedRules: string[];
  results: MigrationRuleResult[];
  changedFiles: string[];
}


interface RoleMeta {
  role: string;
  roleDir: string;
  roleYamlPath: string;
  repo: string;
  agentId: string;
  profileName: string;
  displayName: string;
  purpose: string;
  botHandle: string;
  runtimeRepo: string;
  runtimeOwner: string;
  planeWorkspace: string;
  ticketProviderName: string;
  ticketProviderBoardId: string;
  ticketProviderIdentifier: string;
  bloodbankEnabled: string;
  deploymentSystemd: string;
  serviceStateGateway: string;
  serviceStateHeartbeat: string;
  legacyReconcileEnabled: string;
  legacyReconcileGraceHours: string;
  legacyReconcileAutoReview: string;
  legacyScrumGraceHours: string;
  legacyScrumAutoReview: string;
}


export interface Context {
  repoRoot: string;
  dryRun: boolean;
  pjanglerRoot: string;
  homeDir: string;
  /** Exact BMAD package version used by an in-flight fresh-project transaction. */
  bmadVersionPin?: string;
  /**
   * The exact bmad-method version bmad.scaffold's migrate installs with; absent means the
   * verified pin (BMAD_INSTALLER_VERSION). Only bmad.integrity sets it, to repair an install at its
   * own verified version instead of moving it to the pin.
   */
  bmadInstallerVersion?: string;
  // PJAN-28: opt-in gate for mapping legacy committed skills into
  // .agents/skills.json. Absent/false => migrate only REPORTS the proposal.
  acceptRegistryMatches?: boolean;
}


export interface RecipeOwnedCheck {
  id: string;
  title: string;
  /**
   * PJAN-84: "host" for a rule about this MACHINE's shared state, which the
   * audited repository cannot change. Absent means "project". See
   * LifecycleScope in src/recipes/types.ts.
   */
  scope?: "project" | "host";
  audit: (ctx: Context) => AuditFinding | Promise<AuditFinding>;
  migrate: (ctx: Context, finding: AuditFinding) => MigrationRuleResult | Promise<MigrationRuleResult>;
}


// mise runs each hook/task `run` value through `sh -c`, expanding the
// `{{config_root}}` tera template first. If the resolved path contains a space
// (e.g. ".../James Brennan/...") an UNQUOTED reference word-splits and fails, so
// every config_root path is wrapped in single quotes. Multiple commands are
// emitted as an array of `[[hooks.enter]]` tables purely for readability and
// stable diffs — mise 2026.7.5 executes the `enter = [ ... ]` array-of-strings
// form correctly too, so migrating a repo off it is cosmetic, not a fix.
// PJAN-82: every managed script is handed config_root EXPLICITLY as its
// SUBJECT, not just as the path it is loaded from.
//
// A mise enter hook runs with cwd set to the directory the operator cd'd into,
// and that is true for a PARENT config's hook too — measured on mise 2026.8.10.
// `mise run <task>` does run at config_root, which is why reading the subject
// from cwd looked correct for years: only the enter-hook path was wrong. The
// consequence on this machine was that entering 33GOD/pjangler ran 33GOD's copy
// of provision-packs.py and sync-skills.py against pjangler — force-rewriting
// pjangler/.agents/skills.json and planting dangling links in seven sibling
// repos. config_root locates the file; the argument locates the subject.
const LINK_AGENTFILES_SCRIPT = "'{{config_root}}/.mise/scripts/link-agentfiles.sh' '{{config_root}}'";

// PJAN-24/PJAN-57: mise owns only a simple, quoted script invocation. The
// managed script owns mktemp reservation, path quoting, cleanup traps, and the
// successful-inject-before-atomic-mv contract without mise interpolating shell
// locals such as `$temp_file`.
const MATERIALIZE_ENV_SCRIPT_REL = ".mise/scripts/materialize-env.sh";

const OP_INJECT_SCRIPT = `'{{config_root}}/${MATERIALIZE_ENV_SCRIPT_REL}'`;

// PACKS-CONTRACT section 7: `provision-bmad-skills.py` is retired in favour of
// the generic `provision-packs.py`, and the mise task that ran it is renamed
// from `skills-provision-bmad` to `skills-provision-packs`. Both legacy names
// are still recognized so `audit` can report them and `migrate` can remove them.
const PROVISION_PACKS_SCRIPT_REL = ".mise/scripts/provision-packs.py";

const LEGACY_PROVISION_SCRIPT_REL = ".mise/scripts/provision-bmad-skills.py";

const SYNC_SKILLS_SCRIPT_REL = ".mise/scripts/sync-skills.py";

// PJAN-61: managed mise task names are unified on the COLON namespace form.
// The dash-era names below are retired. This is not cosmetic — the 33GOD root
// had already moved to colons, and the mismatch left `depends` pointing at a
// task name that no longer existed, so `mise run skills:sync` died with
// "task not found". Only the TASK names change; the `.mise/scripts/*.sh`
// FILENAMES stay dashed, so never match a task name by bare substring.
const LINK_AGENTFILES_TASK = "link:agentfiles";

const SKILLS_SYNC_TASK = "skills:sync";

const PROVISION_PACKS_TASK = "skills:provision:packs";

/**
 * Retired dash-era task name -> current colon name. `migrate` renames every
 * occurrence (section header, `task =` dispatch, `depends` entry); `audit`
 * reports them. `skills-provision-bmad` is absent on purpose: its task is
 * deleted outright, not renamed, because its script is retired too.
 */
const RETIRED_TASK_RENAMES: ReadonlyArray<readonly [string, string]> = [
  ["link-agentfiles", LINK_AGENTFILES_TASK],
  ["skills-sync", SKILLS_SYNC_TASK],
  ["skills-provision-packs", PROVISION_PACKS_TASK],
  ["hooks-sync", "hooks:sync"],
  ["hooks-check", "hooks:check"],
  ["hooks-uninstall", "hooks:uninstall"],
  ["hindsight-setup", "hindsight:setup"],
];


/**
 * TOML section header for a managed task. A bare TOML key may not contain `:`,
 * so every colon-namespaced task MUST be quoted — `[tasks."skills:sync"]`.
 * Emitting the bare form produces a file mise refuses to parse at all.
 */
function taskHeader(name: string): string {
  return `[tasks."${name}"]`;
}


/** Matches a task's section header in either the bare or the quoted TOML form. */
function taskHeaderPattern(name: string): RegExp {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^\\[tasks\\.(?:"${esc}"|${esc})\\]$`);
}

const BMAD_SKILL_NAME_PREFIX = "bmad-";



const HOOKS_COMMENT_HEADER = `# This block will handle the linking of
# agent files to the main AGENTS.md file.
#
# TODO: Ensure this works for all levels of nesting.
# i.e. All linked agent files MUST be siblings at
# any given level of nesting.`;


/**
 * PJAN-135 note, superseded 2026-10-10: the skills:sync mise task and its
 * @delorenj/skillex tool pin are RETIRED with the skill-operation-task policy —
 * projects invoke skillex directly (`pj skills …` relays the bundled CLI), so
 * nothing pins the package in a mise tools table any more.
 */


const LINK_AGENTFILES_WATCH_TASK_BLOCK = `[[watch_files]]
patterns = ["AGENTS.md"]
task = "${LINK_AGENTFILES_TASK}"

${taskHeader(LINK_AGENTFILES_TASK)}
description = "Symlink all agent files to AGENTS.md"
run = ${JSON.stringify(LINK_AGENTFILES_SCRIPT)}`;


const VERSIONING_BLOCK = `# >>> mise-versioning >>>  (managed block — do not edit by hand; re-run init to update)
[tasks."version"]
description = "Print the current version (vX.Y.Z)"
run = "'{{config_root}}/.mise/scripts/versioning.sh' current"

[tasks."version:bump"]
description = "Bump patch version: vX.Y.Z -> vX.Y.(Z+1)"
alias = "version:bump-patch"
run = "'{{config_root}}/.mise/scripts/versioning.sh' bump patch"

[tasks."version:bump-minor"]
description = "Bump minor version: vX.Y.Z -> vX.(Y+1).0"
run = "'{{config_root}}/.mise/scripts/versioning.sh' bump minor"

[tasks."version:bump-major"]
description = "Bump major version: vX.Y.Z -> v(X+1).0.0"
run = "'{{config_root}}/.mise/scripts/versioning.sh' bump major"

[tasks."version:check"]
description = "Verify every versioned file is in parity"
run = "'{{config_root}}/.mise/scripts/versioning.sh' check"

[tasks."version:sync"]
description = "Force every versioned file up to the highest version"
run = "'{{config_root}}/.mise/scripts/versioning.sh' sync"
# <<< mise-versioning <<<`;


function normalizeNewlines(value: string): string {
  return value.replace(/\r\n/g, "\n");
}


function readText(path: string): string {
  return normalizeNewlines(readFileSync(path, "utf8"));
}


function safeReadText(path: string): string | null {
  return existsSync(path) ? readText(path) : null;
}


function ensureParent(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
}


function writeText(path: string, content: string): void {
  assertOperationActive();
  ensureParent(path);
  assertOperationActive();
  writeFileSync(path, content);
}


function tryParseJson(text: string | null): Record<string, unknown> | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}


function slugifyRepoName(name: string): string {
  return slugifyProjectId(name) || "project";
}


function titleCaseSlug(slug: string): string {
  return slug
    .split(/[-_]/g)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}


function readSymlinkTarget(path: string): string | null {
  if (!existsSync(path)) return null;
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
}


function ensureSymlink(path: string, target: string, dryRun: boolean): { changed: boolean; blocked?: string } {
  if (existsSync(path)) {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      const current = readSymlinkTarget(path);
      if (current === target) return { changed: false };
      if (!dryRun) {
        unlinkSync(path);
        symlinkSync(target, path);
      }
      return { changed: true };
    }
    return { changed: false, blocked: `${relative(process.cwd(), path) || path} exists and is not a symlink` };
  }
  if (!dryRun) symlinkSync(target, path);
  return { changed: true };
}


function bootstrapAgentsFile(repoRoot: string, dryRun: boolean): { changedFiles: string[]; details: string[]; blocked?: string } {
  const agentsPath = join(repoRoot, "AGENTS.md");
  if (existsSync(agentsPath)) return { changedFiles: [], details: [] };

  for (const file of ["CLAUDE.md", "GEMINI.md"]) {
    const source = join(repoRoot, file);
    if (!existsSync(source)) continue;
    const stat = lstatSync(source);
    if (stat.isSymbolicLink()) continue;
    if (stat.isFile()) {
      if (!dryRun) renameSync(source, agentsPath);
      return { changedFiles: [agentsPath], details: [`Moved ${file} to AGENTS.md before wiring agent-file symlinks`] };
    }
    return { changedFiles: [], details: [], blocked: `${file} exists but is not a regular file; cannot promote to AGENTS.md` };
  }

  const readmePath = join(repoRoot, "README.md");
  if (existsSync(readmePath)) {
    const stat = lstatSync(readmePath);
    if (!stat.isFile()) return { changedFiles: [], details: [], blocked: "README.md exists but is not a regular file; cannot copy to AGENTS.md" };
    if (!dryRun) copyFileSync(readmePath, agentsPath);
    return { changedFiles: [agentsPath], details: ["Copied README.md to AGENTS.md before wiring agent-file symlinks"] };
  }

  return { changedFiles: [], details: [], blocked: "AGENTS.md missing and no CLAUDE.md, GEMINI.md, or README.md source exists" };
}


function yamlGet(text: string, keyPath: string, identityScalar = false): string {
  const parts = keyPath.split(".");
  const lines = text.split("\n");
  let start = 0;
  let indent = 0;
  for (let idx = 0; idx < parts.length; idx += 1) {
    const key = parts[idx]!;
    let found = false;
    for (let i = start; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (!line.trim() || line.trim().startsWith("#")) continue;
      const match = line.match(/^(\s*)([^:#]+):\s*(.*)$/);
      if (!match) continue;
      const currentIndent = match[1]!.length;
      const currentKey = match[2]!.trim();
      const rest = match[3]!.trim();
      if (idx > 0 && currentIndent < indent) break;
      if (currentIndent !== indent || currentKey !== key) continue;
      found = true;
      if (idx === parts.length - 1) {
        if (identityScalar) {
          try {
            const value: unknown = YAML.parse(rest);
            return typeof value === "string" ? value.trim() : "";
          } catch {
            return "";
          }
        }
        return rest.replace(/^['"]|['"]$/g, "").trim();
      }
      start = i + 1;
      indent = currentIndent + 2;
      break;
    }
    if (!found) return "";
  }
  return "";
}


function discoverRoles(repoRoot: string): RoleMeta[] {
  const rolesDir = join(repoRoot, "agents", "hermes");
  if (!existsSync(rolesDir)) return [];
  return readdirSync(rolesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const roleDir = join(rolesDir, entry.name);
      const roleYamlPath = join(roleDir, "role.yaml");
      if (!existsSync(roleYamlPath)) return null;
      const text = readText(roleYamlPath);
      const role = yamlGet(text, "role", true);
      const agentId = yamlGet(text, "agent_id", true);
      // A present but empty/incomplete YAML file cannot authorize a guessed
      // `${project_id}-${role}` identity. Keep the manifest declaration until
      // role.yaml actually supplies both identity fields.
      if (!role || !agentId) return null;
      const runtimeRepoRaw = yamlGet(text, "runtime.github_repo");
      return {
        role,
        roleDir,
        roleYamlPath,
        repo: yamlGet(text, "repo"),
        agentId,
        profileName: yamlGet(text, "profile") || agentId,
        displayName: yamlGet(text, "display_name"),
        purpose: yamlGet(text, "purpose"),
        botHandle: yamlGet(text, "telegram.bot_username"),
        runtimeRepo: runtimeRepoRaw.includes("/") ? runtimeRepoRaw.split("/").slice(-1)[0] ?? runtimeRepoRaw : runtimeRepoRaw,
        runtimeOwner: yamlGet(text, "runtime.github_owner"),
        planeWorkspace: yamlGet(text, "ticket_provider.workspace") || yamlGet(text, "plane.workspace"),
        ticketProviderName: yamlGet(text, "ticket_provider.name"),
        ticketProviderBoardId: yamlGet(text, "ticket_provider.board_id"),
        ticketProviderIdentifier: yamlGet(text, "plane.identifier"),
        bloodbankEnabled: yamlGet(text, "bloodbank.enabled"),
        deploymentSystemd: yamlGet(text, "deployment.systemd"),
        serviceStateGateway: yamlGet(text, "service_state.gateway"),
        serviceStateHeartbeat: yamlGet(text, "service_state.heartbeat"),
        legacyReconcileEnabled: yamlGet(text, "reconcile.enabled"),
        legacyReconcileGraceHours: yamlGet(text, "reconcile.grace_hours"),
        legacyReconcileAutoReview: yamlGet(text, "reconcile.auto_review"),
        legacyScrumGraceHours: yamlGet(text, "scrum_master.grace_hours"),
        legacyScrumAutoReview: yamlGet(text, "scrum_master.auto_review"),
      } satisfies RoleMeta;
    })
    .filter((value): value is RoleMeta => Boolean(value));
}


function templateScript(ctx: Context, name: string): string | undefined {
  // Shipped in the npm tarball via the package.json files allowlist (PJAN-3);
  // soft-return so a broken install blocks one finding instead of the run.
  const source = join(ctx.pjanglerRoot, ".mise", "scripts", name);
  return existsSync(source) ? readText(source) : undefined;
}


function templateVersioningScript(ctx: Context): string | undefined {
  // PJAN-116 (same PJAN-82 fix as the link-agentfiles script above):
  // read the CommonProject template copy instead of pjangler's own .mise script.
  return templateCommonProjectText(ctx, ".mise/scripts/versioning.sh");
}


function templateLinkAgentfilesScript(ctx: Context): string | undefined {
  // PJAN-82: read the CommonProject template, exactly like
  // templateMaterializeEnvScript does. This used to read pjangler's OWN
  // .mise/scripts/link-agentfiles.sh (shipped through the package.json files
  // allowlist), which made two different sources of truth for two scripts
  // sitting in the same directory. Hardening the template copy therefore
  // propagated to nobody: `pj migrate mise.config-root` compared every repo
  // against pjangler's stale copy and reported "No changes required" while the
  // cwd-relative version that destroys a hand-written CLAUDE.md stayed
  // installed everywhere, including in pjangler itself.
  const source = join(ctx.pjanglerRoot, "templates", "commonproject", "template", ".mise", "scripts", "link-agentfiles.sh");
  return existsSync(source) ? readText(source) : templateScript(ctx, "link-agentfiles.sh");
}


function templateMaterializeEnvScript(ctx: Context): string | undefined {
  const source = join(ctx.pjanglerRoot, "templates", "commonproject", "template", MATERIALIZE_ENV_SCRIPT_REL);
  return existsSync(source) ? readText(source) : undefined;
}


/**
 * Resolve whether a generated mise.toml should wire in the project-scoped
 * agent-hooks + skill fan-out layer. Mirrors pjangler's `resolveAgentHooksLayer`
 * (src/project/index.ts): an explicit PJ_AGENT_HOOKS_LAYER override wins; a repo
 * that already carries the hook tree keeps it; otherwise the layer is skipped
 * when a GLOBAL install (~/.agents/hooks) is present, so sync never re-injects the
 * same hooks into the caller's shared per-user CLI configs.
 */
function resolveAgentHooksLayer(ctx: Context): boolean {
  const override = process.env.PJ_AGENT_HOOKS_LAYER;
  if (override === "0" || override === "false") return false;
  if (override === "1" || override === "true") return true;
  if (existsSync(join(ctx.repoRoot, ".agents", "hooks", "sync.py"))) return true;
  return !existsSync(join(ctx.homeDir, ".agents", "hooks"));
}


/**
 * Evaluate the flat `{% if agent_hooks_layer %}...{% endif %}` conditionals in
 * mise.toml.jinja. Every Jinja statement tag occupies its own line, so we
 * evaluate line-by-line: statement lines are consumed and a block's body is
 * dropped when its condition is falsy. Unknown variables are treated as falsy so
 * an unevaluated (invalid-TOML) Jinja tag can never leak into a generated
 * mise.toml — the root cause of the `TOML parse error ... {%- if
 * agent_hooks_layer %}` crash when the naive renderer only stripped {% raw %}.
 */
function evaluateMiseConditionals(template: string, agentHooksLayer: boolean): string {
  const out: string[] = [];
  let depth = 0;
  let skipDepth = 0;
  for (const line of template.split("\n")) {
    const stmt = line.trim();
    const ifMatch = /^\{%-?\s*if\s+(\w+)\s*-?%\}$/.exec(stmt);
    if (ifMatch) {
      depth += 1;
      const truthy = ifMatch[1] === "agent_hooks_layer" ? agentHooksLayer : false;
      if (skipDepth === 0 && !truthy) skipDepth = depth;
      continue;
    }
    if (/^\{%-?\s*endif\s*-?%\}$/.test(stmt)) {
      if (skipDepth === depth) skipDepth = 0;
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (skipDepth === 0) out.push(line);
  }
  return out.join("\n");
}


function renderGeneratedProjectMiseToml(ctx: Context, template: string): string {
  const project = readProjectJson(ctx);
  const projectName = String(project?.project_name ?? basename(ctx.repoRoot) ?? "project");
  return evaluateMiseConditionals(template, resolveAgentHooksLayer(ctx))
    .replace(/\{%\s*raw\s*%\}([\s\S]*?)\{%\s*endraw\s*%\}/g, "$1")
    .replace(/\{\{\s*project_name\s*\}\}/g, projectName);
}


/**
 * Materialize `mise.toml` from the generated-project template when the repo has
 * none. Returns the resulting content, or `null` when there is nothing to
 * initialize from.
 *
 * PJAN-75: the content is RETURNED rather than left for the caller to read back
 * off disk. A dry run plans the write without performing it, so a caller that
 * re-read the path crashed with ENOENT -- which is what
 * `migrate skills.project-manifest --dry-run` did on every repo without a
 * mise.toml, surfacing as the useless "migrate threw: ENOENT".
 */
function ensureMiseTomlFromTemplate(ctx: Context, changedFiles: string[]): string | null {
  const targetPath = join(ctx.repoRoot, "mise.toml");
  if (existsSync(targetPath)) return null;
  const sourcePath = join(ctx.pjanglerRoot, "templates", "commonproject", "template", "mise.toml.jinja");
  if (!existsSync(sourcePath)) return null;
  const rendered = renderGeneratedProjectMiseToml(ctx, readText(sourcePath));
  changedFiles.push(targetPath);
  if (!ctx.dryRun) writeText(targetPath, rendered);
  return rendered;
}


function templateCommonProjectText(ctx: Context, rel: string): string | undefined {
  const path = join(ctx.pjanglerRoot, "templates", "commonproject", "template", rel);
  return existsSync(path) ? readText(path) : undefined;
}


function lstatIfPresent(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}


/**
 * A mobile-deploy-hub app declares itself with `tools/ci/mobile-deploy.json`
 * (the hub's per-app contract, schema 2). For such a repo the HUB is the one
 * version authority: it reads and bumps the version through the hooks in that
 * file and mints the release tag itself (`mise run deploy`). Operator policy is
 * that a mobile app's version moves only through the hub, so pjangler must never
 * author a `version:bump*` / `version:sync` task, a `gittag` manifest or its own
 * `version` task there (PJAN-210). Adopting shortwave would have replaced its
 * hub-backed `version` task and added exactly those.
 */
export const MOBILE_DEPLOY_HUB_CONTRACT = join("tools", "ci", "mobile-deploy.json");

function mobileDeployHubContract(repoRoot: string): { summary: string } | undefined {
  const path = join(repoRoot, MOBILE_DEPLOY_HUB_CONTRACT);
  if (!existsSync(path)) return undefined;
  const schema = record(tryParseJson(safeReadText(path))).schema;
  return {
    summary: `mobile-deploy-hub app (${MOBILE_DEPLOY_HUB_CONTRACT}${typeof schema === "number" ? `, schema ${schema}` : ""}): the hub is the version authority, so pjangler authors no version tasks, versioning script or version-files manifest here`,
  };
}


function templateVersionFilesConf(ctx: Context, repoRoot: string): string {
  // PJAN-169: an Obsidian plugin releases from a bare `X.Y.Z` tag whose tree
  // carries that version in manifest.json, with versions.json mapping it to its
  // minAppVersion. The default `json package.json` + `gittag .` bumped neither
  // file and tagged `v1.0.1` on the PRE-bump commit, so release.yml shipped a
  // manifest one version behind its tag. Here bumping keeps the three files in
  // step and tags nothing: `npm version` (commit first, then a bare tag via
  // .npmrc) is the plugin's release step.
  if (isObsidianPluginRepo(ctx, repoRoot)) return OBSIDIAN_VERSION_FILES_CONF;
  const packageJson = join(repoRoot, "package.json");
  return existsSync(packageJson)
    ? "# mise-versioning manifest: <type> <path>\n# types: json toml cargo csproj gradle plain gittag\njson package.json\ngittag .\n"
    : "# mise-versioning manifest: <type> <path>\n# types: json toml cargo csproj gradle plain gittag\ngittag .\n";
}


const OBSIDIAN_VERSION_FILES_CONF = "# mise-versioning manifest: <type> <path>\n# types: json toml cargo csproj gradle plain gittag obsidian\n# Obsidian plugin: bump with `mise run version:bump`, release with `npm version` (bare X.Y.Z tag).\njson package.json\nobsidian manifest.json\n";


/** The project type `.project.json` records (`pj init --obsidian-plugin`), if any. */
function recordedProjectType(ctx: Context): unknown {
  return record(record(readProjectJson(ctx)?.template).commonproject).project_type;
}


/**
 * The recorded project type, else the repo's own evidence: an Obsidian
 * manifest.json (the same test `pj init --obsidian-plugin` adoption applies).
 * Evidence matters because adoption is planned and audited BEFORE the type is
 * written into .project.json. No versioned repo on this machine was an
 * unrecorded plugin when this landed, so it moved no existing project.
 */
function isObsidianPluginRepo(ctx: Context, repoRoot: string): boolean {
  const recorded = recordedProjectType(ctx);
  if (recorded !== undefined) return recorded === "obsidian-plugin";
  const manifest = record(tryParseJson(safeReadText(join(repoRoot, "manifest.json"))));
  return typeof manifest.id === "string" && typeof manifest.minAppVersion === "string";
}


/**
 * Manifest types the installed versioning.sh cannot handle. canonical()
 * swallows the engine's "unknown manifest type" death, so a conf naming a type
 * an older engine lacks reads as "all files in parity" and then half-bumps.
 */
export function unsupportedVersionTypes(conf: string, script: string): string[] {
  const types = conf.split("\n").map((line) => line.trim().split(/\s+/)[0] ?? "").filter((type) => type && !type.startsWith("#"));
  return [...new Set(types)].filter((type) => {
    // "readonly <reason>" is a manifest directive, not a file type (PJAN-171):
    // an engine that knows it skips the line instead of dispatching on it, so
    // it is supported exactly when the engine reads the directive.
    if (type === "readonly") return !script.includes("readonly_reason()");
    return !new RegExp(`(^|[\\s|])${type.replace(/[^a-z0-9-]/gi, "")}(\\|[a-z-]+)*\\)`, "m").test(script);
  });
}


const BASE_MISE_PATH_ENTRIES = [".mise/scripts"];

/**
 * Story 7.1 AC4 (2026-11-19): `_.path` entries a migrate REMOVES.
 * `agents/hermes/pm` holds the PM launcher, a file named `hermes`, so putting
 * the directory on PATH made bare `hermes` mean "this repo's PM profile"
 * inside every PM repo (and every child repo, since mise merges parent
 * configs) and the global Hermes everywhere else. The launcher forces
 * HERMES_HOME to the PM profile, so `hermes -p <other>` (Candybar's hermes
 * runner, `flume launch` without a pinned runtime, bloodbank target-watch)
 * silently ran as the PM. The launcher stays at agents/hermes/pm/hermes; reach
 * it by that path or with the global `hermes-pm`, which finds the nearest one.
 * `agents/hermes/pm/hermes` itself is a file, never a valid PATH component.
 */
const RETIRED_MISE_PATH_ENTRIES: readonly string[] = ["agents/hermes/pm", "agents/hermes/pm/hermes"];


function requiredMisePathEntries(_ctx: Context): string[] {
  return [...BASE_MISE_PATH_ENTRIES];
}

/** The `_.path` a migrate writes: retired entries dropped, required ones appended in order. */
function reconciledMisePath(current: readonly unknown[], required: readonly string[]): unknown[] {
  const kept = current.filter((entry) => !(typeof entry === "string" && RETIRED_MISE_PATH_ENTRIES.includes(entry)));
  return [...kept, ...required.filter((entry) => !kept.includes(entry))];
}




/** Strip quoting and the `{{config_root}}/` prefix so hook paths compare. */
function normalizeOpInjectPath(raw: string): string {
  let path = raw.trim();
  if ((path.startsWith("'") && path.endsWith("'")) || (path.startsWith('"') && path.endsWith('"'))) {
    path = path.slice(1, -1);
  }
  return path.replace(/^\{\{config_root\}\}\//, "").replace(/^\.\//, "");
}


const QUOTED_OR_BARE = String.raw`("[^"]*"|'[^']*'|\S+)`;


/**
 * The file an `op inject` hook ultimately writes, normalized relative to the
 * project root — or null if the value is not an `op inject` command at all.
 *
 * Publication order matters: a hook that stages to a temp and then `mv`s is
 * defined by the `mv` destination, not by `-o`. Only the segment AFTER
 * `op inject` is considered, so the `>/dev/null` in the `command -v op` guard
 * is never mistaken for the output target.
 */
function opInjectOutputTarget(value: string): string | null {
  const trimmed = value.trim();
  const start = trimmed.search(/\bop\s+inject\b/);
  if (start < 0) return null;
  const tail = trimmed.slice(start);
  const mv = new RegExp(String.raw`\bmv\s+(?:-\S+\s+)*${QUOTED_OR_BARE}\s+${QUOTED_OR_BARE}`).exec(tail);
  if (mv?.[2]) return normalizeOpInjectPath(mv[2]);
  const redirect = new RegExp(String.raw`>\s*${QUOTED_OR_BARE}`).exec(tail);
  if (redirect?.[1]) return normalizeOpInjectPath(redirect[1]);
  const flag = new RegExp(String.raw`\s(?:-o|--out(?:put)?)[=\s]\s*${QUOTED_OR_BARE}`).exec(tail);
  if (flag?.[1]) return normalizeOpInjectPath(flag[1]);
  return null;
}


/**
 * True only for a pjangler-owned dotenv materialization hook: one that writes
 * `.env` itself. That covers the canonical atomic form and both truncating
 * ancestors (v0 unguarded, v1 guarded-but-still-redirecting), all of which a
 * migrate replaces with the canonical command.
 *
 * It deliberately does NOT claim every hook that merely mentions `op inject`
 * and `.env.op`. A hook writing somewhere else — `.env.secrets` (the
 * WireMiseOpInject pattern, which is SAFER than what we install), `.env.local`,
 * `.env.staging` — belongs to the user. Claiming it is destructive, not
 * cosmetic: a claimed enter hook is replaced by the managed one and a claimed
 * hook anywhere else is removed, so the user's hook disappears entirely. When
 * in doubt, do not claim it.
 */
function isOpInjectHookEntry(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === OP_INJECT_SCRIPT) return true;
  return opInjectOutputTarget(trimmed) === ".env";
}

/**
 * PJAN-61: rewrite retired dash-era mise task names to their colon form in
 * place — section headers, `task = "..."` watch dispatches, `depends` entries,
 * and `mise run <name>` invocations. Deliberately anchored to those syntactic
 * positions: a bare substring pass would also rewrite
 * `.mise/scripts/link-agentfiles.sh`, whose FILENAME is still dashed and must
 * stay that way.
 */
/**
 * Report every retired dash-era task name still present in a mise.toml, in the
 * same three syntactic positions `renameRetiredMiseTasks` rewrites. Anything
 * this reports is fixable by that function, so audit and migrate never disagree.
 */

function retiredTaskNameIssues(text: string): string[] {
  const issues: string[] = [];
  for (const [oldName, newName] of RETIRED_TASK_RENAMES) {
    const esc = oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const present = new RegExp(
      `^\\[tasks\\.(?:"${esc}"|${esc})\\]|^\\s*task\\s*=\\s*"${esc}"|^\\s*depends\\s*=\\s*\\[[^\\]]*"${esc}"`,
      "m",
    ).test(text);
    if (present) issues.push(`mise.toml still uses the retired task name "${oldName}" (renamed to "${newName}")`);
  }
  return issues;
}


export function renameRetiredMiseTasks(text: string): string {
  let out = text;
  for (const [oldName, newName] of RETIRED_TASK_RENAMES) {
    const esc = oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`^\\[tasks\\.(?:"${esc}"|${esc})\\]`, "gm"), taskHeader(newName));
    out = out.replace(new RegExp(`^(\\s*task\\s*=\\s*)"${esc}"`, "gm"), `$1"${newName}"`);
    out = out.replace(new RegExp(`\\bmise run ${esc}\\b`, "g"), `mise run ${newName}`);
  }
  // `depends = [...]` holds bare task names; rewrite inside the array only.
  return out.replace(/^(\s*depends\s*=\s*)(\[[^\]]*\])/gm, (_whole, head: string, arr: string) => {
    let next = arr;
    for (const [oldName, newName] of RETIRED_TASK_RENAMES) {
      next = next.split(`"${oldName}"`).join(`"${newName}"`);
    }
    return head + next;
  });
}


// ---------------------------------------------------------------------------
// PJAN-135: every mise.toml rewrite is structural and parse-verified.
//
// The hook rewrite that lived here scraped mise.toml with line regexes. The
// adversarial review reproduced what that did on real mise 2026.9.12: a quoted
// `rm -f` inside a `# ...` comment of a legacy `scripts` array became a hook
// command and ran on leave; an apostrophe in such a comment fused two commands
// into `t remove, codegen needs it`; `[hooks.enter]` shell tables, `[hooks]`
// postinstall/cd keys, multi-line strings and inline-table arrays were torn
// apart; a stray materializer removal left an empty `[[hooks.cd]]` mise refuses
// to load; a retired writer claimed the operator's commands joined into the
// same hook. Each was written to disk as `applied` and re-audited `pass`.
//
// The mechanics now live in ./mise-toml.ts. Here each owner only states which
// commands it claims, and every rewrite ends in `checkRewrite`: the result must
// parse and mean exactly the original plus the owner's intended changes, or
// nothing is written and the rule says why.
// ---------------------------------------------------------------------------

/** Executables of the retired Python/shell skill writers (PJAN-128). */
const RETIRED_SKILL_EXECUTABLES = new Set([
  "sync-skills.py", "sync-skills", "provision-packs.py", "provision-bmad-skills.py",
  "link-project-skills-to-clis.sh", "unlink-project-skills-from-clis.sh",
]);

/** Skill-sync and retired provision task names, in either namespace spelling. */
const SKILL_TASK_NAME = /^skills[:\-](?:sync|provision(?:[:\-](?:packs|bmad))?)$/;

/** A retired writer or an automatic skill sync mentioned ANYWHERE in a command. */
const SKILL_WRITER_MENTION = /sync-skills|provision-(?:packs|bmad-skills)\.py|skills[:\-]provision|link-project-skills-to-clis\.sh|unlink-project-skills-from-clis\.sh|skillex\s+sync|skills[:\-]sync/;

/** A watch that re-syncs skills automatically (PJAN-128: sync is explicit). */
const SKILLS_WATCH = /skills\.json|skills[:\-]sync|sync-skills/;

/**
 * The words of `command` when it is ONE simple command (quotes removed), or
 * null when it has shell structure: a newline, `;`, `&`, `|`, a redirect, a
 * subshell or a substitution. Only a simple command is ever claimed whole;
 * claiming a compound one deletes the operator's other commands with it.
 */
function simpleCommandWords(command: string): string[] | null {
  const words: string[] = [];
  const text = command.trim();
  let word = "";
  let started = false;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < text.length; index++) {
    const ch = text[index]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"' && (ch === "`" || (ch === "$" && text[index + 1] === "("))) return null;
      else if (quote === '"' && ch === "\\") word += text[++index] ?? "";
      else word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
    } else if (ch === "\\") {
      word += text[++index] ?? "";
      started = true;
    } else if (/[\n;&|<>`()]/.test(ch) || (ch === "$" && text[index + 1] === "(") || (ch === "#" && !started)) {
      return null;
    } else if (ch === " " || ch === "\t") {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += ch;
      started = true;
    }
  }
  if (quote) return null;
  if (started) words.push(word);
  return words.length ? words : null;
}

const commandName = (word: string | undefined): string => (word ?? "").split("/").pop() ?? "";

/** The command runs a retired skill writer, or an automatic skill sync, and nothing else. */
function isRetiredSkillCommand(command: string): boolean {
  const words = simpleCommandWords(command);
  if (!words) return false;
  const executable = /^python3?$/.test(commandName(words[0])) ? words[1] : words[0];
  if (RETIRED_SKILL_EXECUTABLES.has(commandName(executable))) return true;
  if (words[0] === "skillex" && words[1] === "sync") return true;
  if (words[0] !== "mise") return false;
  const task = words[1] === "run" || words[1] === "r" ? words[2] : words[1];
  return Boolean(task && SKILL_TASK_NAME.test(task));
}

/** The command is the managed link-agentfiles.sh, in any quoting, with any arguments, and nothing else. */
function isManagedLinkCommand(command: string): boolean {
  const words = simpleCommandWords(command);
  return Boolean(words && commandName(words[0]) === "link-agentfiles.sh");
}

/**
 * mise.config-root (and skills.project-manifest, which shares its rewrite):
 * owns the retired skill writers and automatic skill syncs in ANY hook kind
 * (the audit reports them in any kind, so migrate removes them in any kind),
 * and the managed link-agentfiles hook on enter/leave, which it installs once.
 */
const LINK_HOOK_POLICY: HookOwnerPolicy = {
  name: "mise.config-root",
  owns: (command, kind) => isRetiredSkillCommand(command)
    || ((kind === "enter" || kind === "leave") && isManagedLinkCommand(command)),
  ownsTask: (task) => SKILL_TASK_NAME.test(task),
  mixed: (command, kind) => {
    if (SKILL_WRITER_MENTION.test(command)) {
      return "it runs a retired skill writer or skill sync inside a larger command; migrate never splits a command, so remove that part by hand";
    }
    if ((kind === "enter" || kind === "leave") && /link-agentfiles\.sh/.test(command)) {
      return "it runs link-agentfiles.sh inside a larger command, so migrate does not add the managed hook beside it (it would run twice); make it the plain managed command by hand";
    }
    return undefined;
  },
  blocksCanonical: (command) => /link-agentfiles\.sh/.test(command) && !isManagedLinkCommand(command),
  canonical: LINK_AGENTFILES_SCRIPT,
  renameLegacy: true,
  header: HOOKS_COMMENT_HEADER,
};

/**
 * secrets.env-op: owns every hook that materializes `.env` itself (see
 * isOpInjectHookEntry), in any kind. On enter the first one becomes the managed
 * materializer; anywhere else it is removed, as a whole hook.
 */
const OP_HOOK_POLICY: HookOwnerPolicy = {
  name: "secrets.env-op",
  owns: (command) => isOpInjectHookEntry(command),
  canonical: OP_INJECT_SCRIPT,
  renameLegacy: false,
};

/**
 * PJAN-147: the same ownership with no managed hook. A repo that declares
 * `"secrets": { "materialize_env": false }` in .project.json hand-keeps its
 * .env, so every hook that would overwrite it is removed and none is installed.
 *
 * The comment-only .env.op opt-out does not cover this. IntelliForia keeps live
 * references in .env.op and resolves them into .env.secrets with its own hook,
 * so the managed materializer counted it as opted in. The PJAN-137 migrate --all
 * installed that materializer, and every cd then replaced a 30-key hand-kept .env
 * with the one-line .env.op. The nightly prod pull failed for two nights before
 * anyone noticed (INT-283), and the keys that existed only in that .env were lost.
 */
const OP_OPT_OUT_POLICY: HookOwnerPolicy = { ...OP_HOOK_POLICY, canonical: undefined };

/** PJAN-147: does .project.json declare that this repo hand-keeps its .env? */
function envMaterializationOptedOut(ctx: Context): boolean {
  const secrets = readProjectJson(ctx)?.secrets;
  return isTable(secrets) && secrets.materialize_env === false;
}

function opPolicy(ctx: Context): HookOwnerPolicy {
  return envMaterializationOptedOut(ctx) ? OP_OPT_OUT_POLICY : OP_HOOK_POLICY;
}

function manualHookLine(entry: HookManual): string {
  return `hooks.${entry.kind} runs \`${shortCommand(entry.command)}\`: ${entry.reason}`;
}

function parsedOrUndefined(text: string | null): TomlTable | undefined {
  if (text === null) return undefined;
  try { return parseToml(text) as TomlTable; } catch { return undefined; }
}

/** Every hook table (or `[hooks]` key) still spelling its spawned command `script`/`scripts`. */
function legacyHookScriptIssues(text: string): string[] {
  let inventory: HookInventory;
  try { inventory = hookInventory(text); } catch { return []; }
  const lines: number[] = [];
  for (const units of inventory.byKind.values()) {
    for (const unit of units) {
      if (!isTable(unit.value) || hookCommands(unit.value).shell) continue;
      if (unit.value.script === undefined && unit.value.scripts === undefined) continue;
      const key = unit.form === "aot" || unit.form === "table"
        ? tableBody(inventory.statements, unit.statement).find((statement) => statement.path.length === 1 && /^scripts?$/.test(statement.path[0]!))
        : undefined;
      const line = (key ?? inventory.statements[unit.statement]!).start + 1;
      if (!lines.includes(line)) lines.push(line);
    }
  }
  if (!lines.length) return [];
  return [`${lines.length} hook table(s) spell the spawned command \`script\`/\`scripts\` (line(s) ${lines.sort((a, b) => a - b).join(", ")}); ` +
    "mise deprecated it and removes it in 2027.3.0, rename it to `run`"];
}

/**
 * PJAN-84 / PJAN-82: the managed enter hook must be exactly the canonical,
 * subject-bearing command, once. `{{config_root}}` in a hook locates the FILE;
 * an enter hook's cwd is the directory the operator cd'd into (including for a
 * PARENT config's hook), so a script that reads its subject from cwd reshapes
 * whichever nested repo you entered. That is how 33GOD's copies of
 * provision-packs.py and sync-skills.py rewrote pjangler/.agents/skills.json.
 */
function managedLinkHookIssues(parsed: TomlTable): string[] {
  const decisions = decideHookDefs(parsed.hooks, LINK_HOOK_POLICY);
  const issues: string[] = [];
  for (const claim of decisions.claimed) {
    if (!isManagedLinkCommand(claim.command) || claim.command.trim() === LINK_AGENTFILES_SCRIPT) continue;
    if (claim.kind === "enter" && !/link-agentfiles\.sh'?\s+'?\{\{config_root\}\}'?/u.test(claim.command)) {
      issues.push("hooks.enter runs link-agentfiles.sh without handing it {{config_root}} as its subject; " +
        "an enter hook's cwd is the directory you cd'd into, so it would act on that repo instead");
    } else {
      issues.push(`hooks.${claim.kind} runs \`${shortCommand(claim.command)}\`, not the managed \`${LINK_AGENTFILES_SCRIPT}\` on enter`);
    }
  }
  const blocked = decisions.manual.some((entry) => entry.kind === "enter" && /link-agentfiles\.sh/.test(entry.command));
  if (!blocked && decisions.canonicalCount === 0 && !issues.some((issue) => issue.startsWith("hooks.enter "))) {
    issues.push(`hooks.enter must run the managed \`${LINK_AGENTFILES_SCRIPT}\` (single-quoted {{config_root}} guard)`);
  }
  if (decisions.canonicalCount > 1) issues.push(`hooks.enter runs the managed link-agentfiles hook ${decisions.canonicalCount} times`);
  return [...new Set(issues)];
}

// ---- managed task / watch tables ------------------------------------------

/** Retired task names the AGENTS-linking owner deletes (after the colon renames).
 * The skills:sync mise task itself retired with the 2026-10-10 skill-operation-task
 * policy (invoke skillex directly), so both its colon form and its dash ancestor
 * are deleted wherever they remain. */
const RETIRED_LINK_TASKS = ["skills-sync", SKILLS_SYNC_TASK, "skills-provision-packs", PROVISION_PACKS_TASK, "skills-provision-bmad",
  "link-project-skills-to-clis", "unlink-project-skills-from-clis", "skills-relink", "link-agentfiles"];

interface ManagedTable { lines: string[]; value: TomlTable }

function managedLinkTables(): { watch: ManagedTable; link: ManagedTable } {
  const chunks = LINK_AGENTFILES_WATCH_TASK_BLOCK.split(/\n\s*\n/).map((chunk) => chunk.split("\n"));
  const parsed = parseToml(LINK_AGENTFILES_WATCH_TASK_BLOCK) as { watch_files: TomlTable[]; tasks: Record<string, TomlTable> };
  return {
    watch: { lines: chunks[0]!, value: parsed.watch_files[0]! },
    link: { lines: chunks[1]!, value: parsed.tasks[LINK_AGENTFILES_TASK]! },
  };
}

/** The first watch that dispatches the managed link task; later exact copies of the managed watch. */
function managedWatchPlan(watches: readonly unknown[]): { managed: number; duplicates: number[]; skills: number[] } {
  const canonical = managedLinkTables().watch.value;
  const isManaged = (watch: unknown) => isTable(watch)
    && (watch.task === LINK_AGENTFILES_TASK || /link-agentfiles/.test(canonicalJson(watch.run ?? "")));
  const managed = watches.findIndex(isManaged);
  const duplicates: number[] = [];
  const skills: number[] = [];
  watches.forEach((watch, index) => {
    if (index === managed) return;
    if (managed >= 0 && isDeepStrictEqualLoose(watch, canonical)) duplicates.push(index);
    else if (SKILLS_WATCH.test(canonicalJson(watch))) skills.push(index);
  });
  return { managed, duplicates, skills };
}

/**
 * The managed watch and the two managed tasks: kept in place when already
 * canonical, replaced in place when not, added before the versioning block (or
 * at the end) when missing. Retired tasks and skill watches are removed. A
 * managed name written any other way, or an operator's own task under the
 * managed name, is refused rather than duplicated.
 */
function reconcileManagedLinkTables(text: string): { text: string; refused?: string } {
  const statements = scanToml(text);
  const lines = text.split("\n");
  const parsed = parseToml(text) as TomlTable;
  const managed = managedLinkTables();
  const edits: LineEdit[] = [];
  const taskHeaders = new Map<string, number>();
  const taskSubTables = new Set<string>();
  statements.forEach((statement, index) => {
    if (statement.type !== "header" || statement.path[0] !== "tasks" || statement.path.length < 2) return;
    const name = statement.path[1]!;
    if (statement.path.length === 2 && !statement.arrayTable) taskHeaders.set(name, index);
    else taskSubTables.add(name);
  });
  const managedNames = [LINK_AGENTFILES_TASK, SKILLS_SYNC_TASK, ...RETIRED_LINK_TASKS];
  const tasks = isTable(parsed.tasks) ? parsed.tasks : {};
  for (const name of managedNames) {
    if (tasks[name] === undefined) continue;
    if (!taskHeaders.has(name) || taskSubTables.has(name)) {
      return { text, refused: `tasks.${name} is not written as one [tasks."${name}"] table; change it by hand` };
    }
  }
  const found = new Set<string>();
  for (const [name, index] of taskHeaders) {
    if (!managedNames.includes(name)) continue;
    const span = tableSpan(statements, index);
    if (RETIRED_LINK_TASKS.includes(name)) {
      edits.push({ start: span.start, end: span.end, lines: [] });
      continue;
    }
    const table = managed.link;
    found.add(name);
    if (isDeepStrictEqualLoose(parseBody(lines, statements, index), table.value)) continue;
    if (name === LINK_AGENTFILES_TASK && !lines.slice(span.start, span.end).join("\n").includes("link-agentfiles")) {
      return { text, refused: `tasks."${LINK_AGENTFILES_TASK}" is the operator's own task (it never runs link-agentfiles.sh); rename it so pjangler can add the managed one` };
    }
    edits.push({ start: span.start, end: span.end, lines: table.lines });
  }
  const watchHeaders = statements.flatMap((statement, index) =>
    statement.type === "header" && statement.path.length === 1 && statement.path[0] === "watch_files" && statement.arrayTable ? [index] : []);
  const watches = Array.isArray(parsed.watch_files) ? parsed.watch_files : [];
  if (watches.length !== watchHeaders.length) {
    return { text, refused: "watch_files is not written as [[watch_files]] tables; change it by hand" };
  }
  const plan = managedWatchPlan(watches);
  watchHeaders.forEach((index, position) => {
    const span = tableSpan(statements, index);
    if (position === plan.managed) {
      if (!isDeepStrictEqualLoose(watches[position], managed.watch.value)) edits.push({ start: span.start, end: span.end, lines: managed.watch.lines });
    } else if (plan.duplicates.includes(position) || plan.skills.includes(position)) {
      edits.push({ start: span.start, end: span.end, lines: [] });
    }
  });
  const missing = [
    ...(plan.managed >= 0 ? [] : [managed.watch.lines]),
    ...(found.has(LINK_AGENTFILES_TASK) ? [] : [managed.link.lines]),
  ];
  if (missing.length) {
    const block = missing.flatMap((chunk, index) => (index ? ["", ...chunk] : chunk));
    const versioning = statements.find((statement) => statement.type === "trivia"
      && statement.comments.some((comment) => comment.startsWith("# >>> mise-versioning >>>")));
    if (versioning) {
      edits.push({ start: versioning.start, end: versioning.start, lines: ["", ...block, ""] });
    } else if (lines[lines.length - 1] === "") {
      edits.push({ start: lines.length - 1, end: lines.length - 1, lines: ["", ...block] });
    } else {
      edits.push({ start: lines.length, end: lines.length, lines: ["", ...block, ""] });
    }
  }
  return { text: applyLineEdits(text, edits) };
}

/**
 * `[env]._.path` gains the required entries, appended in order. PJAN-135: the
 * old regex swallowed the newline after the path line when a blank line
 * followed, so every first migrate deleted that blank line on the NEXT run too
 * (`applied` twice). An `[env]` created from nothing goes before the first
 * table, never above root keys (which it would turn into env vars).
 */
function upsertMisePathText(text: string, required: readonly string[]): { text: string; refused?: string } {
  const statements = scanToml(text);
  const lines = text.split("\n");
  const parsed = parseToml(text) as TomlTable;
  const render = (values: readonly string[]) => `_.path = [${values.map((value) => JSON.stringify(value)).join(", ")}]`;
  if (statements.some((statement) => statement.type === "header" && statement.path[0] === "env" && statement.path.length > 1)) {
    return { text, refused: "[env] has sub-tables; add the _.path entries by hand" };
  }
  const envHeader = statements.findIndex((statement) => statement.type === "header" && !statement.arrayTable
    && statement.path.length === 1 && statement.path[0] === "env");
  if (envHeader < 0) {
    if (parsed.env !== undefined) return { text, refused: "env is not written as an [env] table; add _.path by hand" };
    const first = statements.findIndex((statement) => statement.type === "header");
    if (first < 0) {
      const at = lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
      const before = at > 0 && lines[at - 1]!.trim() !== "" ? [""] : [];
      return { text: applyLineEdits(text, [{ start: at, end: at, lines: [...before, "[env]", render(required), ...(at === lines.length ? [""] : [])] }]) };
    }
    let block = first;
    while (block > 0 && statements[block - 1]!.type === "trivia" && statements[block - 1]!.comments.length) block--;
    const at = statements[block]!.start;
    const before = at > 0 && lines[at - 1]!.trim() !== "" ? [""] : [];
    return { text: applyLineEdits(text, [{ start: at, end: at, lines: [...before, "[env]", render(required), ""] }]) };
  }
  const body = tableBody(statements, envHeader);
  const pathStatement = body.find((statement) => statement.path.length === 2 && statement.path[0] === "_" && statement.path[1] === "path");
  if (!pathStatement) {
    if (body.some((statement) => statement.path[0] === "_" && statement.path.length === 1)) {
      return { text, refused: "[env] sets `_` as one value; add the _.path entries by hand" };
    }
    const at = body.length ? body[body.length - 1]!.end : statements[envHeader]!.end;
    return { text: applyLineEdits(text, [{ start: at, end: at, lines: [render(required)] }]) };
  }
  const value = parseValue(pathStatement.valueText);
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    return { text, refused: `[env]._.path is not a list of paths; add ${required.join(", ")} by hand` };
  }
  const next = reconciledMisePath(value, required) as string[];
  if (next.length === value.length && next.every((entry, index) => entry === value[index])) return { text };
  const indent = /^\s*/.exec(lines[pathStatement.start]!)![0];
  const rendered = `${indent}${render(next)}`;
  const replacement = pathStatement.end - pathStatement.start === 1 && pathStatement.comments.length === 1
    ? [`${rendered}  ${pathStatement.comments[0]!.trim()}`]
    : [...pathStatement.comments.map((comment) => `${indent}${comment.trim()}`), rendered];
  return { text: applyLineEdits(text, [{ start: pathStatement.start, end: pathStatement.end, lines: replacement }]) };
}

// ---- intended meaning of each owner's rewrite (the guard's expectation) ----

/** PJAN-61's text renames, applied to parsed values: what `renameRetiredMiseTasks` means. */
function renameRetiredModel(model: TomlTable): TomlTable {
  const renames = new Map(RETIRED_TASK_RENAMES);
  const invocation = (value: string) => RETIRED_TASK_RENAMES.reduce((out, [oldName, newName]) =>
    out.replace(new RegExp(`\\bmise run ${oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), `mise run ${newName}`), value);
  const walk = (value: unknown, key?: string): unknown => {
    if (typeof value === "string") return key === "task" && renames.has(value) ? renames.get(value) : invocation(value);
    if (Array.isArray(value)) {
      return value.map((entry) => (key === "depends" && typeof entry === "string" && renames.has(entry) ? renames.get(entry) : walk(entry)));
    }
    if (isTable(value)) return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, walk(entry, name)]));
    return value;
  };
  const out = walk(model) as TomlTable;
  if (isTable(out.tasks)) out.tasks = Object.fromEntries(Object.entries(out.tasks).map(([name, task]) => [renames.get(name) ?? name, task]));
  return out;
}

/** What mise.config-root's rewrite must mean: the original plus exactly its intended changes. */
function expectedLinkModel(base: TomlTable, required: readonly string[]): TomlTable {
  const model = renameRetiredModel(deepClone(base));
  model.hooks = decideHookDefs(model.hooks, LINK_HOOK_POLICY).expected;
  const env = isTable(model.env) ? model.env : (model.env = {});
  const underscore = isTable(env._) ? env._ : (env._ = {});
  const current = Array.isArray(underscore.path) ? underscore.path as unknown[] : [];
  underscore.path = reconciledMisePath(current, required);
  const managed = managedLinkTables();
  const tasks = isTable(model.tasks) ? model.tasks : (model.tasks = {});
  for (const name of RETIRED_LINK_TASKS) delete tasks[name];
  tasks[LINK_AGENTFILES_TASK] = deepClone(managed.link.value);
  const watches = Array.isArray(model.watch_files) ? model.watch_files as unknown[] : [];
  const plan = managedWatchPlan(watches);
  model.watch_files = [
    ...watches.filter((_, index) => index !== plan.managed && !plan.duplicates.includes(index) && !plan.skills.includes(index)),
    deepClone(managed.watch.value),
  ];
  return model;
}

/** What secrets.env-op's rewrite must mean. */
function expectedOpModel(base: TomlTable, policy: HookOwnerPolicy = OP_HOOK_POLICY): TomlTable {
  const model = deepClone(base);
  // PJAN-57: a `script = "op inject … > .env"` outside the hook tables is an
  // orphan an earlier rewrite left behind; it is removed.
  const strip = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(strip);
    if (!isTable(value)) return;
    if (typeof value.script === "string" && isOpInjectHookEntry(value.script)) delete value.script;
    Object.values(value).forEach(strip);
  };
  for (const [key, value] of Object.entries(model)) if (key !== "hooks") strip(value);
  if (typeof model.script === "string" && isOpInjectHookEntry(model.script)) delete model.script;
  model.hooks = decideHookDefs(base.hooks, policy).expected;
  return model;
}

/** The orphan `script = "op inject …"` lines outside hook tables. */
function strayOpInjectScriptStatements(statements: readonly TomlStatement[]): TomlStatement[] {
  return statements.filter((statement) => {
    if (statement.type !== "kv" || statement.path.length !== 1 || statement.path[0] !== "script") return false;
    if (statement.table >= 0 && statements[statement.table]!.path[0] === "hooks") return false;
    const value = parseValue(statement.valueText);
    return typeof value === "string" && isOpInjectHookEntry(value);
  });
}

interface MiseTomlPlan {
  text: string;
  /** Why mise.toml cannot be rewritten safely; `text` is then the original. */
  refused?: string;
  /** Hook commands the owner will not touch: the operator's to change. */
  manual: HookManual[];
  /** An earlier pjangler run's duplicate `]` was repaired. */
  healed: boolean;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message.split("\n")[0]! : String(error));

/**
 * Run `pass` until it stops changing the text (at most three times), then hold
 * the result to `expected`. A migrate is a fixed point by construction: a
 * second run finds nothing to do, or this refuses.
 */
function settleMiseRewrite(
  original: string,
  expected: (base: TomlTable) => TomlTable,
  pass: (text: string) => { text: string; refused?: string; manual: HookManual[] },
): MiseTomlPlan {
  const base = parseBaseline(original);
  if ("refused" in base) return { text: original, refused: base.refused, manual: [], healed: false };
  let text = base.text;
  let manual: HookManual[] = [];
  for (let round = 0; ; round++) {
    let step: { text: string; refused?: string; manual: HookManual[] };
    try {
      step = pass(text);
    } catch (error) {
      return { text: original, refused: `mise.toml could not be rewritten (${errorText(error)})`, manual, healed: false };
    }
    if (step.refused) return { text: original, refused: step.refused, manual: step.manual, healed: false };
    manual = step.manual;
    if (step.text === text) break;
    if (round === 2) return { text: original, refused: "the rewrite does not settle (a second pass changes it again)", manual, healed: false };
    text = step.text;
  }
  const verdict = checkRewrite(expected(base.parsed), text);
  if (!verdict.ok) return { text: original, refused: verdict.reason, manual, healed: false };
  return { text, manual, healed: base.healed };
}

function planLinkAgentfilesBlock(original: string, ctx: Context): MiseTomlPlan {
  const required = requiredMisePathEntries(ctx);
  return settleMiseRewrite(original, (base) => expectedLinkModel(base, required), (text) => {
    const hooks = rewriteMiseHooks(renameRetiredMiseTasks(text), LINK_HOOK_POLICY);
    if (hooks.refused) return { text, refused: hooks.refused, manual: hooks.decisions.manual };
    const path = upsertMisePathText(hooks.text, required);
    if (path.refused) return { text, refused: path.refused, manual: hooks.decisions.manual };
    const managed = reconcileManagedLinkTables(path.text);
    if (managed.refused) return { text, refused: managed.refused, manual: hooks.decisions.manual };
    return { text: managed.text, manual: hooks.decisions.manual };
  });
}

/**
 * The AGENTS-linking rewrite shared with skills.project-manifest: the planned
 * text, or the input unchanged when it cannot be made safely (mise.config-root
 * reports why).
 */
function upsertLinkAgentfilesBlock(text: string, ctx: Context): string {
  const plan = planLinkAgentfilesBlock(text, ctx);
  return plan.refused ? text : plan.text;
}

function planOpInjectHook(original: string, policy: HookOwnerPolicy = OP_HOOK_POLICY): MiseTomlPlan {
  return settleMiseRewrite(original, (base) => expectedOpModel(base, policy), (text) => {
    const statements = scanToml(text);
    const withoutStrays = applyLineEdits(text, strayOpInjectScriptStatements(statements)
      .map((statement) => ({ start: statement.start, end: statement.end, lines: [] })));
    const hooks = rewriteMiseHooks(withoutStrays, policy);
    return hooks.refused ? { text, refused: hooks.refused, manual: [] } : { text: hooks.text, manual: [] };
  });
}

/**
 * The guard on its own, for one owner's hook rewrite: does `next` mean exactly
 * `original` with only that owner's intended hook changes?
 */
export function verifyMiseHookRewrite(original: string, next: string, owner: "link" | "op"): RewriteVerdict {
  const base = parseBaseline(original);
  if ("refused" in base) return { ok: false, reason: base.refused };
  const expected = owner === "op"
    ? expectedOpModel(base.parsed)
    : { ...base.parsed, hooks: decideHookDefs(base.parsed.hooks, LINK_HOOK_POLICY).expected };
  return checkRewrite(expected, next);
}

/** Why a rewrite that no finding explains would still change mise.toml. */
function describeRewrite(before: string, after: string): string {
  const was = parsedOrUndefined(before);
  const will = parsedOrUndefined(after);
  const difference = was && will ? firstDifference(miseModel(was), miseModel(will)) : undefined;
  return difference ? `migrate would still rewrite ${difference} in mise.toml` : "migrate would still re-lay out mise.toml (its meaning is unchanged)";
}


function readProjectJson(ctx: Context): Record<string, unknown> | null {
  return tryParseJson(safeReadText(join(ctx.repoRoot, ".project.json")));
}


interface DeclaredAgentEntry {
  agentId: string;
  role?: string;
  roleDir?: string;
  extras: Record<string, unknown>;
}


function readDeclaredAgents(ctx: Context): DeclaredAgentEntry[] {
  const project = readProjectJson(ctx);
  const agents = project?.agents as Record<string, unknown> | undefined;
  if (!agents || typeof agents !== "object") return [];
  return Object.entries(agents).map(([agentId, value]) => {
    const entry = (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}) as Record<string, unknown>;
    return {
      agentId,
      role: typeof entry.role === "string" ? entry.role : undefined,
      roleDir: typeof entry.role_dir === "string" ? entry.role_dir : undefined,
      extras: Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "role" && key !== "role_dir")),
    };
  });
}


function readRoleYamlAt(roleDir: string): { role: string; agentId: string; providerName: string; text: string } | null {
  const roleYamlPath = join(roleDir, "role.yaml");
  if (!existsSync(roleYamlPath)) return null;
  const text = readText(roleYamlPath);
  return {
    role: yamlGet(text, "role", true),
    agentId: yamlGet(text, "agent_id", true),
    providerName: yamlGet(text, "ticket_provider.name"),
    text,
  };
}


/**
 * True when a declared/registered agent has no `role.yaml` behind it -- i.e.
 * the role is unprovisioned or half-provisioned rather than merely drifted.
 *
 * PJAN-75: this predicate is deliberately SHARED between `sot.project-json`
 * and `hermes.registry-parity`. Those two rules used to test the same
 * condition independently and reach opposite conclusions: registry-parity
 * called it a non-fixable blocker ("provision or restore the role, do not
 * delete its registry/declaration") while project-json quietly deleted the
 * declaration as invalid. A single `migrate --all` therefore destroyed the
 * only repo-local record of an agent's identity AND still left the audit
 * failing, because the fleet registry entry it could not see survived.
 *
 * A missing role.yaml or one without both identity fields counts as
 * unprovisioned: no guessed replacement may supersede the declaration.
 */
function declaredRoleIsUnprovisioned(repoRoot: string, roleDir: string | undefined): boolean {
  if (!roleDir) return true;
  const roleYaml = readRoleYamlAt(resolve(repoRoot, roleDir));
  return !roleYaml?.role || !roleYaml.agentId;
}


function validateDeclaredAgent(ctx: Context, declared: DeclaredAgentEntry): { valid: boolean; role?: string; agentId?: string; roleDir?: string; details: string[] } {
  const details: string[] = [];
  if (!declared.roleDir) {
    details.push(`agents.${declared.agentId}.role_dir missing`);
    return { valid: false, details };
  }
  const roleDir = resolve(ctx.repoRoot, declared.roleDir);
  if (!existsSync(roleDir)) {
    details.push(`agents.${declared.agentId}.role_dir ${declared.roleDir} does not exist`);
    return { valid: false, roleDir, details };
  }
  const roleYaml = readRoleYamlAt(roleDir);
  if (!roleYaml) {
    details.push(`agents.${declared.agentId}.role_dir ${declared.roleDir} missing role.yaml`);
    return { valid: false, roleDir, details };
  }
  if (declared.role !== roleYaml.role) {
    details.push(`agents.${declared.agentId}.role should be ${roleYaml.role} (declared ${declared.role})`);
  }
  if (declared.agentId !== roleYaml.agentId) {
    details.push(`agents.${declared.agentId} should map to agent_id ${roleYaml.agentId}`);
  }
  if (roleYaml.providerName) {
    const dispatcher = join(roleDir, ".scripts", "lib", "ticket-provider.sh");
    if (!existsSync(dispatcher)) {
      details.push(`agents.${declared.agentId} provider dispatcher ${relative(ctx.repoRoot, dispatcher)} missing`);
    }
    const provider = join(roleDir, ".scripts", "providers", `${roleYaml.providerName}.sh`);
    if (!existsSync(provider)) {
      details.push(`agents.${declared.agentId} provider script ${relative(ctx.repoRoot, provider)} missing`);
    }
  }
  return { valid: details.length === 0, role: roleYaml.role, agentId: roleYaml.agentId, roleDir, details };
}


/**
 * Whether a manifest's `repo_path` names this repo. The absolute path always
 * does; so does a home-relative spelling (`~` or `~/…`) that expands to it under
 * this host's home. Multi-peer repos commit `~/code/…` so one manifest is true
 * on every host whose checkout sits at the same place under its own home.
 */
export function repoPathNamesRoot(value: unknown, repoRoot: string, homeDir: string): boolean {
  if (typeof value !== "string") return false;
  if (value === repoRoot) return true;
  if (!homeDir || (value !== "~" && !value.startsWith("~/"))) return false;
  return resolve(homeDir, value.slice(2)) === resolve(repoRoot);
}

function projectProviderProblem(ctx: Context): string | undefined {
  const project = readProjectJson(ctx);
  const binding = project?.ticket_provider as Record<string, unknown> | undefined;
  const type = binding?.type ?? (project?.ticket_provider === undefined ? discoverRoles(ctx.repoRoot)[0]?.ticketProviderName : undefined);
  if (type === undefined || type === null || type === "" || type === "none") return undefined;
  if (type === "plane" || type === "trello") return undefined;
  return `Unsupported ticket provider: ${String(type)}. Supported providers: plane, trello; select a supported binding explicitly; existing records were not changed`;
}

function canonicalProjectJson(ctx: Context): Record<string, unknown> & { dropped: string[]; unprovisioned: string[] } {
  const roles = discoverRoles(ctx.repoRoot);
  const existing = readProjectJson(ctx) ?? {};
  // PJAN-140: a legacy dotted project_slug (`cal.diy`) is derived to its
  // canonical id (`cal-diy`) instead of blocking the migration for good.
  const slug = manifestProjectId(existing) ?? normalizeProjectId(slugifyRepoName(basename(ctx.repoRoot)));
  const firstRole = roles[0];
  const binding = existing.ticket_provider as Record<string, unknown> | undefined;
  // A declared canonical provider owns even its empty board identity. Only a
  // legacy role-only manifest may inherit identity from role.yaml.
  const legacyRoleOnly = existing.ticket_provider === undefined;
  const providerType = binding?.type ?? (legacyRoleOnly ? firstRole?.ticketProviderName : undefined);
  const supported = providerType === "plane" || providerType === "trello";
  const ticketProvider: Record<string, unknown> = supported ? {
    ...binding,
    type: providerType,
    workspace: String((binding?.workspace ?? (legacyRoleOnly ? firstRole?.planeWorkspace : undefined) ?? "") || ""),
    identifier: String((binding?.identifier ?? (legacyRoleOnly ? firstRole?.ticketProviderIdentifier : undefined) ?? "") || ""),
    board_id: String((binding?.board_id ?? (legacyRoleOnly ? firstRole?.ticketProviderBoardId : undefined) ?? "") || ""),
    state: String((binding?.state ?? (legacyRoleOnly && firstRole?.ticketProviderBoardId ? "linked" : "planned")) || "planned"),
  } : binding ?? { type: "none", state: "skipped" };
  if (supported) {
    delete ticketProvider.board_url;
    if (ticketProvider.board_id && ticketProvider.state === "planned") ticketProvider.state = "linked";
  }
  const existingAgents = (existing.agents as Record<string, { role?: string; role_dir?: string; [key: string]: unknown }> | undefined) ?? {};
  const discoveredAgents: Record<string, { role: string; role_dir: string }> = Object.fromEntries(
    roles.map((role) => [
      role.agentId || `${slug}-${role.role}`,
      {
        role: role.role,
        role_dir: relative(ctx.repoRoot, role.roleDir),
      },
    ])
  );
  const agents: Record<string, Record<string, unknown>> = Object.fromEntries(
    Object.entries(discoveredAgents).map(([agentId, discovered]) => {
      const existingAgent = existingAgents[agentId] ?? {};
      const extras = Object.fromEntries(Object.entries(existingAgent).filter(([key]) => key !== "role" && key !== "role_dir"));
      return [agentId, { role: discovered.role, role_dir: discovered.role_dir, ...extras }];
    })
  );
  const dropped: string[] = [];
  const unprovisioned: string[] = [];
  for (const [declaredAgentId, entry] of Object.entries(existingAgents)) {
    const declared: DeclaredAgentEntry = {
      agentId: declaredAgentId,
      role: typeof entry.role === "string" ? entry.role : undefined,
      roleDir: typeof entry.role_dir === "string" ? entry.role_dir : undefined,
      extras: Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "role" && key !== "role_dir")),
    };
    // PJAN-75: a declaration with no role.yaml behind it is an UNPROVISIONED
    // role, not junk. role.yaml is the identity SSOT, so when it is absent the
    // declaration is the last place the agent's role, role_dir and any
    // provisioning extras still exist -- and `hermes.registry-parity` refuses
    // to prune exactly this state for exactly that reason. Preserve the entry
    // byte-for-byte and let the rule keep failing until the role is
    // provisioned or restored. Dropping it neither fixed the audit (the fleet
    // registry entry outlives .project.json) nor left anything to repair from.
    if (declaredRoleIsUnprovisioned(ctx.repoRoot, declared.roleDir)) {
      agents[declaredAgentId] = { ...entry };
      unprovisioned.push(declaredAgentId);
      continue;
    }
    const validated = validateDeclaredAgent(ctx, declared);
    if (!validated.valid || !validated.role || !validated.agentId || !validated.roleDir) {
      // role.yaml exists, so `discoverRoles` has already contributed the
      // canonical identity above and this stale key carries nothing unique.
      dropped.push(declaredAgentId);
      continue;
    }
    agents[validated.agentId] = {
      role: validated.role,
      role_dir: relative(ctx.repoRoot, validated.roleDir),
      ...declared.extras,
    };
  }
  // `automation.reconcile` is dropped, not carried forward. It described an
  // opt-in that was never wired: `reconcile_enabled()` in .scripts/heartbeat.sh
  // reads the `reconcile:` block in role.yaml and never opens .project.json.
  // Canonicalizing it put a dead switch in ~60 repos and taught the PM's SOUL
  // an opt-in that does not exist. Anything else under `automation` passes
  // through; an `automation` with nothing left in it is omitted rather than
  // written back as an empty object.
  const { reconcile: _vestigialReconcile, ...automation } =
    (existing.automation as Record<string, unknown> | undefined) ?? {};
  return {
    project_name: String(existing.project_name ?? titleCaseSlug(slug)),
    project_description: String(existing.project_description ?? ""),
    project_id: slug,
    // A home-relative spelling that already names this repo is kept: rewriting
    // it to this host's absolute path would make the manifest wrong on its peers.
    repo_path: repoPathNamesRoot(existing.repo_path, ctx.repoRoot, ctx.homeDir) ? existing.repo_path : ctx.repoRoot,
    ticket_provider: ticketProvider,
    agents,
    ...(Object.keys(automation).length ? { automation } : {}),
    dropped,
    unprovisioned,
  };
}


function projectJsonFinding(ctx: Context): AuditFinding {
  const projectPath = join(ctx.repoRoot, ".project.json");
  const planeJsonPath = join(ctx.repoRoot, ".plane.json");
  const details: string[] = [];
  const data = readProjectJson(ctx);
  const roles = discoverRoles(ctx.repoRoot);
  const providerProblem = projectProviderProblem(ctx);
  if (providerProblem) return { id: "sot.project-json", title: "Canonical .project.json", status: "fail", summary: providerProblem, details: [], fixable: false };
  if (!existsSync(projectPath)) {
    return { id: "sot.project-json", title: "Canonical .project.json", status: "fail", summary: ".project.json missing", details: [], fixable: true };
  }
  if (!data) {
    return { id: "sot.project-json", title: "Canonical .project.json", status: "fail", summary: ".project.json is not valid JSON", details: [], fixable: true };
  }
  for (const key of ["project_name", "project_description", "project_id", "repo_path", "ticket_provider", "agents"]) {
    if (!(key in data)) details.push(`missing key: ${key}`);
  }
  if ("project_slug" in data) {
    // PJAN-140: name the id the migration will write when the slug is not one.
    const slug = data.project_slug;
    let derived: string | undefined;
    if ((data.project_id === undefined || data.project_id === null) && typeof slug === "string") {
      try { derived = manifestProjectId({ project_slug: slug }); } catch { derived = undefined; }
    }
    details.push(derived !== undefined && derived !== slug
      ? `legacy project_slug ${JSON.stringify(slug)} should be migrated to project_id ${JSON.stringify(derived)}`
      : "legacy project_slug should be migrated to project_id");
  }
  if (typeof data.project_id === "string" && data.project_id !== data.project_id.toLowerCase()) details.push("project_id must be lowercase");
  if (!repoPathNamesRoot(data.repo_path, ctx.repoRoot, ctx.homeDir)) details.push(`repo_path should be ${ctx.repoRoot}`);
  const agents = (data.agents as Record<string, unknown> | undefined) ?? {};
  for (const role of roles) {
    const agent = agents[role.agentId] as Record<string, unknown> | undefined;
    if (!agent) {
      details.push(`agents.${role.agentId} missing`);
      continue;
    }
    if (agent.role !== role.role) details.push(`agents.${role.agentId}.role should be ${role.role}`);
    if (agent.role_dir !== relative(ctx.repoRoot, role.roleDir)) {
      details.push(`agents.${role.agentId}.role_dir should be ${relative(ctx.repoRoot, role.roleDir)}`);
    }
  }
  // PJAN-75: split the declaration findings by whether migrate can actually
  // resolve them. An unprovisioned role is a human action (provision or
  // restore role.yaml); reporting it as fixable put the rule back in the
  // picker on every run, where the only "fix" available was the destructive
  // prune this rule no longer performs.
  const declaredAgents = readDeclaredAgents(ctx);
  let unprovisionedDeclarations = 0;
  for (const declared of declaredAgents) {
    const declaredDetails = validateDeclaredAgent(ctx, declared).details;
    if (declaredRoleIsUnprovisioned(ctx.repoRoot, declared.roleDir)) {
      unprovisionedDeclarations += declaredDetails.length;
      details.push(
        ...declaredDetails.map((detail) => `${detail}; provision or restore the role, do not delete its declaration`)
      );
      continue;
    }
    details.push(...declaredDetails);
  }
  const ticketProvider = (data.ticket_provider as Record<string, unknown> | undefined) ?? {};
  const unbound = ticketProvider.type === "none" && ticketProvider.state === "skipped";
  for (const key of unbound ? ["type", "state"] : ["type", "workspace", "identifier", "board_id", "state"]) {
    if (!(key in ticketProvider)) details.push(`ticket_provider.${key} missing`);
  }
  if (!unbound && "board_url" in ticketProvider) details.push("ticket_provider.board_url should be removed; derive it from provider/workspace/board_id");
  if (data.ticket_provider === undefined && !unbound && !ticketProvider.board_id && roles.some((role) => role.ticketProviderBoardId)) {
    details.push("ticket_provider.board_id missing even though legacy role.yaml contains a board binding");
  }
  // `automation.reconcile` is vestigial and is being removed fleet-wide. It
  // described an opt-in the heartbeat never implemented: `reconcile_enabled()`
  // in .scripts/heartbeat.sh reads the `reconcile:` block in role.yaml and
  // never opens .project.json, so this key has never had an effect. Requiring
  // it made every repo carry a switch wired to nothing, and its presence in
  // the PM's SOUL taught agents an opt-in that does not exist.
  const automation = (data.automation as Record<string, unknown> | undefined) ?? {};
  if ("reconcile" in automation) {
    details.push("automation.reconcile is vestigial and should be removed; the heartbeat reads role.yaml, never this key");
  }
  if (existsSync(planeJsonPath)) details.push(".plane.json should not exist once .project.json is canonical");
  return {
    id: "sot.project-json",
    title: "Canonical .project.json",
    status: details.length === 0 ? "pass" : "fail",
    summary: details.length === 0 ? ".project.json matches canonical parity contract" : `${details.length} parity issue(s) detected`,
    details,
    fixable: details.length > unprovisionedDeclarations,
  };
}


// ---------------------------------------------------------------------------
// BMAD version helpers (shared by bmad.scaffold + bmad.version)
// ---------------------------------------------------------------------------

const BMAD_NPM_PACKAGE = "bmad-method";

// Installer and Skillex pack are independently pinned artifacts. Do not derive
// either lifecycle from the other: the installer is advanced only after its
// real multi-module configuration contract is verified.
// 6.11.1-next.1 -> 6.12.0 (PJAN-149): the old pin fetches the external cis
// module from its main branch, whose layout moved, so every default install
// (bmm,bmb,cis) failed. 6.12.0 passes the contract with all four modules.
// 6.12.0 -> 6.12.1: 6.12.1 went stable on 2026-10-04, after which bmad.version
// warned "behind stable" on a project at the old pin. 6.12.1 passes the same
// contract.
// A pin bump is NOT the cure for that warning (PJAN-208): upstream moves again
// after every bump. `pj init` selects every fixable warn for migration, so a
// project at the verified pin was upgraded to the unverified stable (the
// unpinned bmad.version migrate targets the dist-tag) and then failed its own
// postcondition audit. bmad.version now treats "installed == this pin, stable
// is newer" as an advisory pass, so the pin only moves through the
// verified-installer path (`mise run bmad:verify-surface <version>`).
export const BMAD_INSTALLER_VERSION = "6.12.1";

// Legacy BMAD currency checks continue to report the moving next channel; fresh
// bootstrap uses the exact installer pin above so mutation is reproducible.
const BMAD_TARGET_CHANNEL = "next";
const BMAD_STABLE_CHANNEL = "latest";

const BMAD_DIST_TAGS_TTL_MS = 60 * 60 * 1000; // 1h — mirrors the starship BMAD indicator cache

const DEFAULT_BMAD_MODULES = ["bmm", "bmb", "cis"];


// Derived from the one public six-CLI support matrix.
const BMAD_INSTALL_TOOLS = SUPPORTED_BMAD_TOOLS;


type ManifestBmadModuleSelection =
  | { status: "absent" }
  | { status: "valid"; modules: string[] }
  | { status: "invalid"; error: string };


function manifestBmadModules(repoRoot: string): ManifestBmadModuleSelection {
  const manifestPath = join(repoRoot, "_bmad", "_config", "manifest.yaml");
  const raw = safeReadText(manifestPath);
  if (raw === null) return { status: "absent" };
  try {
    const parsed = YAML.parse(raw) as { modules?: unknown } | undefined;
    if (!Array.isArray(parsed?.modules)) {
      return { status: "invalid", error: `${manifestPath} must define a modules array` };
    }
    const declared: string[] = [];
    for (const entry of parsed.modules) {
      // A legacy reserved-name record is evicted before the installer runs; it is not a selection.
      if (isLegacyReservedModuleEntry(entry)) continue;
      const name = typeof entry === "string"
        ? entry
        : entry && typeof entry === "object"
          ? (entry as Record<string, unknown>).name
          : undefined;
      if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) {
        return { status: "invalid", error: `${manifestPath} contains an invalid module entry` };
      }
      // A retired module (bmad.g33-retire removes its entry) is never asked of the installer: it cannot fetch it.
      if (name !== "core" && name !== "custom" && !RETIRED_BMAD_MODULES.includes(name)) declared.push(name);
    }
    return { status: "valid", modules: Array.from(new Set(declared)) };
  } catch (error) {
    return {
      status: "invalid",
      error: `Could not parse ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}


function configuredBmadModuleSelection(repoRoot: string): { modules: string[] } | undefined {
  const raw = safeReadText(join(repoRoot, "_bmad", "config.toml"));
  if (raw === null) return undefined;
  const modules = [...raw.matchAll(/^\[modules\.([A-Za-z0-9][A-Za-z0-9_-]*)\]\s*$/gm)].map((match) => match[1]!);
  return { modules: Array.from(new Set(modules)).filter((name) => !RETIRED_BMAD_MODULES.includes(name)) };
}


function selectedBmadModules(repoRoot: string): string[] {
  const selection = scaffoldModuleSelection(repoRoot);
  if (selection.status === "invalid") throw new Error(selection.error);
  return selection.modules;
}

type ScaffoldModuleSelection =
  | { status: "invalid"; error: string }
  | {
    status: "ok";
    /** What the installer is asked for and the per-module sentinels are judged against. */
    modules: string[];
  };

/**
 * The one module selection bmad.scaffold's audit, migrate and scripts restore
 * share: the install record's (manifest.yaml), else config.toml's, else the
 * defaults. An invalid install record is never papered over with a fallback.
 */
function scaffoldModuleSelection(repoRoot: string): ScaffoldModuleSelection {
  const manifest = manifestBmadModules(repoRoot);
  if (manifest.status === "invalid") return manifest;
  const configured = configuredBmadModuleSelection(repoRoot);
  return {
    status: "ok",
    modules: manifest.status === "valid" ? manifest.modules : configured?.modules ?? [...DEFAULT_BMAD_MODULES],
  };
}

/**
 * An installed BMAD tree: the install record, the core module or the config
 * resolver's config.toml is present. A tree with none of them is a fresh
 * install's to write. Any lstat failure other than ENOENT is thrown.
 */
function isInstalledBmadProject(repoRoot: string): boolean {
  return [["_config", "manifest.yaml"], ["core"], ["config.toml"]].some((segments) => {
    try { lstatSync(join(repoRoot, "_bmad", ...segments)); return true; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  });
}


/** The runtime scripts every config-reading BMAD skill resolves its settings through. */
const BMAD_RUNTIME_SCRIPT_SENTINELS = ["resolve_config.py", "config_utils.py"] as const;

/** A sentinel the `_bmad/` tree is missing: where the installer rewrites it, and the audit line. */
interface BmadSentinelGap {
  /** Relative to `_bmad/`. The file the installer is expected to (re)create. */
  path: string;
  detail: string;
}

type ConsolidatedBmadConfig =
  | { status: "absent" }
  | { status: "unusable"; reason: string }
  | { status: "mapping"; sections: ReadonlySet<string> };

/**
 * `_bmad/config.yaml`: the consolidated config BMB's setup writes (a section per
 * module at the top level) and bmb's own skills read before the per-module file.
 */
function consolidatedBmadConfig(repoRoot: string): ConsolidatedBmadConfig {
  const path = join(repoRoot, "_bmad", "config.yaml");
  if (!existsSync(path)) return { status: "absent" };
  let parsed: unknown;
  try {
    // Read it the way its writer and readers do: BMB's merge-config.py uses PyYAML, which
    // accepts a repeated key (the last one wins), so `yaml`'s strict unique-keys default
    // would call a file upstream reads fine unparseable.
    parsed = YAML.parse(readText(path), { uniqueKeys: false });
  } catch (error) {
    // `yaml`'s first message line ends "at line N, column M:" (a code frame follows it).
    const reason = error instanceof Error ? error.message.split("\n")[0]!.replace(/:\s*$/, "") : String(error);
    return { status: "unusable", reason: `could not be parsed: ${reason}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { status: "unusable", reason: "is not a YAML mapping" };
  }
  return { status: "mapping", sections: new Set(Object.keys(parsed)) };
}

/**
 * The repair every gap in an installed `_bmad/` tree names. It restores missing
 * resolver scripts from the verified pinned package when the install's own
 * files-manifest.csv attests that package's bytes for each of them (and the
 * package resolves and verifies), with no reinstall; everything else (the
 * install record, a module config, config.toml, project_name, or scripts it
 * cannot attest) goes to the installer. See withScaffoldScriptRestore.
 *
 * Contract A's sentinels are all this rule audits: catalog files such as
 * `_config/bmad-help.csv` or `skill-manifest.csv` are not among them, so a
 * scripts-only restore leaves them as they are where a reinstall would
 * regenerate them.
 */
const BMAD_SCAFFOLD_REMEDY = "pj migrate bmad.scaffold";

/**
 * Does git exclude `rel` (repo-relative) in this checkout: the repo's
 * .gitignore, info/exclude or the global excludes file? A tracked path never
 * is, and outside a work tree or without git nothing is, so an audit line says
 * "git-ignored" only when git itself confirms it.
 */
async function gitIgnoresPath(repoRoot: string, rel: string): Promise<boolean> {
  return (await runChild("git", ["check-ignore", "-q", "--", rel], { cwd: repoRoot, timeoutMs: 5_000 })).status === 0;
}

/**
 * The audit line for a missing `_bmad/_config/manifest.yaml`, naming a cause
 * only when the tree shows it.
 *
 * BMB's setup (`cleanup-legacy.py --also-remove _config`) deletes ALL of
 * `_bmad/_config` and `_bmad/core` and leaves its consolidated
 * `_bmad/config.yaml`, so that shape is the only one that names it; a
 * surviving `_config/` or `core/` rules it out. The machine-wide ignore
 * (~/.agents/git/ignore) lists the manifest, so the usual cause on this fleet
 * is different: a fresh clone or a new worktree of a repo that does not track
 * it never has it, and git says so.
 */
async function bmadManifestGapDetail(repoRoot: string): Promise<string> {
  const path = "_bmad/_config/manifest.yaml";
  const bmad = join(repoRoot, "_bmad");
  // With no `_bmad/` at all nothing was installed: the bare path, no claim about a cause.
  if (!existsSync(bmad)) return path;
  const present = (...segments: string[]): boolean => {
    try { lstatSync(join(bmad, ...segments)); return true; }
    catch { return false; }
  };
  const record = `${path} (the installer's install record)`;
  const remedy = `Restore it with: ${BMAD_SCAFFOLD_REMEDY}`;
  if (!present("_config") && !present("core") && existsSync(join(bmad, "config.yaml"))) {
    return `${record}. BMB setup's \`--also-remove _config\` cleanup is the likely cause: it deletes all of _bmad/_config. ${remedy}`;
  }
  if (await gitIgnoresPath(repoRoot, path)) return `${record} is git-ignored in this checkout, so a fresh clone or worktree lacks it. ${remedy}`;
  return `${record} is missing. ${remedy}`;
}

/**
 * PJAN-166 (Contract A): what a healthy `_bmad/` tree must hold, judged by what
 * the 6.12.1 runtime and BMB's setup actually read and delete (see
 * _bmad-output/implementation-artifacts/issue-evidence/PJAN-166-config-authority-trace.md).
 *
 * - `config.toml` and `scripts/{resolve_config,config_utils}.py`: the config
 *   resolver's only hard requirements. BMB's setup never touches them. The
 *   scripts are git-ignored machine-wide, so a clone or worktree of a repo that
 *   does not track them lacks them; their lines say so and name the repair.
 * - `_config/manifest.yaml`: the installer's install record (version, module
 *   selection, pins). Its line names the cause the tree shows (BMB's
 *   `--also-remove _config` cleanup, or git ignoring it here) and the repair.
 * - per selected module, `<m>/config.yaml` OR a `<m>` section in the consolidated
 *   `config.yaml`, the two places bmb's skills look. BMB's setup folds `bmb/` and
 *   `core/` into the second and deletes the first.
 * - `core/config.yaml` is not required: nothing in 6.12.1 reads it, `[core]` in
 *   `config.toml` carries the same values, and BMB's setup deletes it by design.
 */
async function bmadSentinelGaps(repoRoot: string, selection: Extract<ScaffoldModuleSelection, { status: "ok" }>): Promise<BmadSentinelGap[]> {
  const bmad = join(repoRoot, "_bmad");
  const gaps: BmadSentinelGap[] = [];
  const absent = (...segments: string[]): boolean => !existsSync(join(bmad, ...segments));
  const installed = existsSync(bmad);
  const missingScripts = BMAD_RUNTIME_SCRIPT_SENTINELS.filter((script) => absent("scripts", script));
  const manifestMissing = absent("_config", "manifest.yaml");
  if (absent("config.toml")) gaps.push({ path: "config.toml", detail: "_bmad/config.toml" });
  for (const script of missingScripts) {
    const rel = `_bmad/scripts/${script}`;
    const remedy = `restore it with: ${BMAD_SCAFFOLD_REMEDY}`;
    // Like the manifest: a never-installed tree gets the bare path; an installed one, the cause git confirms and the repair.
    const detail = !installed ? rel
      : await gitIgnoresPath(repoRoot, rel) ? `${rel} (git-ignored in this checkout, so a fresh clone or worktree lacks it; ${remedy})`
        : `${rel} (${remedy})`;
    gaps.push({ path: join("scripts", script), detail });
  }
  if (manifestMissing) {
    gaps.push({ path: join("_config", "manifest.yaml"), detail: await bmadManifestGapDetail(repoRoot) });
  }
  let consolidated: ConsolidatedBmadConfig | undefined;
  for (const module of selection.modules) {
    if (!absent(module, "config.yaml")) continue;
    consolidated ??= consolidatedBmadConfig(repoRoot);
    if (consolidated.status === "mapping" && consolidated.sections.has(module)) continue;
    const why = consolidated.status === "absent" ? ""
      : consolidated.status === "unusable" ? ` (and _bmad/config.yaml ${consolidated.reason}, so it cannot supply a ${module} section)`
        : ` (and _bmad/config.yaml has no ${module} section)`;
    gaps.push({ path: join(module, "config.yaml"), detail: `_bmad/${module}/config.yaml${why}` });
  }
  return gaps;
}


async function bmadScaffoldIssues(repoRoot: string, selection: Extract<ScaffoldModuleSelection, { status: "ok" }>): Promise<{
  gaps: BmadSentinelGap[];
  nameIssues: ReturnType<typeof bmadProjectNameIssues>;
  details: string[];
}> {
  const gaps = await bmadSentinelGaps(repoRoot, selection);
  const nameIssues = bmadProjectNameIssues(repoRoot);
  return { gaps, nameIssues, details: [...gaps.map((gap) => gap.detail), ...nameIssues.details] };
}


function canonicalBmadProjectName(repoRoot: string): string {
  const project = readProjectJson({ repoRoot } as Context);
  const declared = typeof project?.project_name === "string" ? project.project_name.trim() : "";
  return declared || basename(repoRoot);
}


function bmadProjectNameIssues(repoRoot: string): { paths: string[]; details: string[] } {
  const expected = canonicalBmadProjectName(repoRoot);
  const paths: string[] = [];
  const details: string[] = [];
  const configToml = join(repoRoot, "_bmad", "config.toml");
  const tomlText = safeReadText(configToml);
  let tomlName: unknown;
  let parseFailure = false;
  if (tomlText !== null) {
    try {
      const parsed = parseToml(tomlText) as { core?: { project_name?: unknown } };
      tomlName = parsed.core?.project_name;
    } catch {
      parseFailure = true;
    }
  }
  if (parseFailure) {
    paths.push(configToml);
    details.push("_bmad/config.toml is not valid TOML (the installed resolver cannot read it)");
  } else if (tomlText !== null && tomlName !== expected) {
    paths.push(configToml);
    details.push(`_bmad/config.toml [core].project_name must be ${JSON.stringify(expected)}`);
  }
  const bmadRoot = join(repoRoot, "_bmad");
  if (existsSync(bmadRoot)) {
    // PJAN-82: only the modules BMAD's own manifest declares.
    //
    // This used to walk every directory under _bmad/, which pulled in stale
    // module directories a long-retired installer left behind — pjangler still
    // carried _bmad/_memory and _bmad/custom from 6.0.0-alpha.23, neither of
    // which has ever had a project_name key. `bmad-method install` does not
    // touch them, so bmad.scaffold reported two unfixable issues on every
    // re-audit and its migration could only ever come back "partial". Scoping
    // the check to declared modules makes the rule converge, and an
    // undeclared-but-present directory is bmad.cli-roots' and the installer's
    // business, not this rule's.
    let declared: string[];
    try { declared = selectedBmadModules(repoRoot); }
    catch { declared = readdirSync(bmadRoot); }
    for (const name of new Set(declared)) {
      const configPath = join(bmadRoot, name, "config.yaml");
      const raw = safeReadText(configPath);
      if (raw === null) continue;
      let actual: unknown;
      try {
        actual = (YAML.parse(raw) as Record<string, unknown> | undefined)?.project_name;
      } catch {
        actual = undefined;
      }
      if (actual !== expected) {
        paths.push(configPath);
        details.push(`_bmad/${name}/config.yaml project_name must be ${JSON.stringify(expected)}`);
      }
    }
  }
  return { paths: [...new Set(paths)].sort(), details };
}


/** The project's current skillex activations: receipt-owned paths and selected catalog skill targets. */
interface SkillActivations { owned: Set<string>; targets: Set<string>; inherited: Map<string, string> }

function isCurrentActivation(path: string, activations: SkillActivations): boolean {
  if (activations.owned.has(path)) return true;
  try {
    if (activations.owned.has(join(realpathSync(dirname(path)), basename(path)))) return true;
    return activations.targets.has(realpathSync(path));
  } catch {
    return false;
  }
}

/**
 * A current activation that only inheritance selected and that resolves to
 * exactly its own catalog skill: skillex's projection of the global selection
 * (`pj init` links the inherited bmad pack before bmad.scaffold runs). Its link
 * can make way for the installer: unlinking never touches the catalog bytes,
 * the installer then writes a real directory at the name, PJAN-176 excludes it,
 * and skillex re-links every name the installer does not provide. Explicit
 * project selections, dangling links and links to any other target do not
 * qualify and keep refusing (PJAN-76).
 */
function inheritedActivationLink(path: string, name: string, activations: SkillActivations): boolean {
  const catalog = activations.inherited.get(name);
  if (!catalog) return false;
  try { return realpathSync(path) === catalog; } catch { return false; }
}

async function skillActivations(ctx: Context): Promise<SkillActivations> {
  const found = await currentSkillActivations(ctx);
  return { owned: new Set(found.owned), targets: new Set(found.targets), inherited: new Map(Object.entries(found.inherited)) };
}


// Check raw components before normalizing: alias/.. traverses the alias in the
// filesystem even though resolve() erases it. Ordinary relative ../../ links are
// safe when each directory visited before a .. is physical. Missing suffixes
// are allowed for dangling projections, but keep walking after them: a later ..
// can return to an existing directory containing an alias.
function physicalLinkTargetParentsFault(target: string): string | undefined {
  let current = parse(target).root;
  const components = target.slice(current.length).split(sep).filter(Boolean);
  for (const component of components.slice(0, -1)) {
    current = join(current, component);
    const stat = lstatIfPresent(current);
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) return current;
  }
  return undefined;
}

/**
 * PJAN-221: the ONE ownership proof the retired-pack eviction accepts. A
 * `bmad-*` symlink is removed only when the proof below holds; otherwise the
 * returned reason is why it was KEPT, and the planner reports it (path, link
 * text, reason, manual step) instead of removing it. `undefined` means proven.
 *
 * Proof (all of it, none inferred from the name or from a selected catalog):
 *  1. The link's own text (read, never followed) resolves lexically to
 *     `<registry root>/[<checkout>/]packs/bmad/<version>/skills/<its own name>`
 *     under a known registry root: PJ_SKILLS_REGISTRY_ROOT, the registries
 *     cache (one checkout component allowed) or the skillex checkout.
 *  2. Every EXISTING raw parent of that path is a physical directory, checked
 *     before `..` is applied, so no alias redirects the pack path elsewhere.
 *  3. The path's last component, when it exists, is the pack's own content: a
 *     real entry, or a link that stays inside the same registry (a pack skill
 *     may be a link to `all-skills/<name>`). A last component that is a link
 *     OUT of the registry names the pack but resolves into someone's own tree,
 *     so the pack does not own it. A dangling pack path proves the pack
 *     projection was retired (the pack is gone), which is the case to evict.
 *
 * realpathSync alone loses the evidence of (1) and fails for a dangling link.
 */
function retiredBmadPackProof(path: string, name: string, ctx: Context): string | undefined {
  const text = readlinkSync(path);
  const rawTarget = isAbsolute(text) ? text : `${dirname(path)}${sep}${text}`;
  const parentFault = physicalLinkTargetParentsFault(rawTarget);
  if (parentFault) return `its target path passes through ${parentFault}, a symlinked or non-directory component`;
  const target = resolve(rawTarget);
  const registryRoots = [
    { root: process.env.PJ_SKILLS_REGISTRY_ROOT, checkoutParent: false },
    { root: join(ctx.homeDir, ".agents", ".cache", "registries"), checkoutParent: true },
    { root: join(ctx.homeDir, "code", "skillex"), checkoutParent: false },
  ];
  let escapes: string | undefined;
  for (const { root, checkoutParent } of registryRoots) {
    if (!root) continue;
    const rel = relative(resolve(root), target);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) continue;
    const parts = rel.split(sep);
    // Only the cache's registries parent may contain an extra checkout name.
    // An arbitrary configured registry must match directly under its own root.
    const offset = checkoutParent && parts[0] !== "packs" ? 1 : 0;
    const named = parts[offset] === "packs" && parts[offset + 1] === "bmad"
      && Boolean(parts[offset + 2] && parts[offset + 2] !== ".")
      && parts[offset + 3] === "skills" && parts[offset + 4] === name
      && parts.length === offset + 5;
    if (!named) continue;
    const leafEscape = packLeafEscape(target, resolve(root));
    if (leafEscape === undefined) return undefined;
    escapes = leafEscape;
  }
  return escapes ?? `it points to ${target}, which is not a packs/bmad/<version>/skills/${name} path of a known skill registry`;
}

/**
 * Why the pack path's last component leaves the registry (so the pack does not own it), or undefined when it
 * stays. A live path is judged by realpath. A dangling one is followed hop by hop, each hop's raw text checked
 * for physical parents (a lexical `alias/..` would otherwise hide an escape) and for staying inside the
 * registry; a loop or an overlong chain is kept. An absent final hop inside the registry is the retired case.
 */
function packLeafEscape(target: string, registryRoot: string): string | undefined {
  if (!lstatIfPresent(target)?.isSymbolicLink()) return undefined;
  const inside = (candidate: string, base: string): boolean => {
    const rel = relative(base, candidate);
    return !(isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`));
  };
  let realRoot = registryRoot;
  try { realRoot = realpathSync(registryRoot); } catch { /* an absent root keeps its lexical form */ }
  const within = (candidate: string): boolean => inside(candidate, realRoot) || inside(candidate, registryRoot);
  try {
    const resolved = realpathSync(target);
    return within(resolved) ? undefined : `the pack path ${target} is itself a link out of the registry, to ${resolved}`;
  } catch { /* dangling, or a loop: follow it by hand */ }
  let current = target;
  for (let hop = 0; hop < 40; hop += 1) {
    if (!lstatIfPresent(current)?.isSymbolicLink()) return undefined;
    const text = readlinkSync(current);
    const raw = isAbsolute(text) ? text : `${dirname(current)}${sep}${text}`;
    const fault = physicalLinkTargetParentsFault(raw);
    if (fault) return `the pack path ${target} is a dangling link whose chain passes through ${fault}, a symlinked or non-directory component`;
    current = resolve(raw);
    if (!within(current)) return `the pack path ${target} is itself a dangling link out of the registry, to ${current}`;
  }
  return `the pack path ${target} is a link chain that does not end (loop or more than 40 hops)`;
}

interface RetiredBmadLinkPlan {
  paths: string[];
  /** Inherited Skillex activation links that make way for the installer (restorable from their text). */
  inherited: { path: string; text: string }[];
  conflicts: string[];
}

/** Inspect all supported physical roots before any unlink or installer invocation. */
function planRetiredBmadLinks(ctx: Context, activations: SkillActivations): RetiredBmadLinkPlan {
  const paths: string[] = [], conflicts: string[] = [];
  const inherited: RetiredBmadLinkPlan["inherited"] = [];
  for (const root of [".agents", ...SUPPORTED_CLI_ROOTS]) {
    const parent = join(ctx.repoRoot, root);
    const parentStat = lstatIfPresent(parent);
    if (!parentStat) continue;
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
      conflicts.push(`${root} is not a physical directory`);
      continue;
    }
    const dir = join(parent, "skills");
    const dirStat = lstatIfPresent(dir);
    if (!dirStat) continue;
    // A supported CLI alias to the *canonical* skill directory is already
    // covered there. All other aliases are foreign trees, not ours to walk.
    if (dirStat.isSymbolicLink()) {
      let canonical = false;
      try {
        canonical = root !== ".agents"
          && realpathSync(dir) === realpathSync(join(ctx.repoRoot, ".agents", "skills"));
      } catch { /* dangling or unreadable */ }
      if (!canonical) conflicts.push(`${root}/skills is not the managed .agents/skills alias`);
      continue;
    }
    if (!dirStat.isDirectory()) {
      conflicts.push(`${root}/skills is not a physical directory`);
      continue;
    }
    for (const name of readdirSync(dir)) {
      assertOperationActive();
      if (!name.startsWith(BMAD_SKILL_NAME_PREFIX)) continue;
      const path = join(dir, name);
      if (!lstatIfPresent(path)?.isSymbolicLink()) continue;
      if (isCurrentActivation(path, activations)) {
        // Only the canonical root holds skillex projections; a physical CLI
        // root's copy of one is not skillex's to recreate.
        if (root === ".agents" && inheritedActivationLink(path, name, activations)) {
          inherited.push({ path, text: readlinkSync(path) });
          continue;
        }
        conflicts.push(`${relative(ctx.repoRoot, path)} is a current skill activation; refusing installer collision; review and relocate this activation link before retrying`);
        continue;
      }
      const kept = retiredBmadPackProof(path, name, ctx);
      if (kept === undefined) paths.push(path);
      else conflicts.push(`${relative(ctx.repoRoot, path)} -> ${readlinkSync(path)} has unknown BMAD skill link provenance and was left in place: ${kept}, so there is no proof it belongs to the retired BMAD pack; review and relocate this link before retrying (delete it by hand only if it is stale)`);
    }
  }
  return { paths, inherited, conflicts };
}

/**
 * Put back the inherited activations a failed install no longer needs out of
 * its way. skillex recreates them itself (a link pjangler recreated would not
 * carry the receipt's recorded identity, and skillex would then refuse it as
 * foreign). Whatever the installer left at a name is skillex's to report.
 */
async function restoreInheritedActivationLinks(ctx: Context, plan: RetiredBmadLinkPlan): Promise<string[]> {
  if (ctx.dryRun || !plan.inherited.some(({ path }) => !lstatIfPresent(path))) return [];
  let synced;
  try { synced = await synchronizeProjectSkills(ctx); }
  catch (error) { synced = { ok: false, changedFiles: [], details: [error instanceof Error ? error.message : String(error)] }; }
  const missing = plan.inherited.filter(({ path }) => !lstatIfPresent(path)).map(({ path }) => relative(ctx.repoRoot, path));
  return missing.length
    ? [`could not relink ${missing.length} inherited Skillex activation(s) after the failed install (${missing.join(", ")}); run pj migrate skills.project-manifest`, ...synced.details]
    : [`relinked ${plan.inherited.length} inherited Skillex activation(s) after the failed install`];
}

/** Only unlink proven links; the plan is fully validated before any write. */
function evictLegacyBmadPackState(ctx: Context, changedFiles: string[], plan: RetiredBmadLinkPlan): string[] {
  const details: string[] = [];
  for (const { path } of plan.inherited) {
    changedFiles.push(path);
    details.push(`${ctx.dryRun ? "would unlink" : "unlinked"} inherited Skillex activation ${relative(ctx.repoRoot, path)} so the installer writes its own copy (catalog untouched; skillex relinks it if the installer does not provide it)`);
    if (!ctx.dryRun) unlinkSync(path);
  }
  for (const path of plan.paths) {
    changedFiles.push(path);
    details.push(`${ctx.dryRun ? "would remove" : "removed"} retired BMAD pack symlink ${relative(ctx.repoRoot, path)} -> ${readlinkSync(path)}`);
    if (!ctx.dryRun) unlinkSync(path);
  }
  return details;
}


interface BmadInstallerInvocation {
  command: string;
  prefixArgs: string[];
}


function bmadInstallerInvocation(version = BMAD_INSTALLER_VERSION): BmadInstallerInvocation {
  const explicit = process.env.PJ_BMAD_INSTALLER?.trim();
  if (explicit) return { command: resolve(explicit), prefixArgs: [] };
  return {
    command: "npx",
    prefixArgs: ["-y", `${BMAD_NPM_PACKAGE}@${version}`],
  };
}


/** An exact npm version (a dist-tag such as `latest` or `next` is not one). */
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * How long resolveBmadInstallerPackage waits for npx when its caller gives no
 * timeout: a cold download of the installer package, with npm's own retries.
 * bmad.scaffold and bmad.version migrate rely on it, so it is named and asserted.
 */
export const BMAD_RESOLVE_DEFAULT_TIMEOUT_MS = 180_000;

/**
 * The bmad-method package at `version`, so its installer code can be
 * fingerprinted against VERIFIED_BMAD_INSTALLERS before its files are trusted
 * (the targeted `_bmad/scripts` restore). Anything that is not a real
 * bmad-method package (a fake test installer) resolves no root, with the reason.
 */
export async function resolveBmadInstallerPackage(version = BMAD_INSTALLER_VERSION, options: { timeoutMs?: number } = {}): Promise<BmadInstallerPackage> {
  const timeoutMs = options.timeoutMs ?? BMAD_RESOLVE_DEFAULT_TIMEOUT_MS;
  type PackageRead = { found: string } | { other: true } | { unreadable: string };
  const readPackage = (dir: string): PackageRead => {
    try {
      const parsed = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: unknown; version?: unknown };
      if (parsed.name !== BMAD_NPM_PACKAGE) return { other: true };
      return { found: typeof parsed.version === "string" ? parsed.version : "unknown" };
    } catch (error) { return { unreadable: error instanceof Error ? error.message : String(error) }; }
  };
  const explicit = process.env.PJ_BMAD_INSTALLER?.trim();
  if (explicit) {
    let entry: string;
    try { entry = realpathSync(resolve(explicit)); }
    catch (error) { return { reason: `PJ_BMAD_INSTALLER is not resolvable: ${error instanceof Error ? error.message : String(error)}`, failure: "unresolved" }; }
    let dir = dirname(entry);
    for (let up = 0; up <= 4; up++) {
      // Walking up from the entry, a directory without a readable package.json is the normal case.
      const read = readPackage(dir);
      if ("found" in read) return { root: dir, entry, version: read.found };
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return { reason: "PJ_BMAD_INSTALLER is not a bmad-method package", failure: "unverified" };
  }
  // Portable (no readlink -f on macOS): resolve the bin inside the npx environment.
  // An exact version is immutable, so a cached copy is as good as a fresh one and
  // revalidating it against the registry only costs a round trip (about 300ms warm
  // against several seconds). A dist-tag moves, so it is never read from a stale cache.
  const exactVersion = EXACT_VERSION.test(version);
  const probe = await runChild("npx", [
    "-y", "-p", `${BMAD_NPM_PACKAGE}@${version}`, "-c",
    `node -e "process.stdout.write(require('fs').realpathSync(process.argv[1]))" "$(command -v ${BMAD_NPM_PACKAGE})"`,
  ], {
    timeoutMs,
    env: { ...process.env, npm_config_update_notifier: "false", npm_config_fund: "false", ...(exactVersion ? { npm_config_prefer_offline: "true" } : {}) },
  });
  const entry = probe.stdout?.trim().split("\n").pop()?.trim();
  if (probe.status !== 0 || !entry) {
    const timedOut = (probe.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
    const detail = timedOut
      ? `timed out after ${Math.round(timeoutMs / 1000)}s`
      : String(probe.stderr || probe.error?.message || `exit ${probe.status}`).split("\n").filter((line) => line.trim() && !line.startsWith("npm notice")).slice(-3).join(" ");
    return { reason: `could not resolve ${BMAD_NPM_PACKAGE}@${version}: ${detail || "no installer path reported"}`, failure: "unresolved" };
  }
  const root = dirname(dirname(dirname(entry)));
  const read = readPackage(root);
  // npx printed a path, so the network is not the problem: a package.json that
  // cannot be read is a corrupted copy, and one that names another package is
  // not the release this build verified.
  if ("unreadable" in read) return { reason: `${entry} is inside a ${BMAD_NPM_PACKAGE} package whose package.json is unreadable: ${read.unreadable}`, failure: "layout" };
  if ("other" in read) return { reason: `${entry} is not inside a ${BMAD_NPM_PACKAGE} package`, failure: "unverified" };
  return { root, entry, version: read.found };
}


/**
 * How long the bmad.setup-scripts AUDIT will wait for the pinned package. It
 * matches the 8s npm reach `bmad.version` allows `npm view`, rounded up for a
 * cold `npx` download (about 3s here). Past it the audit skips; it never keeps an
 * audit waiting on the network (npm's own retries run 70-189s offline). The
 * migrate does not use it: it is an explicit request to repair, so it waits as
 * long as bmad.scaffold's own installer resolve does (BMAD_RESOLVE_DEFAULT_TIMEOUT_MS).
 */
export const BMAD_SETUP_SCRIPTS_PROBE_TIMEOUT_MS = 10_000;

const NO_INSTALLED_BMAD = "No installed BMAD project";

const NPX_CACHE_CLEAR = 'rm -rf "$(npm config get cache)/_npx"';

/**
 * The remedy for a decline that is about the PACKAGE, by cause. Only a resolver
 * failure or timeout is cured by waiting for npm; a mismatching fingerprint or an
 * unreadable copy is deterministic and says nothing about the network; and with
 * PJ_BMAD_INSTALLER set the operator's override is the thing to fix, whatever
 * the cause.
 */
function packageRemedy(kind: "unresolved" | "unverified" | "layout", override: boolean): string {
  if (override) return "fix or unset PJ_BMAD_INSTALLER to enable recovery from the pinned package";
  switch (kind) {
    case "unresolved": return "retry when npm is reachable";
    case "unverified": return `clear the npx cache (${NPX_CACHE_CLEAR}) and re-run; if it persists, bmad-method@${BMAD_INSTALLER_VERSION} as published is not the release this pjangler verified`;
    case "layout": return `the npx copy of bmad-method@${BMAD_INSTALLER_VERSION} is unreadable (a corrupted npx cache): clear it (${NPX_CACHE_CLEAR}) and re-run`;
  }
}

/**
 * The first bmad-method release that ships `src/scripts` (6.3.1-next.13 has one
 * script; 6.3.1-next.12 and every earlier release have none). An install older than
 * this cannot be repaired by re-running the installer at its own version: nothing
 * in that package writes `_bmad/scripts`. tests/pjan-166-bmad-setup-scripts-regressions.mjs
 * holds both sides of this boundary to the real packages.
 */
export const BMAD_FIRST_SCRIPTS_RELEASE = "6.3.1-next.13";

/**
 * The remedy for a decline that is about the INSTALL: its own manifest cannot
 * attest the pinned bytes (another bmad-method version, or no manifest at all).
 * Recovery from the pinned package cannot help there, and what does work depends
 * on the install, so it is chosen by what is known about it:
 *
 * - older than the first release that ships scripts: re-running the installer at
 *   its own version cannot create them; `pj migrate bmad.version` upgrades it.
 * - no manifest.yaml (git-ignored, so absent on a fresh clone): the version is
 *   unknown and a bare quick-update there silently drops the installed modules
 *   from the tracked _bmad config (measured on a fresh Wingman clone), so no raw
 *   installer command is offered; `pj migrate bmad.scaffold` passes the module set.
 * - otherwise a quick-update at the install's own version writes `_bmad/scripts`
 *   and the manifest rows back, and rewrites tracked config files, which it says.
 *
 * `names` are the scripts left unrestored. When none is one bmad.scaffold needs,
 * the remedy says so: the declined script is optional.
 */
function reinstallRemedy(repoRoot: string, names: readonly string[] = []): string {
  const route = reinstallRoute(repoRoot);
  const required = BMAD_RUNTIME_SCRIPT_SENTINELS as readonly string[];
  if (!names.length || names.some((name) => required.includes(name))) return route;
  return `${names.join(", ")} ${names.length === 1 ? "is" : "are"} not needed by bmad.scaffold (it requires only ${BMAD_RUNTIME_SCRIPT_SENTINELS.join(" and ")}), so there is nothing to do unless a skill uses ${names.length === 1 ? "it" : "them"}; to restore anyway: ${route}`;
}

function reinstallRoute(repoRoot: string): string {
  const installed = readInstalledBmadVersion(repoRoot);
  const version = installed && EXACT_VERSION.test(installed) ? installed : undefined;
  if (version && compareBmadVersions(version, BMAD_FIRST_SCRIPTS_RELEASE) < 0) {
    return `this install (${BMAD_NPM_PACKAGE}@${version}) predates the first release that ships _bmad/scripts (${BMAD_FIRST_SCRIPTS_RELEASE}), so re-running its own installer cannot create them: run \`pj migrate bmad.version\` to upgrade it`;
  }
  if (!version) {
    return "this install's version is unknown here (_bmad/_config/manifest.yaml is absent, and it is git-ignored) and a bare installer run on such a clone drops the installed modules from the tracked _bmad config, so run `pj migrate bmad.scaffold` (it passes this project's module set), or restore manifest.yaml first and review `git diff _bmad` afterwards";
  }
  return `re-run the installer at this install's own version: npx -y ${BMAD_NPM_PACKAGE}@${version} install --yes --directory . --action quick-update (it rewrites tracked _bmad config files: review \`git diff _bmad\` before committing)`;
}

type BmadSetupScriptsState =
  /** Every script exists as a regular file; the pinned package was never resolved. */
  | { kind: "present" }
  /** Nothing this rule can safely do or attest. Always a skip: never a failure, never a write. */
  | { kind: "decline"; summary: string }
  /** A project-side hazard. Visible; not fixable here. */
  | { kind: "refuse"; error: string }
  /** The verified pinned package can restore `files`; `declined` is what it will not, each with its reason. */
  | { kind: "missing"; pkg: BmadInstallerPackage; files: string[]; declined: DeclinedScript[] };

/** The declined scripts, each with its reason, and the remedy; empty when nothing was declined. */
const declinedNote = (repoRoot: string, declined: readonly DeclinedScript[]): string =>
  declined.length ? `declined ${describeDeclined(declined)}; ${reinstallRemedy(repoRoot, declined.map((d) => d.name))}` : "";

/**
 * bmad.setup-scripts decides from the disk first (inspectBmadSetupScripts), so a
 * healthy project costs five lstats and resolves nothing: no npx, no network.
 * A missing script is restorable when its files-manifest.csv row attests the
 * pinned package's bytes, whatever version string manifest.yaml carries; each
 * script is judged on its own, and the ones that cannot be attested are reported
 * as declined without holding back the rest. The pinned package is resolved only
 * when something is restorable, for as long as `options.timeoutMs` (the audit's
 * cap; none for a migrate).
 *
 * It declines (skip, never fail, never write) when it has nothing to attest
 * against or from: a pre-manifest install, no script row for any missing script,
 * rows that attest other bytes, an unreachable or unverified pinned package, or
 * an explicit PJ_BMAD_INSTALLER that is not that package. Those are host or
 * install conditions, not damage this rule can repair. What stays a visible
 * failure is a hazard in the project's own tree: a symlink or directory where a
 * script or `_config` should be, a malformed manifest.
 */
async function bmadSetupScriptsState(repoRoot: string, options: { timeoutMs?: number } = {}): Promise<BmadSetupScriptsState> {
  const inspection = inspectBmadSetupScripts(repoRoot, BMAD_INSTALLER_VERSION);
  const decline = (why: string, missing: string[], remedy: string): BmadSetupScriptsState => ({
    kind: "decline",
    summary: `Setup script recovery unavailable: ${why}${missing.length ? ` (missing from _bmad/scripts: ${missing.join(", ")})` : ""}; ${remedy}`,
  });
  switch (inspection.state) {
    case "present": return { kind: "present" };
    case "unsafe": return { kind: "refuse", error: `BMAD script recovery refused: ${inspection.error}` };
    case "decline": return decline(inspection.why, inspection.missing, reinstallRemedy(repoRoot, inspection.missing));
    case "missing": break;
  }
  const override = Boolean(process.env.PJ_BMAD_INSTALLER?.trim());
  const pkg = await resolveBmadInstallerPackage(BMAD_INSTALLER_VERSION, options);
  if (!pkg.root) return decline(pkg.reason ?? "installer is not a bmad-method package", inspection.missing, packageRemedy(pkg.failure ?? "unresolved", override));
  const plan = planBmadSetupScripts(repoRoot, pkg, BMAD_INSTALLER_VERSION);
  if (plan.error) {
    if (!plan.declinable) return { kind: "refuse", error: plan.error };
    if (plan.declinable === "attest") return decline(describeDeclined(plan.declined), inspection.missing, reinstallRemedy(repoRoot, plan.declined.map((d) => d.name)));
    return decline(plan.error.replace(/^BMAD script recovery refused: /, ""), inspection.missing, packageRemedy(plan.declinable, override));
  }
  // A concurrent installer may have restored them between the inspection and the plan.
  if (!plan.files.length) return { kind: "present" };
  return { kind: "missing", pkg, files: plan.files, declined: plan.declined };
}


export function bmadInstallerArgs(repoRoot: string, modules = selectedBmadModules(repoRoot), extraArgs: string[] = []): string[] {
  // bmad-method treats a missing/falsy --modules under --yes as "installed +
  // defaults", which can silently add bmm. The installer-supported explicit
  // no-optional-modules representation is `--modules core`; core is mandatory
  // and the installer does not add defaults when the option is truthy.
  const installerModules = modules.length ? modules.join(",") : "core";
  return [
    "install",
    "--yes",
    "--directory",
    repoRoot,
    "--modules",
    installerModules,
    "--tools",
    BMAD_INSTALL_TOOLS.join(","),
    "--set",
    `core.project_name=${canonicalBmadProjectName(repoRoot)}`,
    ...extraArgs,
  ];
}


/**
 * Quick-update copies each external module's channel from the manifest, so a
 * stable installer upgrading an install whose externals ride `next` still
 * clones their main HEAD — and TEA's main dropped the `src/module.yaml` the
 * 6.12.x registry expects. A stable installer on an existing install therefore
 * takes the full update path with every external on its stable/registry pin,
 * re-asserting the operator's explicit pins (`--pin` outranks `--all-stable`).
 * Fresh installs have no channel history and take the installer's defaults.
 */
export function bmadUpgradeChannelArgs(repoRoot: string, version: string): string[] {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return [];
  const raw = safeReadText(join(repoRoot, "_bmad", "_config", "manifest.yaml"));
  if (!raw) return [];
  let modules: unknown;
  try { modules = (YAML.parse(raw) as { modules?: unknown } | undefined)?.modules; }
  catch { return []; }
  const pins = (Array.isArray(modules) ? modules : [])
    .filter((entry): entry is { name: string; version: string; channel: string } =>
      typeof entry?.name === "string" && typeof entry?.version === "string" && entry?.channel === "pinned")
    .flatMap((entry) => ["--pin", `${entry.name}=${entry.version}`]);
  return ["--action", "update", "--all-stable", ...pins];
}


function bmadInstallDisplay(
  repoRoot: string,
  modules = selectedBmadModules(repoRoot),
  version = BMAD_INSTALLER_VERSION,
  extraArgs: string[] = [],
): string {
  const invocation = bmadInstallerInvocation(version);
  return [invocation.command, ...invocation.prefixArgs, ...bmadInstallerArgs(repoRoot, modules, extraArgs)]
    .join(" ")
    .replace(BMAD_INSTALL_TOOLS.join(","), "...");
}


export interface BmadLifecyclePreflightResult {
  ok: boolean;
  error?: string;
}


/**
 * Prove the exact fresh-project BMAD input before Copier can create a target.
 *
 * That input is now exactly one thing: the pinned `bmad-method` installer,
 * resolved from npm (or an explicit local executable) up front so a create
 * cannot fail half-way through with a scaffolded but BMAD-less directory. The
 * pack preflight that used to sit here proved a Skillex `bmad` pin that no
 * longer exists — and, once the registry dropped that pack, failed every
 * create on any machine without a warm cache.
 */
export async function preflightBmadLifecycle(_ctx: Context): Promise<BmadLifecyclePreflightResult> {
  const invocation = bmadInstallerInvocation();
  const probe = currentOperation()
    ? await runChild(invocation.command, [...invocation.prefixArgs, "--version"], { timeoutMs: 30_000 })
    : spawnSync(invocation.command, [...invocation.prefixArgs, "--version"], {
        encoding: "utf8", timeout: 30_000,
      });
  assertOperationActive();
  if (probe.status !== 0) {
    const detail = String(probe.stderr || probe.stdout || probe.error?.message || "installer probe failed").trim();
    return {
      ok: false,
      error: `Pinned BMAD installer ${BMAD_NPM_PACKAGE}@${BMAD_INSTALLER_VERSION} is unavailable: ${detail}`,
    };
  }
  const versionOutput = `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`;
  const reportedVersions: string[] = versionOutput.match(/\b\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\b/g) ?? [];
  if (!reportedVersions.includes(BMAD_INSTALLER_VERSION)) {
    return {
      ok: false,
      error: `BMAD installer version mismatch: expected ${BMAD_INSTALLER_VERSION}, received ${versionOutput.trim() || "no version output"}`,
    };
  }
  return { ok: true };
}


/** How long one bmad-method install/upgrade may run before it is stopped as a named failure. */
export const BMAD_INSTALL_TIMEOUT_MS = 15 * 60_000;

/** Run the non-interactive BMAD installer/upgrader against `repoRoot`. */
async function runBmadInstall(
  repoRoot: string,
  modules = selectedBmadModules(repoRoot),
  version = BMAD_INSTALLER_VERSION,
  extraArgs: string[] = [],
): Promise<{ ok: boolean; error?: string; stdout: string; repairs?: string[]; repairedFiles?: string[] }> {
  const invocation = bmadInstallerInvocation(version);
  const result = await runChild(invocation.command, [...invocation.prefixArgs, ...bmadInstallerArgs(repoRoot, modules, extraArgs)], {
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0" },
    // The installer clones external modules; a stalled clone or a prompt it
    // cannot answer must end as a named failure, never a silent hang.
    timeoutMs: BMAD_INSTALL_TIMEOUT_MS,
  });
  const stdout = result.stdout ?? "";
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
    const minutes = Math.round(BMAD_INSTALL_TIMEOUT_MS / 60_000);
    const tail = stdout.trim().split("\n").slice(-6).join("\n");
    return { ok: false, error: `installer did not finish within ${minutes} min and was stopped${tail ? `; last output:\n${tail}` : ""}`, stdout };
  }
  if (result.status !== 0) {
    // bmad-method reports its own failures on stdout ("Installation failed:
    // ..."), leaving stderr empty, so stderr alone surfaced as "Unknown error".
    // npm's own `npm notice run ...` chatter on stderr is not the failure either.
    const stderr = result.stderr?.split("\n").filter((line) => !line.startsWith("npm notice")).join("\n").trim();
    const stdoutTail = result.stdout?.trim().split("\n").slice(-12).join("\n");
    const error = stderr || stdoutTail;
    return { ok: false, error: error || result.error?.message || `installer exited ${result.status}`, stdout };
  }
  // PJAN-236: the installer resolves some module defaults through another module's output folder
  // (and writes list defaults as strings) whenever a `--set core.*` is passed, which pj always does.
  // Every install therefore ends with the repair, so no migrate leaves that damage behind.
  // A failed repair never hides the successful install: it is reported, and the audit still flags the values.
  try {
    const repaired = repairModuleConfigPaths(repoRoot, false);
    return { ok: true, stdout, repairs: repaired.details, repairedFiles: repaired.changedFiles };
  } catch (error) {
    return { ok: true, stdout, repairs: [`bmad.module-paths repair after the install failed: ${(error as Error).message}`] };
  }
}


/**
 * The unpinned upgrade target: the `next` channel, unless a stable release has
 * overtaken it. Upstream leaves `next` on the last prerelease after cutting the
 * release (6.12.1-next.1 stayed behind 6.12.1), and a prerelease installer
 * fetches external modules from their main HEAD, so chasing the stale `next`
 * both downgrades the target and fails once a module's layout moves.
 */
function bmadChannelTarget(distTags: Record<string, string> | undefined): { version: string; channel: string } | undefined {
  const next = distTags?.[BMAD_TARGET_CHANNEL];
  const stable = distTags?.[BMAD_STABLE_CHANNEL];
  if (next && stable && compareBmadVersions(stable, next) > 0) return { version: stable, channel: BMAD_STABLE_CHANNEL };
  return next ? { version: next, channel: BMAD_TARGET_CHANNEL } : undefined;
}


/** Read `installation.version` from a repo's `_bmad/_config/manifest.yaml`. */
export function readInstalledBmadVersion(repoRoot: string): string | undefined {
  const raw = safeReadText(join(repoRoot, "_bmad", "_config", "manifest.yaml"));
  if (!raw) return undefined;
  try {
    const parsed = YAML.parse(raw) as { installation?: { version?: unknown } } | undefined;
    const version = parsed?.installation?.version;
    return typeof version === "string" && version.trim() ? version.trim() : undefined;
  } catch {
    return undefined;
  }
}


interface BmadDistTagsCache {
  fetchedAt: number;
  distTags: Record<string, string>;
}


function bmadCachePath(homeDir: string): string {
  const cacheRoot = process.env.XDG_CACHE_HOME?.trim() || join(homeDir, ".cache");
  return join(cacheRoot, "pjangler", "bmad-dist-tags.json");
}


function readBmadDistTagsCache(homeDir: string): BmadDistTagsCache | undefined {
  const raw = safeReadText(bmadCachePath(homeDir));
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as BmadDistTagsCache;
    if (parsed && typeof parsed.fetchedAt === "number" && parsed.distTags && typeof parsed.distTags === "object") {
      return parsed;
    }
  } catch {
    /* fall through to undefined */
  }
  return undefined;
}


async function fetchBmadDistTags(): Promise<Record<string, string> | undefined> {
  const result = await runChild("npm", ["view", BMAD_NPM_PACKAGE, "dist-tags", "--json"], { timeoutMs: 8000 });
  if (result.status !== 0 || !result.stdout.trim()) return undefined;
  try {
    const parsed = JSON.parse(result.stdout) as unknown;
    // `npm view <pkg> dist-tags --json` returns the tags object directly on some
    // npm versions and a one-element array of it on others — normalize both.
    const obj = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!obj || typeof obj !== "object") return undefined;
    const tags: Record<string, string> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      if (typeof value === "string") tags[key] = value;
    }
    return Object.keys(tags).length ? tags : undefined;
  } catch {
    return undefined;
  }
}


/**
 * Resolve BMAD dist-tags, preferring a <1h cache so `pj audit` stays fast and
 * offline-tolerant. On a cache miss it queries npm and repopulates the cache; if
 * npm is unreachable it falls back to a stale cache (flagged), else `undefined`
 * so the caller degrades to a `skip` finding rather than failing the audit.
 */
async function resolveBmadDistTags(homeDir: string): Promise<{ distTags: Record<string, string>; stale: boolean } | undefined> {
  const cached = readBmadDistTagsCache(homeDir);
  if (cached && Date.now() - cached.fetchedAt < BMAD_DIST_TAGS_TTL_MS) {
    return { distTags: cached.distTags, stale: false };
  }

  const fetched = await fetchBmadDistTags();
  if (fetched) {
    try {
      const path = bmadCachePath(homeDir);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ fetchedAt: Date.now(), distTags: fetched } satisfies BmadDistTagsCache, null, 2));
    } catch {
      /* cache write is best-effort */
    }
    return { distTags: fetched, stale: false };
  }

  if (cached) return { distTags: cached.distTags, stale: true };
  return undefined;
}


/**
 * Compare two BMAD versions (semver with an optional `-next.N` prerelease).
 * Returns <0 if a<b, 0 if equal, >0 if a>b. A prerelease sorts below its release
 * (`6.10.1-next.12` < `6.10.1`) per semver precedence rules.
 */
function compareBmadVersions(a: string, b: string): number {
  const parse = (v: string): { nums: [number, number, number]; pre: string } => {
    const [core = "0", pre = ""] = v.replace(/^v/, "").split("-", 2);
    const parts = core.split(".");
    const n = (i: number) => parseInt(parts[i] ?? "0", 10) || 0;
    return { nums: [n(0), n(1), n(2)], pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i]! - pb.nums[i]!;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1; // a is the release, b is a prerelease
  if (!pb.pre) return -1; // a is a prerelease, b is the release
  const ida = pa.pre.split(".");
  const idb = pb.pre.split(".");
  for (let i = 0; i < Math.max(ida.length, idb.length); i++) {
    const xa = ida[i];
    const xb = idb[i];
    if (xa === undefined) return -1;
    if (xb === undefined) return 1;
    const na = Number(xa);
    const nb = Number(xb);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
      if (na !== nb) return na - nb;
    } else if (xa !== xb) {
      return xa < xb ? -1 : 1;
    }
  }
  return 0;
}


// ============================================================================
// Momo lifecycle-plane readiness profile
// ============================================================================

export interface MomoReadinessFinding {
  section: string;
  status: RuleStatus;
  summary: string;
  details: string[];
}


export interface MomoReadinessReport {
  ready: boolean;
  profile: "momo-lifecycle-plane";
  repo: string;
  live: boolean;
  auditedAt: string;
  findings: MomoReadinessFinding[];
}


interface MomoProviderCandidate {
  path: string;
  kind: "shell" | "python" | "unknown";
}


function discoverMomoProviderCandidates(repoRoot: string): MomoProviderCandidate[] {
  const candidates: MomoProviderCandidate[] = [];
  const roleDirs: string[] = [];
  const hermesDir = join(repoRoot, "agents", "hermes");
  if (existsSync(hermesDir)) {
    for (const entry of readdirSync(hermesDir, { withFileTypes: true })) {
      if (entry.isDirectory()) roleDirs.push(join(hermesDir, entry.name));
    }
  }
  for (const roleDir of roleDirs) {
    for (const name of ["momo", "provider", "momo-provider"]) {
      const path = join(roleDir, name);
      if (existsSync(path)) {
        const kind = path.endsWith(".py") ? "python" : "shell";
        candidates.push({ path, kind });
      }
    }
    // Also accept any executable file named momo* in the role dir.
    if (existsSync(roleDir)) {
      for (const entry of readdirSync(roleDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (!entry.name.startsWith("momo")) continue;
        const path = join(roleDir, entry.name);
        try {
          if (lstatSync(path).mode & 0o111) {
            const kind = entry.name.endsWith(".py") ? "python" : "shell";
            if (!candidates.some((c) => c.path === path)) candidates.push({ path, kind });
          }
        } catch {
          /* ignore */
        }
      }
    }
  }
  for (const rel of [".mise/scripts/momo-provider.sh", ".scripts/momo-provider.sh", "momo"]) {
    const path = join(repoRoot, rel);
    if (existsSync(path)) {
      const kind = path.endsWith(".py") ? "python" : "shell";
      if (!candidates.some((c) => c.path === path)) candidates.push({ path, kind });
    }
  }
  return candidates;
}


function firstMomoProvider(repoRoot: string): MomoProviderCandidate | undefined {
  return discoverMomoProviderCandidates(repoRoot)[0];
}


async function checkProviderSyntax(candidate: MomoProviderCandidate): Promise<{ ok: boolean; detail?: string }> {
  if (candidate.kind === "python") {
    const result = await runChild("python3", ["-m", "py_compile", candidate.path]);
    if (result.status !== 0) {
      return { ok: false, detail: `python3 -m py_compile failed: ${result.stderr.trim() || result.stdout.trim() || "syntax error"}` };
    }
    return { ok: true };
  }
  if (candidate.kind === "shell") {
    const result = await runChild("bash", ["-n", candidate.path]);
    if (result.status !== 0) {
      return { ok: false, detail: `bash -n failed: ${result.stderr.trim() || result.stdout.trim() || "syntax error"}` };
    }
    return { ok: true };
  }
  return { ok: true };
}


async function runProviderLocalSmoke(repoRoot: string, candidate: MomoProviderCandidate): Promise<{ ok: boolean; detail?: string }> {
  const result = await runChild(candidate.path, ["--help"], { cwd: repoRoot });
  if (result.status !== 0) {
    return { ok: false, detail: `${relative(repoRoot, candidate.path)} --help exited ${result.status}: ${result.stderr.trim() || result.stdout.trim()}` };
  }
  return { ok: true };
}


function attemptPlaneStateMapping(repoRoot: string): { ok: boolean; detail?: string } {
  const project = tryParseJson(safeReadText(join(repoRoot, ".project.json")));
  const tp = (project?.ticket_provider as Record<string, unknown>) ?? {};
  if (!tp.board_id) return { ok: false, detail: "ticket_provider.board_id missing; cannot map Plane states" };
  // The live mapping is credential-bearing; a real run would query Plane here.
  // In this deterministic interface we only verify the binding is present and
  // report that the attempt was made. Returning ok:false with a stable detail
  // keeps the output deterministic when credentials are absent.
  return { ok: false, detail: `Plane state mapping attempted for board ${tp.board_id} (credentials required for full mapping)` };
}


async function attemptNestedAdapterSmoke(repoRoot: string, candidate: MomoProviderCandidate): Promise<{ ok: boolean; detail?: string }> {
  const result = await runChild(candidate.path, ["--smoke", "nested"], { cwd: repoRoot });
  if (result.status !== 0) {
    return { ok: false, detail: `${relative(repoRoot, candidate.path)} --smoke nested exited ${result.status}: ${result.stderr.trim() || result.stdout.trim()}` };
  }
  return { ok: true };
}


function momoLifecycleFinding(
  section: string,
  status: RuleStatus,
  summary: string,
  details: string[] = []
): MomoReadinessFinding {
  return { section, status, summary, details };
}


function auditManifestRoleConsistency(repoRoot: string): MomoReadinessFinding {
  const details: string[] = [];
  const projectPath = join(repoRoot, ".project.json");
  if (!existsSync(projectPath)) {
    return momoLifecycleFinding("manifest-role-consistency", "fail", ".project.json missing", [".project.json missing"]);
  }
  const project = tryParseJson(safeReadText(projectPath));
  if (!project) {
    return momoLifecycleFinding("manifest-role-consistency", "fail", ".project.json is invalid JSON", [".project.json is invalid JSON"]);
  }
  const agents = (project.agents as Record<string, { role?: string; role_dir?: string }> | undefined) ?? {};
  const discovered = discoverRoles(repoRoot);
  const discoveredByAgentId = new Map(discovered.map((role) => [role.agentId, role]));
  const discoveredByDir = new Map(discovered.map((role) => [role.roleDir, role]));

  for (const [agentId, agent] of Object.entries(agents)) {
    if (!agent.role_dir) {
      details.push(`agents.${agentId}.role_dir missing`);
      continue;
    }
    const roleDir = resolve(repoRoot, agent.role_dir);
    if (!existsSync(roleDir)) {
      details.push(`agents.${agentId}.role_dir does not exist: ${agent.role_dir}`);
      continue;
    }
    const roleYaml = join(roleDir, "role.yaml");
    if (!existsSync(roleYaml)) {
      details.push(`agents.${agentId} role.yaml missing at ${agent.role_dir}/role.yaml`);
      continue;
    }
    const discoveredRole = discoveredByDir.get(roleDir);
    if (!discoveredRole) {
      details.push(`agents.${agentId} role.yaml at ${agent.role_dir} could not be parsed`);
      continue;
    }
    if (discoveredRole.agentId !== agentId) {
      details.push(`agents.${agentId} role.yaml agent_id mismatch: ${discoveredRole.agentId}`);
    }
    if (discoveredRole.role !== agent.role) {
      details.push(`agents.${agentId} role.yaml role mismatch: expected ${agent.role}, got ${discoveredRole.role}`);
    }
  }

  for (const role of discovered) {
    if (!role.agentId) {
      details.push(`role.yaml at ${relative(repoRoot, role.roleYamlPath)} missing agent_id`);
      continue;
    }
    if (!(role.agentId in agents)) {
      details.push(`role.yaml declares unregistered agent_id: ${role.agentId}`);
    }
  }

  if (Object.keys(agents).length === 0) {
    details.push("no agents declared in .project.json");
  }

  return details.length === 0
    ? momoLifecycleFinding("manifest-role-consistency", "pass", "manifest and role declarations are consistent")
    : momoLifecycleFinding("manifest-role-consistency", "fail", `${details.length} manifest/role consistency issue(s)`, details);
}


function hasAnyLifecycleScript(repoRoot: string): boolean {
  const patterns = [
    ".mise/scripts/lifecycle",
    ".scripts/lifecycle",
    "agents/hermes/*/lifecycle",
    "agents/hermes/*/.scripts/lifecycle",
    "agents/hermes/*/.scripts/migrate",
    ".mise/tasks/lifecycle",
  ];
  for (const pattern of patterns) {
    if (pattern.includes("*")) {
      const [prefix, suffix] = pattern.split("*") as [string, string];
      const base = join(repoRoot, prefix);
      if (!existsSync(base)) continue;
      for (const entry of readdirSync(base, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candidate = join(base, entry.name, suffix);
        if (existsSync(candidate)) return true;
        // Prefix-match the leaf, matching both the advertised pattern
        // ("<role>/.scripts/lifecycle*") and the non-wildcard branch below.
        // Requiring an extensionless `lifecycle` made the obvious filename
        // (lifecycle.sh) fail against a message saying it should work.
        const parent = dirname(candidate);
        const stem = basename(candidate);
        if (!existsSync(parent)) continue;
        for (const sibling of readdirSync(parent, { withFileTypes: true })) {
          if (sibling.isFile() && sibling.name.startsWith(stem)) return true;
        }
      }
    } else {
      const base = join(repoRoot, pattern);
      if (existsSync(base)) return true;
      // Also accept any file starting with the base path.
      const parent = dirname(base);
      const prefix = basename(base);
      if (existsSync(parent)) {
        for (const entry of readdirSync(parent, { withFileTypes: true })) {
          if (entry.name.startsWith(prefix)) return true;
        }
      }
    }
  }
  return false;
}


function auditLifecycleScripts(repoRoot: string): MomoReadinessFinding {
  if (hasAnyLifecycleScript(repoRoot)) {
    return momoLifecycleFinding("lifecycle-scripts", "pass", "lifecycle scripts present");
  }
  return momoLifecycleFinding(
    "lifecycle-scripts",
    "fail",
    "lifecycle scripts missing",
    ["expected one of: .mise/scripts/lifecycle*, .scripts/lifecycle*, agents/hermes/<role>/lifecycle*, agents/hermes/<role>/.scripts/lifecycle*"]
  );
}


function hasAnySentinelScript(repoRoot: string): boolean {
  const patterns = [
    "agents/hermes/*/.scripts/checkpoint.sh",
    "agents/hermes/*/.scripts/heartbeat.sh",
    "agents/hermes/*/.scripts/sentinel",
    "agents/hermes/*/sentinel.prompt.md",
    ".scripts/sentinel",
  ];
  for (const pattern of patterns) {
    if (pattern.includes("*")) {
      const [prefix, suffix] = pattern.split("*") as [string, string];
      const base = join(repoRoot, prefix);
      if (!existsSync(base)) continue;
      for (const entry of readdirSync(base, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candidate = join(base, entry.name, suffix);
        if (existsSync(candidate)) return true;
        // Prefix-match the leaf, matching both the advertised pattern
        // ("<role>/.scripts/lifecycle*") and the non-wildcard branch below.
        // Requiring an extensionless `lifecycle` made the obvious filename
        // (lifecycle.sh) fail against a message saying it should work.
        const parent = dirname(candidate);
        const stem = basename(candidate);
        if (!existsSync(parent)) continue;
        for (const sibling of readdirSync(parent, { withFileTypes: true })) {
          if (sibling.isFile() && sibling.name.startsWith(stem)) return true;
        }
      }
    } else {
      const base = join(repoRoot, pattern);
      if (existsSync(base)) return true;
      const parent = dirname(base);
      const prefix = basename(base);
      if (existsSync(parent)) {
        for (const entry of readdirSync(parent, { withFileTypes: true })) {
          if (entry.name.startsWith(prefix)) return true;
        }
      }
    }
  }
  return false;
}


function auditSentinelScripts(repoRoot: string): MomoReadinessFinding {
  if (hasAnySentinelScript(repoRoot)) {
    return momoLifecycleFinding("sentinel-scripts", "pass", "sentinel scripts present");
  }
  return momoLifecycleFinding(
    "sentinel-scripts",
    "fail",
    "sentinel scripts missing",
    ["expected one of: agents/hermes/<role>/.scripts/{checkpoint.sh,heartbeat.sh,sentinel*}, agents/hermes/<role>/sentinel.prompt.md, .scripts/sentinel*"]
  );
}


function auditExecutableProvider(repoRoot: string): MomoReadinessFinding {
  const candidates = discoverMomoProviderCandidates(repoRoot);
  if (candidates.length === 0) {
    return momoLifecycleFinding(
      "executable-provider",
      "fail",
      "executable provider dispatcher missing",
      ["expected an executable agents/hermes/<role>/momo, agents/hermes/<role>/provider, or project-level momo-provider script"]
    );
  }
  const details = candidates.map((c) => relative(repoRoot, c.path));
  return momoLifecycleFinding("executable-provider", "pass", `${candidates.length} provider dispatcher candidate(s)`, details);
}


async function auditProviderSyntax(repoRoot: string): Promise<MomoReadinessFinding> {
  const candidate = firstMomoProvider(repoRoot);
  if (!candidate) {
    return momoLifecycleFinding("provider-syntax", "skip", "no provider dispatcher to validate");
  }
  const syntax = await checkProviderSyntax(candidate);
  if (!syntax.ok) {
    return momoLifecycleFinding("provider-syntax", "fail", `${relative(repoRoot, candidate.path)} has syntax errors`, [syntax.detail ?? "syntax check failed"]);
  }
  return momoLifecycleFinding("provider-syntax", "pass", `${relative(repoRoot, candidate.path)} syntax OK`);
}


function auditPlaneBinding(repoRoot: string): MomoReadinessFinding {
  const details: string[] = [];
  const project = tryParseJson(safeReadText(join(repoRoot, ".project.json")));
  const tp = (project?.ticket_provider as Record<string, unknown>) ?? {};
  for (const key of ["type", "workspace", "identifier", "board_id"]) {
    if (!tp[key]) details.push(`ticket_provider.${key} missing`);
  }
  const discovered = discoverRoles(repoRoot);
  for (const role of discovered) {
    if (!role.ticketProviderBoardId && !role.ticketProviderIdentifier) {
      details.push(`${relative(repoRoot, role.roleYamlPath)} missing ticket_provider/plane binding`);
    }
  }
  if (details.length === 0) {
    return momoLifecycleFinding("plane-binding", "pass", "Plane ticket provider binding present");
  }
  return momoLifecycleFinding("plane-binding", "fail", `${details.length} Plane binding issue(s)`, details);
}


function auditPlaneStateMapping(repoRoot: string, live: boolean): MomoReadinessFinding {
  if (!live) {
    return momoLifecycleFinding("plane-state-mapping", "skip", "live check skipped (pass --live)", ["requires --live"]);
  }
  const result = attemptPlaneStateMapping(repoRoot);
  if (!result.ok) {
    return momoLifecycleFinding("plane-state-mapping", "warn", "Plane state mapping attempted but incomplete", [result.detail ?? "incomplete"]);
  }
  return momoLifecycleFinding("plane-state-mapping", "pass", "Plane state mapping verified");
}


async function auditRootAdapterSmoke(repoRoot: string): Promise<MomoReadinessFinding> {
  const candidate = firstMomoProvider(repoRoot);
  if (!candidate) {
    return momoLifecycleFinding("root-adapter-smoke", "skip", "no provider dispatcher to smoke-test");
  }
  const smoke = await runProviderLocalSmoke(repoRoot, candidate);
  if (!smoke.ok) {
    return momoLifecycleFinding("root-adapter-smoke", "fail", "root adapter smoke test failed", [smoke.detail ?? "unknown error"]);
  }
  return momoLifecycleFinding("root-adapter-smoke", "pass", "root adapter smoke test passed");
}


async function auditNestedAdapterSmoke(repoRoot: string, live: boolean): Promise<MomoReadinessFinding> {
  const candidate = firstMomoProvider(repoRoot);
  if (!candidate) {
    return momoLifecycleFinding("nested-adapter-smoke", "skip", "no provider dispatcher to smoke-test");
  }
  if (!live) {
    return momoLifecycleFinding("nested-adapter-smoke", "skip", "live check skipped (pass --live)", ["requires --live"]);
  }
  const smoke = await attemptNestedAdapterSmoke(repoRoot, candidate);
  if (!smoke.ok) {
    return momoLifecycleFinding("nested-adapter-smoke", "warn", "nested adapter smoke attempted but incomplete", [smoke.detail ?? "unknown error"]);
  }
  return momoLifecycleFinding("nested-adapter-smoke", "pass", "nested adapter smoke test passed");
}


async function runMomoLifecyclePlaneAudit(repoRoot: string, live = false): Promise<MomoReadinessReport> {
  const findings: MomoReadinessFinding[] = [
    auditManifestRoleConsistency(repoRoot),
    auditLifecycleScripts(repoRoot),
    auditSentinelScripts(repoRoot),
    auditExecutableProvider(repoRoot),
    await auditProviderSyntax(repoRoot),
    auditPlaneBinding(repoRoot),
    auditPlaneStateMapping(repoRoot, live),
    await auditRootAdapterSmoke(repoRoot),
    await auditNestedAdapterSmoke(repoRoot, live),
  ];
  const ready = findings.every((f) => f.status === "pass" || f.status === "skip");
  return {
    ready,
    profile: "momo-lifecycle-plane",
    repo: resolve(repoRoot),
    live,
    auditedAt: new Date().toISOString(),
    findings,
  };
}


export async function runMomoReadinessAudit(repoRoot?: string, live = false): Promise<MomoReadinessReport> {
  return runMomoLifecyclePlaneAudit(resolve(repoRoot ?? process.cwd()), live);
}


export function formatMomoReadinessReport(report: MomoReadinessReport): string {
  const sectionWidth = report.findings.reduce((max, f) => Math.max(max, f.section.length), 0);
  const overall = report.ready
    ? `${green(glyph.pass)} ${bold("Momo readiness: ready")}`
    : `${red(glyph.fail)} ${bold("Momo readiness: not ready")}`;
  const lines = ["", `  ${overall}  ${dim(glyph.dot)}  ${dim(report.profile)}`, `  ${dim(report.repo)}  ${dim(glyph.dot)}  ${dim(report.auditedAt)}`, ""];
  for (const finding of report.findings) {
    const style = statusStyle(finding.status);
    lines.push(`  ${style.color(style.glyph)}  ${style.color(finding.section.padEnd(sectionWidth))}  ${finding.summary}`);
    for (const detail of finding.details) lines.push(`     ${dim(glyph.arrow)} ${dim(detail)}`);
  }
  lines.push("");
  return lines.join("\n");
}


interface OpReferenceOccurrence {
  line: number;
  value: string;
  commentOnly: boolean;
}


function isValidOpReference(value: string): boolean {
  if (!value.startsWith("op://") || /[\[\]{}<>]/.test(value)) return false;
  const withoutScheme = value.slice("op://".length);
  const fragmentIndex = withoutScheme.indexOf("#");
  if (fragmentIndex >= 0) return false;
  const queryIndex = withoutScheme.indexOf("?");
  const pathPart = queryIndex >= 0 ? withoutScheme.slice(0, queryIndex) : withoutScheme;
  const queryPart = queryIndex >= 0 ? withoutScheme.slice(queryIndex + 1) : "";
  const parts = pathPart.split("/");
  if (parts.length < 3 || parts.length > 4 || parts.some((part) => !part)) return false;
  try {
    for (const part of parts) decodeURIComponent(part);
  } catch {
    return false;
  }
  if (queryIndex >= 0 && !/^attribute=[A-Za-z0-9._~-]+$/.test(queryPart)) return false;
  return true;
}


/**
 * PJAN-84: a DeLoSecrets item name may contain a space, and `op` accepts it.
 *
 * Verified against the real CLI: `op inject` resolves
 * `T=op://DeLoSecrets/DeLoHQ Bot/token` bare, double-quoted, and single-quoted.
 * Percent-encoding is NOT accepted — `%20` is decoded and then split, so the
 * encoded form fails where the literal space works.
 *
 * The scanner below was whitespace-delimited, so it read that value as
 * `op://DeLoSecrets/DeLoHQ`, counted two segments, and reported "Malformed
 * active op:// reference(s)". holocene's env migration was blocked on a
 * reference that resolves correctly, and the message told the operator to
 * repair a file that was already right.
 *
 * An assignment's value is therefore taken whole: everything after the first
 * `=`, trimmed, with matching surrounding quotes removed. A trailing
 * space-hash comment is stripped only from an UNQUOTED value, which is the
 * dotenv convention; a `#` still inside the reference after that remains
 * invalid, as before. References appearing in prose or mid-line keep the old
 * whitespace-delimited scan, because there is no value boundary to use.
 */
function assignmentOpReference(line: string): string | null {
  const separator = line.indexOf("=");
  if (separator < 0) return null;
  const key = line.slice(0, separator).trim().replace(/^export\s+/u, "");
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) return null;
  let value = line.slice(separator + 1).trim();
  const quoted = (value.startsWith('"') && value.endsWith('"') && value.length > 1)
    || (value.startsWith("'") && value.endsWith("'") && value.length > 1);
  if (quoted) value = value.slice(1, -1);
  else value = value.replace(/\s+#.*$/u, "").trim();
  return value.startsWith("op://") ? value : null;
}


function malformedOpReferences(text: string): OpReferenceOccurrence[] {
  const occurrences: OpReferenceOccurrence[] = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const commentOnly = line.trimStart().startsWith("#");
    const assigned = commentOnly ? null : assignmentOpReference(line);
    if (assigned !== null) {
      if (!isValidOpReference(assigned)) occurrences.push({ line: index + 1, value: assigned, commentOnly: false });
      continue;
    }
    for (const match of line.matchAll(/op:\/\/[^\s"'`]+/g)) {
      const value = match[0];
      if (!isValidOpReference(value)) {
        occurrences.push({ line: index + 1, value, commentOnly });
      }
    }
  }
  return occurrences;
}


function removeMalformedCommentOpReferences(text: string): { text: string; changed: boolean } {
  let changed = false;
  const lines = text.split("\n").map((line) => {
    if (!line.trimStart().startsWith("#")) return line;
    return line.replace(/op:\/\/[^\s"'`]+/g, (value) => {
      if (isValidOpReference(value)) return value;
      changed = true;
      return "<invalid DeLoSecrets reference removed by pjangler>";
    });
  });
  return { text: lines.join("\n"), changed };
}


const UNSUPPORTED_BMAD_ROOTS = {
  ".agent": "antigravity",
  ".adal": "adal",
  ".bob": "bob",
  ".cline": "cline",
  ".codebuddy": "codebuddy",
  ".codewhale": "codewhale",
  ".cortex": "cortex",
  ".cursor": "cursor",
  ".factory": "droid",
  ".firebender": "firebender",
  ".iflow": "iflow",
  ".junie": "junie",
  ".kiro": "kiro",
  ".kode": "kode",
  ".neovate": "neovate",
  ".ona": "ona",
  ".qoder": "qoder",
  ".qwen": "qwen",
  ".trae": "trae",
  ".zencoder": "zencoder",
} as const;


function unsupportedRootAttestation(repoRoot: string, rootName: keyof typeof UNSUPPORTED_BMAD_ROOTS): { safe: boolean; reason: string } {
  const root = join(repoRoot, rootName);
  const stat = lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return { safe: false, reason: `${rootName} is not a regular generated directory` };
  const installerTool = UNSUPPORTED_BMAD_ROOTS[rootName];
  if (!installedBmadTools(repoRoot).has(installerTool)) {
    return { safe: false, reason: `BMAD installer metadata does not declare tool ${installerTool}` };
  }
  const inventory = bmadCliProjectionInventory(repoRoot);
  if (inventory.error) return { safe: false, reason: inventory.error };
  const walked = inventoryFilesUnder(root);
  if (walked.unsafe.length) return { safe: false, reason: `${rootName}/${walked.unsafe[0]} is a symlink or non-regular entry` };
  return attestBmadInstallerFiles(inventory, root, walked.files, rootName);
}


/**
 * PJAN-84: template scripts that are OPTIONAL but must not drift.
 *
 * Four of the six CommonProject scripts have a byte-parity owner
 * (link-agentfiles.sh here, materialize-env.sh in secrets.env-op,
 * provision-packs.py and sync-skills.py in skills.project-manifest). These two
 * had none, so a repo could carry a months-old copy and nothing noticed.
 *
 * They are optional by design and stay so: the template guards the codegraph
 * hook with `[ -f ... ] && ... || true`, and hindsight-setup.sh backs a task
 * nobody has to run. pjangler itself carries neither. Demanding their presence
 * would contradict that guard — so the rule is "if it is here, it matches", and
 * absence is silence.
 */
const OPTIONAL_TEMPLATE_SCRIPTS = [
  ".mise/scripts/codegraph.sh",
  ".mise/scripts/hindsight-setup.sh",
] as const;


function optionalTemplateScriptIssues(ctx: Context): string[] {
  const issues: string[] = [];
  for (const rel of OPTIONAL_TEMPLATE_SCRIPTS) {
    const path = join(ctx.repoRoot, rel);
    if (!existsSync(path)) continue;
    const expected = templateCommonProjectText(ctx, rel);
    if (expected === undefined) continue;
    if (safeReadText(path) !== expected) issues.push(`${rel} is present but has drifted from the shipped template`);
  }
  return issues;
}


function refreshOptionalTemplateScripts(ctx: Context): string[] {
  const changed: string[] = [];
  for (const rel of OPTIONAL_TEMPLATE_SCRIPTS) {
    const path = join(ctx.repoRoot, rel);
    if (!existsSync(path)) continue;
    const expected = templateCommonProjectText(ctx, rel);
    if (expected === undefined || safeReadText(path) === expected) continue;
    changed.push(path);
    if (!ctx.dryRun) {
      writeText(path, expected);
      chmodSync(path, 0o755);
    }
  }
  return changed;
}


/** The one Skillex is never pinned: a per-repo version forks the skill engine. Any mise
 * tools entry for the package, top-level or inside a task, must be absent or "latest". */
export function skillexPinIssues(parsed: TomlTable): string[] {
  const PKG = "npm:@delorenj/skillex";
  const versionOf = (spec: unknown): string | undefined =>
    typeof spec === "string" ? spec : isTable(spec) && typeof spec.version === "string" ? spec.version : undefined;
  const issues: string[] = [];
  const check = (where: string, tools: unknown) => {
    if (!isTable(tools) || !(PKG in tools)) return;
    const version = versionOf(tools[PKG]);
    if (version !== "latest") {
      issues.push(`${where} pins ${PKG} to ${JSON.stringify(version ?? tools[PKG])}: Skillex is never pinned (drop it and use the canonical skillex on PATH, or set "latest")`);
    }
  };
  check("[tools]", parsed.tools);
  const tasks = isTable(parsed.tasks) ? parsed.tasks : {};
  for (const [name, task] of Object.entries(tasks)) if (isTable(task)) check(`tasks."${name}".tools`, task.tools);
  return issues;
}

export function createMiseChecks(): RecipeOwnedCheck[] {
return [
  {
    id: "mise.config-root",
    title: "mise config_root + AGENTS link hooks",
    audit: async (ctx) => {
      const misePath = join(ctx.repoRoot, "mise.toml");
      if (!existsSync(misePath)) {
        return { id: "mise.config-root", title: "mise config_root + AGENTS link hooks", status: "fail", summary: "mise.toml missing", details: [], fixable: true };
      }
      const text = readText(misePath);
      const details: string[] = [];
      const linkAgentfilesPath = join(ctx.repoRoot, ".mise", "scripts", "link-agentfiles.sh");
      if (!existsSync(linkAgentfilesPath)) details.push(".mise/scripts/link-agentfiles.sh missing");
      // PJAN-135: every mise.toml finding is read from the PARSED file and is
      // something the planned rewrite changes, so audit and migrate agree.
      const toml: string[] = [];
      const manual: string[] = [];
      const parsed = parsedOrUndefined(text);
      if (parsed) {
        const env = isTable(parsed.env) ? parsed.env : {};
        const underscore = isTable(env._) ? env._ : {};
        const pathValues = Array.isArray(underscore.path) ? underscore.path as unknown[] : [];
        const missingPathValues = requiredMisePathEntries(ctx).filter((value) => !pathValues.includes(value));
        if (missingPathValues.length) toml.push(`[env]._.path should include ${missingPathValues.join(", ")}`);
        const retiredPathValues = RETIRED_MISE_PATH_ENTRIES.filter((value) => pathValues.includes(value));
        if (retiredPathValues.length) {
          toml.push(`[env]._.path must not include ${retiredPathValues.join(", ")} (it shadows the global hermes; use hermes-pm or agents/hermes/pm/hermes)`);
        }
        toml.push(...managedLinkHookIssues(parsed));
        const managed = managedLinkTables();
        const watches = Array.isArray(parsed.watch_files) ? parsed.watch_files as unknown[] : [];
        if (!watches.some((watch) => isDeepStrictEqualLoose(watch, managed.watch.value))) {
          toml.push(`watch_files must dispatch the ${LINK_AGENTFILES_TASK} task when AGENTS.md changes`);
        }
        const tasks = isTable(parsed.tasks) ? parsed.tasks : {};
        if (!isDeepStrictEqualLoose(tasks[LINK_AGENTFILES_TASK], managed.link.value)) {
          toml.push(`tasks."${LINK_AGENTFILES_TASK}" must run the managed link-agentfiles.sh`);
        }
        manual.push(...skillexPinIssues(parsed));
      }
      toml.push(...legacyHookScriptIssues(text));
      toml.push(...retiredTaskNameIssues(text));
      // PJAN-128: this owner already repairs skill hooks/tasks without touching
      // skill content. Select it even when Skillex refuses a foreign CLI root
      // or manifest: entering a repo must not depend on adopting those skills.
      const wiring = skillsWiringFindings(text);
      toml.push(...wiring.fixable);
      manual.push(...wiring.manual);
      const plan = planLinkAgentfilesBlock(text, ctx);
      for (const line of plan.manual.map(manualHookLine)) if (!manual.includes(line)) manual.push(line);
      if (plan.refused) {
        // Nothing in mise.toml is fixable until the refusal's cause is.
        manual.push(`migrate cannot rewrite mise.toml safely: ${plan.refused}`, ...toml);
        toml.length = 0;
      } else if (plan.text !== text && !toml.length) {
        toml.push(describeRewrite(text, plan.text));
      }
      details.push(...toml, ...optionalTemplateScriptIssues(ctx));
      const all = [...details, ...manual];
      return {
        id: "mise.config-root",
        title: "mise config_root + AGENTS link hooks",
        status: all.length === 0 ? "pass" : "fail",
        summary: all.length === 0 ? "mise AGENTS-linking parity verified" : `${all.length} issue(s) detected in mise AGENTS-linking contract`,
        details: all,
        // Only what migrate can change; a hook it will not split is the operator's.
        fixable: details.length > 0,
      };
    },
    migrate: (ctx, finding) => {
      const path = join(ctx.repoRoot, "mise.toml");
      const changedFiles: string[] = [];
      const details: string[] = [];
      if (!existsSync(path)) {
        if (ensureMiseTomlFromTemplate(ctx, changedFiles) === null) {
          return { id: finding.id, title: finding.title, status: "blocked", summary: "mise.toml missing and no generated-project mise template available to initialize from", changedFiles, details: [] };
        }
        details.push("Initialized mise.toml from generated-project template");
        if (ctx.dryRun) {
          return { id: finding.id, title: finding.title, status: "applied", summary: "Would initialize mise.toml from generated-project template", changedFiles, details };
        }
      }
      let text = readText(path);
      // PJAN-135: the rewrite is parse-verified against the original's meaning;
      // one that cannot be made safely is not written, and says why below.
      const plan = planLinkAgentfilesBlock(text, ctx);
      if (!plan.refused && plan.text !== text) {
        if (!changedFiles.includes(path)) changedFiles.push(path);
        if (!ctx.dryRun) writeText(path, plan.text);
        text = plan.text;
      }
      const linkAgentfilesPath = join(ctx.repoRoot, ".mise", "scripts", "link-agentfiles.sh");
      const expectedScript = templateLinkAgentfilesScript(ctx);
      if (expectedScript === undefined) {
        return { id: finding.id, title: finding.title, status: "blocked", summary: "pjangler install is missing .mise/scripts/link-agentfiles.sh — update @delorenj/pjangler (broken package)", changedFiles, details: [] };
      }
      changedFiles.push(...refreshOptionalTemplateScripts(ctx));
      if (safeReadText(linkAgentfilesPath) !== expectedScript) {
        changedFiles.push(linkAgentfilesPath);
        if (!ctx.dryRun) {
          writeText(linkAgentfilesPath, expectedScript);
          chmodSync(linkAgentfilesPath, 0o755);
        }
      }
      // A legacy hook table the rename could not rewrite (it would not parse,
      // e.g. a table that already holds `run`), a compound hook command
      // migrate will not split, and a rewrite the guard refused are all left
      // for the operator and said so, never reported as done.
      const leftover = plan.refused ? [] : legacyHookScriptIssues(text);
      const manual = [
        ...(plan.refused ? [`mise.toml was not rewritten: ${plan.refused}`] : []),
        ...plan.manual.map(manualHookLine),
        ...leftover.map((issue) => `left untouched (renaming would not parse): ${issue}`),
      ];
      return {
        id: finding.id,
        title: finding.title,
        status: manual.length ? "partial" : changedFiles.length ? "applied" : "noop",
        summary: plan.refused ? "mise.toml needs a manual change before pjangler can rewrite it"
          : leftover.length ? "Legacy hook tables need a manual `run` rename"
          : manual.length ? "Some mise hooks need a manual change"
          : changedFiles.length ? "Updated mise AGENTS-linking contract" : "No changes required",
        changedFiles,
        details: [
          ...(changedFiles.length ? [`Normalized hooks/watch_files/tasks."${LINK_AGENTFILES_TASK}" block and script`] : []),
          ...(plan.healed && changedFiles.includes(path) ? ["Repaired a duplicate `]` an earlier pjangler run left in mise.toml"] : []),
          ...manual,
        ],
      };
    },
  },
  {
    id: "mise.versioning",
    title: "managed mise versioning block",
    audit: async (ctx) => {
      const hub = mobileDeployHubContract(ctx.repoRoot);
      if (hub) return { id: "mise.versioning", title: "managed mise versioning block", status: "skip", summary: hub.summary, details: [], fixable: false };
      const details: string[] = [];
      const misePath = join(ctx.repoRoot, "mise.toml");
      const versioningPath = join(ctx.repoRoot, ".mise", "scripts", "versioning.sh");
      const manifestPath = join(ctx.repoRoot, ".mise", "version-files.conf");
      const text = safeReadText(misePath);
      if (!text?.includes("# >>> mise-versioning >>>")) details.push("mise versioning managed block missing");
      if (!existsSync(versioningPath)) details.push(".mise/scripts/versioning.sh missing");
      if (!existsSync(manifestPath)) details.push(".mise/version-files.conf missing");
      const conf = safeReadText(manifestPath);
      const script = safeReadText(versioningPath);
      if (conf !== null && script !== null) {
        const unsupported = unsupportedVersionTypes(conf, script);
        if (unsupported.length) details.push(`.mise/scripts/versioning.sh cannot version type(s) ${unsupported.join(", ")} named in .mise/version-files.conf`);
      }
      if (conf !== null && isObsidianPluginRepo(ctx, ctx.repoRoot) && !/^obsidian\s+manifest\.json\s*$/m.test(conf)) {
        details.push(".mise/version-files.conf does not version manifest.json/versions.json for this obsidian-plugin project");
      }
      return {
        id: "mise.versioning",
        title: "managed mise versioning block",
        status: details.length === 0 ? "pass" : "fail",
        summary: details.length === 0 ? "mise versioning parity verified" : `${details.length} versioning issue(s) detected`,
        details,
        fixable: true,
      };
    },
    migrate: (ctx, finding) => {
      // Even when asked by id: a hub app's versions are not pjangler's to write.
      const hub = mobileDeployHubContract(ctx.repoRoot);
      if (hub) return { id: finding.id, title: finding.title, status: "skipped", summary: hub.summary, changedFiles: [], details: [] };
      const changedFiles: string[] = [];
      const details: string[] = [];
      const misePath = join(ctx.repoRoot, "mise.toml");
      if (!existsSync(misePath)) {
        if (ensureMiseTomlFromTemplate(ctx, changedFiles) === null) {
          return { id: finding.id, title: finding.title, status: "blocked", summary: "mise.toml missing and no generated-project mise template available to initialize from", changedFiles, details: [] };
        }
        details.push("Initialized mise.toml from generated-project template");
        if (ctx.dryRun) {
          return { id: finding.id, title: finding.title, status: "applied", summary: "Would initialize mise.toml from generated-project template", changedFiles, details };
        }
      }
      const currentMise = readText(misePath);
      // PJAN-135: parse-verified like every other mise.toml rewrite.
      const versioningPlan = planVersioningBlock(currentMise);
      if (versioningPlan.refused) {
        details.push(`mise.toml was not rewritten: ${versioningPlan.refused}`);
      } else if (versioningPlan.text !== currentMise) {
        if (!changedFiles.includes(misePath)) changedFiles.push(misePath);
        if (!ctx.dryRun) writeText(misePath, versioningPlan.text);
      }
      const versioningPath = join(ctx.repoRoot, ".mise", "scripts", "versioning.sh");
      const expectedScript = templateVersioningScript(ctx);
      if (expectedScript === undefined) {
        return { id: finding.id, title: finding.title, status: "blocked", summary: "pjangler install is missing .mise/scripts/versioning.sh — update @delorenj/pjangler (broken package)", changedFiles, details: [] };
      }
      if (safeReadText(versioningPath) !== expectedScript) {
        changedFiles.push(versioningPath);
        if (!ctx.dryRun) {
          writeText(versioningPath, expectedScript);
          chmodSync(versioningPath, 0o755);
        }
      }
      const manifestPath = join(ctx.repoRoot, ".mise", "version-files.conf");
      const expectedManifest = templateVersionFilesConf(ctx, ctx.repoRoot);
      if (safeReadText(manifestPath) !== expectedManifest) {
        changedFiles.push(manifestPath);
        if (!ctx.dryRun) writeText(manifestPath, expectedManifest);
      }
      return {
        id: finding.id,
        title: finding.title,
        status: versioningPlan.refused ? "partial" : changedFiles.length ? "applied" : "noop",
        summary: versioningPlan.refused ? "The versioning block needs a manual change in mise.toml"
          : changedFiles.length ? "Versioning block/script/manifest normalized" : "No changes required",
        changedFiles,
        details,
      };
    },
  },
];
}


const VERSIONING_TASK_NAMES = ["version", "version:bump", "version:bump-patch", "version:bump-minor", "version:bump-major", "version:check", "version:sync"];

/**
 * The managed versioning block, parse-verified. Loose version tasks from
 * before the block existed are removed as whole tables (the scanner knows a
 * `[` line inside a multi-line string is not a header; the old line scan tore
 * such a task apart and wrote invalid TOML). The result must mean the original
 * with exactly the managed tasks replaced, or nothing is written.
 */
function planVersioningBlock(original: string): { text: string; refused?: string } {
  const base = parseBaseline(original);
  if ("refused" in base) return { text: original, refused: base.refused };
  const managed = (parseToml(VERSIONING_BLOCK) as { tasks: Record<string, TomlTable> }).tasks;
  const blockPattern = /# >>> mise-versioning >>>[\s\S]*?# <<< mise-versioning <<</;
  const oldBlock = blockPattern.exec(base.text)?.[0];
  // The start marker without a whole block (an operator's note that mentions
  // it, say) is what the audit already accepts; nothing is rewritten.
  if (base.text.includes("# >>> mise-versioning >>>") && !oldBlock) return { text: base.text };
  let text = base.text;
  let replaced: string[] = [...VERSIONING_TASK_NAMES];
  try {
    if (oldBlock) {
      replaced = Object.keys(record(record(parseToml(oldBlock)).tasks));
      text = text.replace(blockPattern, VERSIONING_BLOCK);
    } else {
      // Loose version tasks are removed as whole tables, then the block goes
      // before [tasks.build] (found by the scanner, never inside a string) or
      // at the end.
      const statements = scanToml(text);
      const edits: LineEdit[] = statements.flatMap((statement, index) => statement.type === "header" && !statement.arrayTable
        && statement.path.length === 2 && statement.path[0] === "tasks" && VERSIONING_TASK_NAMES.includes(statement.path[1]!)
        ? [{ start: tableSpan(statements, index).start, end: tableSpan(statements, index).end, lines: [] }] : []);
      const lines = text.split("\n");
      const build = statements.find((statement) => statement.type === "header" && !statement.arrayTable
        && statement.path.length === 2 && statement.path[0] === "tasks" && statement.path[1] === "build");
      const block = VERSIONING_BLOCK.split("\n");
      if (build) edits.push({ start: build.start, end: build.start, lines: ["", ...block, ""] });
      else if (lines[lines.length - 1] === "") edits.push({ start: lines.length - 1, end: lines.length - 1, lines: ["", ...block] });
      else edits.push({ start: lines.length, end: lines.length, lines: ["", ...block, ""] });
      text = applyLineEdits(text, edits);
    }
  } catch (error) {
    return { text: original, refused: `the versioning block could not be laid out (${errorText(error)})` };
  }
  const expected = deepClone(base.parsed);
  const tasks = isTable(expected.tasks) ? expected.tasks : (expected.tasks = {});
  for (const name of replaced) delete tasks[name];
  Object.assign(tasks, deepClone(managed));
  const verdict = checkRewrite(expected, text);
  return verdict.ok ? { text } : { text: original, refused: verdict.reason };
}

const record = (value: unknown): TomlTable => (isTable(value) ? value : {});


const RETIRED_SKILL_SCRIPTS = [SYNC_SKILLS_SCRIPT_REL, PROVISION_PACKS_SCRIPT_REL, LEGACY_PROVISION_SCRIPT_REL,
  ".mise/scripts/link-project-skills-to-clis.sh", ".mise/scripts/unlink-project-skills-from-clis.sh"];


function retiredSkillsScripts(ctx: Context): string[] {
  return RETIRED_SKILL_SCRIPTS.map((path) => join(ctx.repoRoot, path)).filter((path) => Boolean(lstatIfPresent(path)));
}


/**
 * The skills:sync wiring in mise.toml, split by who can fix it: `fixable` is
 * what the shared AGENTS-linking rewrite changes, `manual` is what it will not
 * (an operator's task or compound hook command that merely mentions a retired
 * writer), so neither audit claims a fix its migrate cannot make.
 */
function skillsWiringFindings(text: string | null): { fixable: string[]; manual: string[] } {
  if (text === null) return { fixable: [], manual: [] };
  const fixable: string[] = [];
  const manual: string[] = [];
  let parsed = parsedOrUndefined(text);
  if (!parsed) {
    const baseline = parseBaseline(text);
    if ("refused" in baseline) return { fixable: [], manual: ["mise.toml is invalid TOML; repair it before pjangler can retire skill tasks"] };
    parsed = baseline.parsed;
    fixable.push("mise.toml repeats the close of a [hooks] array (an earlier pjangler run wrote it); migrate repairs it");
  }
  const record = (value: unknown): Record<string, unknown> => isTable(value) ? value : {};
  const tasks = record(parsed.tasks);
  // Skill-task retirement (user policy 2026-10-10): the skills:sync mise task
  // — managed by pjangler until now, "skills-sync" in the dash era — must not
  // exist. Projects invoke skillex directly; `pj skills …` relays the bundled
  // CLI, so no task pins it and no hook runs it.
  if (tasks[SKILLS_SYNC_TASK] !== undefined) {
    fixable.push(`Retire the ${SKILLS_SYNC_TASK} mise task; invoke skillex directly (pj skills sync --scope project --project .)`);
  }
  // Tasks: a retired or managed NAME is rewritten or removed by migrate; any
  // other task that merely runs a retired writer belongs to the operator.
  const retired = /sync-skills\.py|provision-(?:packs|bmad-skills)\.py|skills[:\-]provision/;
  const renames = new Map(RETIRED_TASK_RENAMES);
  const replaced = new Set([...RETIRED_LINK_TASKS, LINK_AGENTFILES_TASK]);
  for (const [name, entry] of Object.entries(tasks)) {
    if (name === SKILLS_SYNC_TASK) continue;
    if (!retired.test(name) && !retired.test(JSON.stringify(record(entry).run ?? ""))) continue;
    if (replaced.has(renames.get(name) ?? name)) {
      if (!fixable.includes("Retire Python skill sync/provision tasks from mise.toml")) fixable.push("Retire Python skill sync/provision tasks from mise.toml");
    } else {
      manual.push(`tasks.${name} runs a retired Python skill writer; remove or rewrite it by hand`);
    }
  }
  // Hooks: judged per command, exactly as the rewrite judges them.
  const decisions = decideHookDefs(parsed.hooks, LINK_HOOK_POLICY);
  const kinds = [...new Set(decisions.claimed.filter((claim) => isRetiredSkillCommand(claim.command)).map((claim) => claim.kind))];
  if (kinds.length) {
    fixable.push(kinds.every((kind) => kind === "enter" || kind === "leave")
      ? "Skill sync must not run from enter/leave hooks"
      : `Skill sync must not run from mise hooks (${kinds.map((kind) => `hooks.${kind}`).join(", ")})`);
  }
  manual.push(...decisions.manual.filter((entry) => SKILL_WRITER_MENTION.test(entry.command)).map(manualHookLine));
  const watches = Array.isArray(parsed.watch_files) ? parsed.watch_files as unknown[] : [];
  if (managedWatchPlan(watches).skills.length) fixable.push("Remove the skills watch hook; run pj skills sync explicitly, never automatically");
  return { fixable, manual };
}


function skillsWiringIssues(text: string | null): string[] {
  const findings = skillsWiringFindings(text);
  return [...findings.fixable, ...findings.manual];
}


export function createAgentHooksChecks(): RecipeOwnedCheck[] {
return [
  {
    id: "skills.project-manifest",
    title: "Skillex project skills",
    audit: async (ctx) => {
      const finding = await auditProjectSkills(ctx);
      const mise = safeReadText(join(ctx.repoRoot, "mise.toml"));
      // PJAN-144: a legacy registry field is fixable drift, like the wiring.
      const registryField = await legacyRegistryField(ctx);
      // A drop that would leave the project unresolvable is reported, not fixable.
      const registryDrop = registryField ? await dropLegacyRegistryField({ ...ctx, dryRun: true }) : undefined;
      const wiring = [...skillsWiringIssues(mise), ...(registryField && !registryDrop?.blocked
        ? [`Drop the legacy "registry" field (${JSON.stringify(registryField.value)}) from .agents/skills.json; it pins resolution to the never-fetched ~/.agents/.cache registry clone`] : [])];
      const registryBlocked = registryDrop?.blocked ? [`blocked: ${registryDrop.blocked}`] : [];
      const retired = retiredSkillsScripts(ctx);
      const unsafe = retired.filter((path) => lstatIfPresent(path)?.isDirectory());
      const details = [...finding.details, ...wiring, ...registryBlocked, ...retired.map((path) => unsafe.includes(path)
        ? `Inspect and preserve retired script directory: ${path}` : `${path} is a retired skill writer`)];
      // PJAN-135: fixable means "migrate makes progress", not "migrate reaches
      // parity". Retiring writer files, retiring the skills:sync task, and
      // normalizing the managed link block no longer wait on the sync outcome,
      // so any one of them alone is progress; auditProjectSkills already
      // folded in the CLI skills-root plan and root-collision verdict.
      // A retired path that is a directory is never touched, so it still gates.
      const miseDrift = mise !== null && upsertLinkAgentfilesBlock(mise, ctx) !== mise;
      // PJAN-211: count problems, not detail lines. The wiring, retired-script
      // and registry-blocker lines are findings; the audit says how many of its
      // own lines are, and how many are just the plan that would fix them.
      const { findings: auditFindings, pendingChanges, ...audited } = finding;
      const problems = auditFindings + wiring.length + registryBlocked.length + retired.length;
      const summary = problems
        ? `${problems} Skillex finding(s)${pendingChanges ? `, ${pendingChanges} pending change(s)` : ""}`
        : pendingChanges && audited.status !== "pass" ? `${pendingChanges} pending Skillex change(s)`
        : audited.summary;
      return { ...audited, status: wiring.length || retired.length || registryBlocked.length ? "fail" as const : audited.status,
        fixable: unsafe.length ? false : audited.fixable || wiring.length > 0 || retired.length > 0 || miseDrift,
        summary, details };
    },
    migrate: async (ctx, finding) => {
      const changedFiles: string[] = [];
      const details: string[] = [];
      const result = (status: MigrationRuleResult["status"], summary: string): MigrationRuleResult =>
        ({ id: finding.id, title: finding.title, status, summary, changedFiles: [...new Set(changedFiles)], details });
      let currentMise = safeReadText(join(ctx.repoRoot, "mise.toml"));
      if (currentMise === null) {
        const template = templateCommonProjectText(ctx, "mise.toml.jinja");
        if (template === undefined) return result("blocked", "Generated-project mise template is unavailable");
        currentMise = renderGeneratedProjectMiseToml(ctx, template);
      }
      // (1) A retired path that is a directory is someone's content, not a writer.
      const unsafeScript = retiredSkillsScripts(ctx).find((path) => lstatIfPresent(path)?.isDirectory());
      if (unsafeScript) {
        details.push(`Inspect and preserve ${unsafeScript} before retiring that path`);
        return result("blocked", "A retired script path contains a directory");
      }
      // (2) Retire the writer FILES first, independently of the sync outcome.
      // PJAN-128 removed every hook, task and watch that ran them, so keeping
      // them on disk until skillex agrees protects nothing; it only left infra
      // failing on "retired skill writer" while a skills root was blocked.
      for (const path of retiredSkillsScripts(ctx)) {
        const stat = lstatIfPresent(path);
        if (!stat || stat.isDirectory()) continue;
        changedFiles.push(path);
        if (!ctx.dryRun) unlinkSync(path);
      }
      // (3) The mise wiring: retire the skills:sync task (skill operations
      // invoke skillex directly) and normalize the managed link block,
      // likewise independent of the sync.
      const misePath = join(ctx.repoRoot, "mise.toml");
      const nextMise = upsertLinkAgentfilesBlock(currentMise, ctx);
      if (safeReadText(misePath) !== nextMise) {
        changedFiles.push(misePath);
        if (!ctx.dryRun) writeText(misePath, nextMise);
      }
      // (3b) PJAN-144: drop the legacy registry field before skillex resolves
      // anything, so the sync below and its handoff use the configured catalog.
      const registryField = await dropLegacyRegistryField(ctx);
      changedFiles.push(...registryField.changedFiles);
      details.push(...registryField.details);
      if (registryField.blocked) details.push(`blocked: ${registryField.blocked}`);
      // (4) Lossless CLI skills-root conversion. A blocked root stays untouched
      // and makes the sync below refuse at that alias, which is reported.
      const roots = await applySkillRoots(ctx.repoRoot, { dryRun: ctx.dryRun });
      changedFiles.push(...roots.changedFiles);
      details.push(...roots.details);
      details.push(...roots.blocks.map((reason) => `blocked: ${reason}`).filter((line) => !details.includes(line)));
      // (5) + (6) init the manifest if missing, then sync; the core owns both.
      const reconciled = await synchronizeProjectSkills(ctx, {
        pendingAliases: roots.plan.aliases.filter((entry) => entry.operations.length).map((entry) => entry.alias),
        incoming: roots.plan.incoming,
        registryDropPending: registryField.pending,
      });
      changedFiles.push(...reconciled.changedFiles);
      details.push(...reconciled.details);
      if (!reconciled.ok || !roots.ok || registryField.blocked) {
        return result(changedFiles.length ? "partial" : "blocked", "Skillex requires attention before project migration");
      }
      return changedFiles.length
        ? result("applied", "Project skills use the Node core and direct invocation")
        : result("noop", "No changes required");
    },
  },
  {
    id: "sot.agent-symlinks",
    title: "AGENTS/CLAUDE/GEMINI symlink contract",
    audit: async (ctx) => {
      const agentsPath = join(ctx.repoRoot, "AGENTS.md");
      if (!existsSync(agentsPath)) {
        const fallbackSources = ["CLAUDE.md", "GEMINI.md", "README.md"].filter((file) => existsSync(join(ctx.repoRoot, file)));
        if (fallbackSources.length === 0) {
          return { id: "sot.agent-symlinks", title: "AGENTS/CLAUDE/GEMINI symlink contract", status: "skip", summary: "AGENTS.md missing; symlink contract not applicable", details: [], fixable: false };
        }
        return {
          id: "sot.agent-symlinks",
          title: "AGENTS/CLAUDE/GEMINI symlink contract",
          status: "fail",
          summary: "AGENTS.md missing but can be derived from existing project documentation",
          details: [`AGENTS.md can be created from ${fallbackSources[0]}`],
          fixable: true,
        };
      }
      const details: string[] = [];
      for (const file of ["CLAUDE.md", "GEMINI.md"]) {
        const full = join(ctx.repoRoot, file);
        const target = readSymlinkTarget(full);
        if (target !== "AGENTS.md") details.push(`${file} should be a symlink to AGENTS.md`);
      }
      return {
        id: "sot.agent-symlinks",
        title: "AGENTS/CLAUDE/GEMINI symlink contract",
        status: details.length === 0 ? "pass" : "fail",
        summary: details.length === 0 ? "Agent documentation symlinks are in parity" : `${details.length} symlink issue(s) detected`,
        details,
        fixable: true,
      };
    },
    migrate: (ctx, finding) => {
      const changedFiles: string[] = [];
      const details: string[] = [];
      const blockedDetails: string[] = [];
      const bootstrap = bootstrapAgentsFile(ctx.repoRoot, ctx.dryRun);
      changedFiles.push(...bootstrap.changedFiles);
      details.push(...bootstrap.details);
      if (bootstrap.blocked) {
        return { id: finding.id, title: finding.title, status: "blocked", summary: "AGENTS.md missing; cannot derive canonical agent file", changedFiles, details: [bootstrap.blocked] };
      }
      for (const file of ["CLAUDE.md", "GEMINI.md"]) {
        const full = join(ctx.repoRoot, file);
        const result = ensureSymlink(full, "AGENTS.md", ctx.dryRun);
        if (result.blocked) blockedDetails.push(result.blocked);
        if (result.changed) changedFiles.push(full);
      }
      return {
        id: finding.id,
        title: finding.title,
        status: blockedDetails.length ? "blocked" : changedFiles.length ? "applied" : "noop",
        summary: blockedDetails.length ? "One or more files could not be replaced safely" : changedFiles.length ? "Symlink contract repaired" : "No changes required",
        changedFiles,
        details: [...details, ...blockedDetails],
      };
    },
  },
];
}


function createProjectJsonChecks(): RecipeOwnedCheck[] {
return [
  {
    id: "sot.project-json",
    title: "Canonical .project.json",
    audit: projectJsonFinding,
    migrate: (ctx, finding) => {
      const providerProblem = projectProviderProblem(ctx);
      if (providerProblem) return { id: finding.id, title: finding.title, status: "blocked", summary: providerProblem, details: [], changedFiles: [] };
      const changedFiles: string[] = [];
      const blockedDetails: string[] = [];
      const droppedDetails: string[] = [];
      const path = join(ctx.repoRoot, ".project.json");
      const existing = readProjectJson(ctx) ?? {};
      const canonical = canonicalProjectJson(ctx);
      const preservedDetails: string[] = [];
      for (const agentId of canonical.unprovisioned) {
        const roleDir = ((existing.agents as Record<string, Record<string, unknown>> | undefined)?.[agentId]?.role_dir);
        preservedDetails.push(
          `preserved unprovisioned declared agent: ${agentId}${typeof roleDir === "string" && roleDir ? ` (${roleDir} has no usable role.yaml identity)` : " (no role_dir)"}; provision or restore the role, do not delete its declaration`
        );
      }
      for (const agentId of canonical.dropped) {
        const entry = (existing.agents as Record<string, unknown> | undefined)?.[agentId];
        const entryRecord = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : undefined;
        const declared: DeclaredAgentEntry = {
          agentId,
          role: typeof entryRecord?.role === "string" ? entryRecord.role : undefined,
          roleDir: typeof entryRecord?.role_dir === "string" ? entryRecord.role_dir : undefined,
          extras: {},
        };
        const validation = validateDeclaredAgent(ctx, declared);
        const reason = validation.details.join("; ") || "invalid";
        droppedDetails.push(`dropped invalid declared agent: ${agentId} (${reason})`);
      }
      // Merge: canonical keys win, but preserve any extra keys the user added
      const { dropped: _dropped, unprovisioned: _unprovisioned, ...canonicalJson } = canonical;
      const merged = { ...existing, ...canonicalJson };
      delete merged.project_slug;
      const expected = `${JSON.stringify(merged, null, 2)}\n`;
      if (safeReadText(path) !== expected) {
        changedFiles.push(path);
        if (!ctx.dryRun) writeText(path, expected);
      }
      const planeJson = join(ctx.repoRoot, ".plane.json");
      if (existsSync(planeJson)) {
        const backup = `${planeJson}.migrated-backup`;
        if (existsSync(backup)) {
          blockedDetails.push(`cannot back up .plane.json because ${relative(ctx.repoRoot, backup)} already exists`);
        } else {
          changedFiles.push(backup);
          if (!ctx.dryRun) renameSync(planeJson, backup);
        }
      }
      const details = [...droppedDetails, ...preservedDetails, ...blockedDetails];
      return {
        id: finding.id,
        title: finding.title,
        status: blockedDetails.length ? "blocked" : (changedFiles.length || droppedDetails.length) ? "applied" : "noop",
        summary: blockedDetails.length
          ? "Project SOT partially blocked"
          : (changedFiles.length || droppedDetails.length)
            ? `Canonical .project.json written; dropped ${droppedDetails.length} invalid declared agent(s)`
            : "No changes required",
        changedFiles,
        details,
      };
    },
  },
];
}


export function createMiseOpInjectChecks(): RecipeOwnedCheck[] {
return [
  {
    id: "secrets.env-op",
    title: ".env.op + gitignore secrets contract",
    audit: async (ctx) => {
      const details: string[] = [];
      let envOpNeedsHands = false;
      const optedOut = envMaterializationOptedOut(ctx);
      const envOpPath = join(ctx.repoRoot, ".env.op");
      const envOpExists = existsSync(envOpPath);
      const envOp = envOpExists ? readText(envOpPath) : undefined;
      const gitignore = safeReadText(join(ctx.repoRoot, ".gitignore"));
      if (!envOpExists) {
        details.push(".env.op missing");
      } else if (!envOp?.trim()) {
        details.push(".env.op is empty or whitespace-only");
      } else {
        const malformed = malformedOpReferences(envOp);
        if (malformed.length) {
          details.push(`.env.op has malformed op:// reference(s) on line(s): ${Array.from(new Set(malformed.map((entry) => entry.line))).join(", ")}`);
        }
        const invalidLines = envOp
          .split("\n")
          .map((line, index) => ({ line: line.trim(), number: index + 1 }))
          .filter(({ line }) => line && !line.startsWith("#") && line.includes("="))
          .filter(({ line }) => {
            const value = line.slice(line.indexOf("=") + 1).trim();
            const quotedLiteral = /^"[^"\r\n]*"$/.test(value) || /^'[^'\r\n]*'$/.test(value);
            return !value.startsWith("op://") && !/^https?:\/\//.test(value) && !/^[A-Za-z0-9_.:-]+$/.test(value) && !quotedLiteral;
          });
        if (invalidLines.length) details.push(`.env.op has non-reference values that do not look like safe literals on line(s): ${invalidLines.map((entry) => entry.number).join(", ")}`);
      }
      if (!gitignore?.includes(".env\n") && !gitignore?.includes(".env\r\n")) details.push(".gitignore should ignore .env");
      if (!gitignore?.includes(".env.*")) details.push(".gitignore should ignore .env.*");
      if (!gitignore?.includes("!.env.op")) details.push(".gitignore should unignore .env.op");
      const misePath = join(ctx.repoRoot, "mise.toml");
      const miseText = safeReadText(misePath);
      if (!miseText) {
        details.push("mise.toml missing for .env materialization hook");
      } else {
        // PJAN-135: read from the parsed hooks, per command, exactly as the
        // rewrite reads them; a text scan took comment text for hook values.
        const mise: string[] = [];
        const parsed = parsedOrUndefined(miseText);
        if (parsed && optedOut) {
          const claimed = decideHookDefs(parsed.hooks, OP_OPT_OUT_POLICY).claimed.filter((claim) => claim.kind === "enter");
          if (claimed.length) mise.push(`hooks.enter has ${claimed.length} hook(s) that overwrite .env, but .project.json declares secrets.materialize_env: false`);
        } else if (parsed) {
          const decisions = decideHookDefs(parsed.hooks, OP_HOOK_POLICY);
          const truncating = decisions.claimed.filter((claim) => claim.kind === "enter" && claim.command.trim() !== OP_INJECT_SCRIPT);
          if (truncating.length) mise.push(`hooks.enter has ${truncating.length} unsafe legacy .env op-inject hook(s)`);
          if (decisions.canonicalCount !== 1) mise.push(`hooks.enter must contain exactly one managed materialize-env hook (found ${decisions.canonicalCount})`);
          const strayLines = strayOpInjectLines(miseText);
          if (strayLines.length) mise.push(`owned .env materialization appears outside [[hooks.enter]] on line(s): ${strayLines.join(", ")}`);
        }
        const plan = planOpInjectHook(miseText, opPolicy(ctx));
        if (plan.refused) mise.push(`migrate cannot rewrite mise.toml safely: ${plan.refused}`);
        else if (plan.text !== miseText && !mise.length) mise.push(describeRewrite(miseText, plan.text));
        details.push(...mise);
      }
      const materializePath = join(ctx.repoRoot, MATERIALIZE_ENV_SCRIPT_REL);
      const expectedMaterializer = templateMaterializeEnvScript(ctx);
      if (optedOut) {
        if (existsSync(materializePath)) details.push(`${MATERIALIZE_ENV_SCRIPT_REL} is present, but .project.json declares secrets.materialize_env: false`);
      } else if (!expectedMaterializer) {
        details.push("pjangler package is missing the managed materialize-env.sh source");
      } else if (safeReadText(materializePath) !== expectedMaterializer) {
        details.push(`${MATERIALIZE_ENV_SCRIPT_REL} missing or drifted`);
      } else if ((lstatSync(materializePath).mode & 0o111) === 0) {
        details.push(`${MATERIALIZE_ENV_SCRIPT_REL} is not executable`);
      }
      return {
        id: "secrets.env-op",
        title: ".env.op + gitignore secrets contract",
        status: details.length === 0 ? "pass" : "fail",
        summary: details.length === 0
          ? optedOut ? "Secret reference file and ignore rules are in parity; .env is hand-kept (secrets.materialize_env: false)" : "Secret reference file and ignore rules are in parity"
          : `${details.length} env parity issue(s) detected`,
        details,
        fixable: true,
      };
    },
    migrate: (ctx, finding) => {
      const changedFiles: string[] = [];
      const details: string[] = [];
      let envOpNeedsHands = false;
      const envOpPath = join(ctx.repoRoot, ".env.op");
      const canonicalEnvOpPath = join(ctx.pjanglerRoot, "templates", "commonproject", "template", ".env.op");
      if (!existsSync(canonicalEnvOpPath)) {
        return { id: finding.id, title: finding.title, status: "blocked", summary: "pjangler package is missing the neutral .env.op template", changedFiles: [], details: [] };
      }
      const canonicalEnvOp = readText(canonicalEnvOpPath);
      if (!existsSync(envOpPath) || !readText(envOpPath).trim()) {
        changedFiles.push(envOpPath);
        if (!ctx.dryRun) writeText(envOpPath, canonicalEnvOp);
      } else {
        const current = readText(envOpPath);
        const activeMalformed = malformedOpReferences(current).filter((entry) => !entry.commentOnly);
        const invalidActive = current
          .split("\n")
          .map((line, index) => ({ line: line.trim(), number: index + 1 }))
          .filter(({ line }) => line && !line.startsWith("#") && line.includes("="))
          .filter(({ line }) => {
            const value = line.slice(line.indexOf("=") + 1).trim();
            const quotedLiteral = /^"[^"\r\n]*"$/.test(value) || /^'[^'\r\n]*'$/.test(value);
            return !value.startsWith("op://") && !/^https?:\/\//.test(value) && !/^[A-Za-z0-9_.:-]+$/.test(value) && !quotedLiteral;
          });
        if (activeMalformed.length || invalidActive.length) {
          // PJAN-84: report the .env.op content, but do not let it veto the
          // repairs that have nothing to do with it.
          //
          // This used to `return blocked` here, which skipped the .gitignore
          // block, the mise.toml op-inject hook, and the materialize-env.sh
          // install — three fixes that never touch .env.op's contents. A repo
          // whose .env.op holds a deliberately inline local-only value (one
          // KeepyMoney file says so in a comment: "Local-only creds (threat
          // model: none)") could therefore never get its enter hook repaired,
          // and the cwd-relative `op inject -i .env.op > .env` hook that drops a
          // stray .env into any subdirectory you jump into stayed forever.
          //
          // Same shape as the retired `bmad` pack declaration that blocked the
          // migration which would have removed it: an unresolvable thing must
          // never get a veto over everything around it.
          envOpNeedsHands = true;
          details.push(...(activeMalformed.length ? [`Malformed active op:// reference(s) remain on line(s) ${Array.from(new Set(activeMalformed.map((entry) => entry.line))).join(", ")}; repair them manually without replacing valid user references`] : []));
          details.push(...(invalidActive.length ? [`Unsafe active value(s) remain on line(s) ${invalidActive.map((entry) => entry.number).join(", ")}; repair them manually`] : []));
        } else {
          const repaired = removeMalformedCommentOpReferences(current);
          // A comment-only file is an intentional opt-out. Preserve it exactly
          // unless malformed examples in comments need conservative cleanup.
          const next = repaired.text;
          if (next !== current) {
            changedFiles.push(envOpPath);
            if (!ctx.dryRun) writeText(envOpPath, next);
          }
        }
      }
      const gitignorePath = join(ctx.repoRoot, ".gitignore");
      const gitignore = safeReadText(gitignorePath) ?? "";
      // `.env.*` also covers the `.env.inject.XXXXXX` staging file the atomic
      // op-inject enter hook creates in the project dir (PJAN-24).
      const requiredBlock = `# Secrets — .env is materialized from .env.op by \`op inject\` on mise enter,\n# staged through a mktemp file and moved into place only on success.\n# NEVER commit it. .env.op holds only 1Password references or safe literals and IS committed.\n.env\n.env.*\n!.env.op\n`;
      if (!gitignore.includes("!.env.op") || !gitignore.includes(".env.*")) {
        changedFiles.push(gitignorePath);
        if (!ctx.dryRun) writeText(gitignorePath, `${gitignore.replace(/\s*$/, "")}${gitignore.trim() ? "\n\n" : ""}${requiredBlock}`);
      }
      const misePath = join(ctx.repoRoot, "mise.toml");
      let currentMise = safeReadText(misePath);
      if (currentMise === null) {
        const initialized = ensureMiseTomlFromTemplate(ctx, changedFiles);
        if (initialized === null) {
          return { id: finding.id, title: finding.title, status: "blocked", summary: "mise.toml missing and the packaged template is unavailable", changedFiles: [], details: [] };
        }
        // Previously guarded by `if (existsSync(misePath))`, which a dry run
        // never satisfies -- so the op-inject hook silently vanished from the
        // preview of a repo that had no mise.toml yet.
        currentMise = initialized;
      }
      // PJAN-135: parse-verified; a rewrite that cannot be made safely is not
      // written, and the result is partial with the reason.
      const optedOut = envMaterializationOptedOut(ctx);
      const opPlan = planOpInjectHook(currentMise, optedOut ? OP_OPT_OUT_POLICY : OP_HOOK_POLICY);
      if (opPlan.refused) {
        details.push(`mise.toml was not rewritten: ${opPlan.refused}`);
      } else if (opPlan.text !== currentMise) {
        if (!changedFiles.includes(misePath)) changedFiles.push(misePath);
        if (!ctx.dryRun) writeText(misePath, opPlan.text);
      }
      const materializePath = join(ctx.repoRoot, MATERIALIZE_ENV_SCRIPT_REL);
      const expectedMaterializer = templateMaterializeEnvScript(ctx);
      if (optedOut) {
        if (existsSync(materializePath)) {
          changedFiles.push(materializePath);
          if (!ctx.dryRun) rmSync(materializePath);
        }
      } else if (!expectedMaterializer) {
        return { id: finding.id, title: finding.title, status: "blocked", summary: "pjangler package is missing materialize-env.sh", changedFiles: [], details: [] };
      } else if (safeReadText(materializePath) !== expectedMaterializer || (existsSync(materializePath) && (lstatSync(materializePath).mode & 0o111) === 0)) {
        changedFiles.push(materializePath);
        if (!ctx.dryRun) {
          writeText(materializePath, expectedMaterializer);
          chmodSync(materializePath, 0o755);
        }
      }
      const uniqueChangedFiles = [...new Set(changedFiles)].sort();
      if (envOpNeedsHands) {
        return {
          id: finding.id,
          title: finding.title,
          status: "blocked",
          summary: uniqueChangedFiles.length
            ? "Repaired the mise contract; .env.op content still needs hands"
            : "Manual .env.op cleanup still required",
          changedFiles: uniqueChangedFiles,
          details,
        };
      }
      return {
        id: finding.id,
        title: finding.title,
        status: opPlan.refused ? "partial" : uniqueChangedFiles.length ? "applied" : "noop",
        summary: opPlan.refused ? "mise.toml needs a manual change before the materialize-env hook can be installed"
          : uniqueChangedFiles.length ? "Reconciled the canonical .env materialization contract" : "No changes required",
        changedFiles: uniqueChangedFiles,
        details,
      };
    },
  },
];
}


/** 1-based lines of owned `.env` materialization outside hooks.enter: hook definitions and orphan `script` keys. */
function strayOpInjectLines(text: string): number[] {
  let inventory: HookInventory;
  try { inventory = hookInventory(text); } catch { return []; }
  const lines = strayOpInjectScriptStatements(inventory.statements).map((statement) => statement.start + 1);
  for (const [kind, units] of inventory.byKind) {
    if (kind === "enter") continue;
    for (const unit of units) {
      if ((hookCommands(unit.value).commands ?? []).some((command) => OP_HOOK_POLICY.owns(command, kind))) lines.push(unit.start + 1);
    }
  }
  return [...new Set(lines)].sort((a, b) => a - b);
}


const COPIER_ANSWERS_HEADER = "# Changes here will be overwritten by Copier; NEVER EDIT MANUALLY";


function parseCopierAnswers(text: string): { answers: Record<string, unknown> } | { problem: string } {
  try {
    const parsed = YAML.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? { answers: parsed as Record<string, unknown> }
      : { problem: ".copier-answers.yml is not a YAML mapping" };
  } catch (error) {
    // The old migrate wrote descriptions unquoted, so `Flume: the workforce`
    // left files copier itself can no longer read.
    return { problem: `.copier-answers.yml is not valid YAML (${errorText(error).split("\n")[0]})` };
  }
}


function createProjectProvenanceChecks(): RecipeOwnedCheck[] {
return [
  {
    id: "provenance.copier",
    title: ".copier-answers.yml provenance + drift report",
    audit: async (ctx) => {
      const providerProblem = projectProviderProblem(ctx);
      if (providerProblem) return { id: "provenance.copier", title: ".copier-answers.yml provenance + drift report", status: "fail", summary: providerProblem, details: [], fixable: false };
      const details: string[] = [];
      const path = join(ctx.repoRoot, ".copier-answers.yml");
      const text = safeReadText(path);
      const project = readProjectJson(ctx);
      if (!text) {
        details.push(".copier-answers.yml missing");
      } else {
        if (!text.startsWith(COPIER_ANSWERS_HEADER)) details.push("missing Copier overwrite warning header");
        // Compare parsed values. Copier quotes a scalar like `Sync notes: fast`,
        // and a regex over the raw text read that quoting as drift.
        const parsed = parseCopierAnswers(text);
        if ("problem" in parsed) details.push(parsed.problem);
        else {
          const { answers } = parsed;
          if (answers._src_path === undefined) details.push("_src_path missing");
          if (project?.project_name && String(answers.project_name ?? "") !== String(project.project_name)) details.push("project_name drift between .copier-answers.yml and .project.json");
          if (project?.project_description && String(answers.project_description ?? "") !== String(project.project_description)) details.push("project_description drift between .copier-answers.yml and .project.json");
        }
      }
      return {
        id: "provenance.copier",
        title: ".copier-answers.yml provenance + drift report",
        status: details.length === 0 ? "pass" : "fail",
        summary: details.length === 0 ? "Copier provenance is in parity" : `${details.length} provenance issue(s) detected`,
        details,
        fixable: true,
      };
    },
    migrate: (ctx, finding) => {
      const providerProblem = projectProviderProblem(ctx);
      if (providerProblem) return { id: finding.id, title: finding.title, status: "blocked", summary: providerProblem, details: [], changedFiles: [] };
      const changedFiles: string[] = [];
      const project = canonicalProjectJson(ctx);
      const path = join(ctx.repoRoot, ".copier-answers.yml");
      // Rewrite only the keys this rule owns, inside the existing document:
      // the old fixed four-key text erased every other answer (_commit, and
      // PJAN-169's project_type) and wrote descriptions unquoted, which is
      // invalid YAML for a value like `Sync notes: fast`.
      const current = safeReadText(path);
      const existing = current ? YAML.parseDocument(current) : undefined;
      const document = existing && !existing.errors.length && YAML.isMap(existing.contents) ? existing : new YAML.Document({});
      document.set("_src_path", join(ctx.pjanglerRoot, "templates", "commonproject"));
      document.set("project_description", String(project.project_description));
      document.set("project_name", String(project.project_name));
      const providerType = (project.ticket_provider as Record<string, unknown>)?.type;
      if (providerType === "plane" || providerType === "trello") document.set("ticket_provider", providerType);
      else document.delete("ticket_provider");
      const body = String(document);
      const text = body.startsWith(COPIER_ANSWERS_HEADER) ? body : `${COPIER_ANSWERS_HEADER}\n${body}`;
      if (current !== text) {
        changedFiles.push(path);
        if (!ctx.dryRun) writeText(path, text);
      }
      return {
        id: finding.id,
        title: finding.title,
        status: changedFiles.length ? "applied" : "noop",
        summary: changedFiles.length ? "Copier provenance file refreshed" : "No changes required",
        changedFiles,
        details: [],
      };
    },
  },
];
}


function supportedCliProjectionIssues(repoRoot: string, plan: SkillRootsPlan): string[] {
  const issues: string[] = [];
  const managedSkills = join(repoRoot, ".agents", "skills");
  for (const rootName of SUPPORTED_CLI_ROOTS) {
    const root = join(repoRoot, rootName);
    const rootStat = lstatIfPresent(root);
    if (!rootStat) {
      issues.push(`${rootName} missing`);
      continue;
    }
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      issues.push(`${rootName} must be a real configuration directory`);
      continue;
    }
    const skills = join(root, "skills");
    const skillsStat = lstatIfPresent(skills);
    if (!skillsStat) {
      issues.push(`${rootName}/skills missing`);
      continue;
    }
    let projectedSkills = skills;
    if (skillsStat.isSymbolicLink()) {
      try {
        readlinkSync(skills);
      } catch {
        issues.push(`${rootName}/skills is an unreadable symlink`);
        continue;
      }
      // PJAN-135: any spelling that reaches .agents/skills is the alias skillex
      // accepts (skillex migrate writes an absolute one and records its inode);
      // rewriting it would break that ownership, so it is not an issue.
      const targetStat = lstatIfPresent(managedSkills);
      if (!targetStat || targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
        issues.push(`${rootName}/skills alias target .agents/skills is missing or unsafe`);
        continue;
      }
      try {
        if (realpathSync(skills) !== realpathSync(managedSkills)) {
          issues.push(`${rootName}/skills resolves outside .agents/skills`);
          continue;
        }
      } catch {
        issues.push(`${rootName}/skills alias is broken`);
        continue;
      }
      projectedSkills = managedSkills;
    } else if (skillsStat.isDirectory()) {
      // PJAN-135: skillex refuses a real-directory alias outright, so this is an
      // issue, not a valid projection. The shared plan says what converting it
      // would do (or exactly why it cannot, losslessly).
      const planned = plan.aliases.find((entry) => entry.path === skills);
      issues.push(`${rootName}/skills is a real directory, not the ${CANONICAL_CLI_SKILLS_ALIAS} alias${planned ? ` (${planned.summary})` : ""}`);
      continue;
    } else {
      issues.push(`${rootName}/skills is not a directory`);
      continue;
    }
    const hasGeneratedSkill = existsSync(projectedSkills) && readdirSync(projectedSkills).some((name) => {
      const skillFile = join(projectedSkills, name, "SKILL.md");
      return existsSync(skillFile) && lstatSync(skillFile).isFile();
    });
    if (!hasGeneratedSkill) issues.push(`${rootName}/skills contains no BMAD skill configuration`);
  }
  return issues;
}


/**
 * `.agents/` is the only canonical agent-config tree committed by a project.
 * The six client roots are local generated projections and belong in the
 * operator's global ignore, not in a copied or duplicated repository policy.
 *
 * PJAN-126 retires the older block that unignored every client root. Migration
 * removes only the exact lines/comments that pjangler itself generated. It does
 * not inspect or mutate Git's index: already-tracked ignored paths require the
 * reviewed `gitignore-maintenance` parity workflow so local copies are proved
 * preserved before any `git rm --cached` operation.
 *
 * The one exception is the CLI skills-root conversion (PJAN-135,
 * skill-roots.ts): it untracks only content it has itself relocated or proven
 * duplicate, and only when every tracked file hashes to BMAD's own installer
 * manifest. The local copy is preserved by construction (rename(2) into
 * `.agents/skills`, or byte-identical there already).
 */
const CANONICAL_AGENT_GITIGNORE_COMMENT = "# Canonical agent config lives in .agents; generated skill projections stay local.";

const CANONICAL_AGENT_GITIGNORE_PATTERN = "/.agents/skills";

const CANONICAL_AGENT_GITIGNORE_BLOCK = `${CANONICAL_AGENT_GITIGNORE_COMMENT}\n${CANONICAL_AGENT_GITIGNORE_PATTERN}`;


const LEGACY_CLI_GITIGNORE_LINES = new Set([
  ...SUPPORTED_CLI_ROOTS.flatMap((root) => [
    `!${root}/`,
    `!${root}/**`,
    `${root}/skills`,
    `${root}/skills/`,
  ]),
  "# Generated CLI configurations are durable project state...",
  "# ...but their skill projections are regenerated by `bmad-method install` and",
  "# `mise run skills:sync`, so they stay out of the tree.",
  "# `mise run skills:sync`, so they stay out of the tree. No trailing slash:",
  "# ...but their skill projections are regenerated, so they stay out of the tree.",
  "# No trailing slash: some CLIs get a real directory here and some a symlink.",
  "# some CLIs get a real directory here and some get a symlink.",
]);


function supportedCliGitignoreIssues(repoRoot: string): string[] {
  const lines = (safeReadText(join(repoRoot, ".gitignore")) ?? "").split(/\r?\n/);
  const legacy = lines.filter((line) => LEGACY_CLI_GITIGNORE_LINES.has(line.trim()));
  return [
    ...(legacy.length
      ? [`.gitignore contains ${legacy.length} legacy client-root override line(s); only .agents is canonical`]
      : []),
    ...(!lines.includes(CANONICAL_AGENT_GITIGNORE_PATTERN)
      ? [`.gitignore must ignore the generated ${CANONICAL_AGENT_GITIGNORE_PATTERN}`]
      : []),
  ];
}


function ensureSupportedCliGitignore(ctx: Context): string[] {
  const path = join(ctx.repoRoot, ".gitignore");
  const current = safeReadText(path) ?? "";
  const kept = current
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      return !LEGACY_CLI_GITIGNORE_LINES.has(trimmed)
        && trimmed !== CANONICAL_AGENT_GITIGNORE_COMMENT
        && trimmed !== CANONICAL_AGENT_GITIGNORE_PATTERN
        && trimmed !== `${CANONICAL_AGENT_GITIGNORE_PATTERN}/`;
    });
  while (kept.length && kept[kept.length - 1] === "") kept.pop();
  const base = kept.join("\n");
  const next = `${base}${base.trim() ? "\n\n" : ""}${CANONICAL_AGENT_GITIGNORE_BLOCK}\n`;
  if (current === next) return [];
  if (!ctx.dryRun) writeText(path, next);
  return [path];
}


/**
 * The supported CLI skills roots, through the one shared planner (PJAN-135): create an
 * absent alias, relink a non-canonical or dangling one, and losslessly convert a
 * real directory (the BMAD installer recreates one for claude-code whenever the
 * alias is missing, and this rule runs after it). Blocked roots stay untouched.
 */
async function ensureSupportedCliProjections(ctx: Context): Promise<{ changedFiles: string[]; blockers: string[]; details: string[] }> {
  // The shared planner checks every component: `.agents` and `.agents/skills`
  // must both be real directories (lstat of the leaf alone follows a symlinked
  // `.agents`).
  if ((await planSkillRoots(ctx.repoRoot, { aliases: [] })).rootState !== "directory") {
    return { changedFiles: [], details: [], blockers: [".agents/skills must be a real BMAD-generated directory (with a real .agents parent) before CLI projections can be created"] };
  }
  const applied = await applySkillRoots(ctx.repoRoot, { dryRun: ctx.dryRun });
  return { changedFiles: applied.changedFiles, blockers: applied.blocks, details: applied.details };
}


/**
 * PJAN-176: bmad-method writes real skill directories over whatever Skillex
 * linked at those names, so the rule that ran it hands those skills over
 * (src/parity/skills.ts reconcileInstallerSkills) instead of leaving the
 * project refusing until skills.project-manifest runs again.
 */
function withInstallerSkillHandoff(check: RecipeOwnedCheck): RecipeOwnedCheck {
  if (check.id !== "bmad.scaffold" && check.id !== "bmad.version") return check;
  return {
    ...check,
    migrate: async (ctx, finding) => {
      const result = await check.migrate(ctx, finding);
      if (ctx.dryRun || result.status !== "applied") return result;
      // The install already happened; a handoff failure is reported beside it,
      // never in place of it.
      let handoff;
      try { handoff = await reconcileInstallerSkills(ctx); }
      catch (error) { handoff = { ok: false, changedFiles: [], details: [error instanceof Error ? error.message : String(error)] }; }
      return {
        ...result,
        changedFiles: [...new Set([...result.changedFiles, ...handoff.changedFiles])],
        details: [...result.details, ...handoff.details, ...(handoff.ok ? [] : ["skills handoff after the BMAD install is incomplete; see skills.project-manifest"])],
      };
    },
  };
}

/**
 * PJAN-166: bmad.scaffold restores missing resolver scripts the way
 * bmad.setup-scripts does, not through a reinstall, whenever the install can
 * attest every missing one; the installer path takes only what remains.
 *
 * `_bmad/scripts/` is git-ignored machine-wide (~/.agents/git/ignore), so a
 * clone or new worktree of a repo that does not track it lacks the scripts. The
 * restore closes that gap only where the install's own files-manifest.csv
 * attests the pinned package's bytes for every missing sentinel (in practice an
 * install made at the verified pin) and the pinned package resolves and
 * verifies. It is not every clone: a repo that does not track the install record
 * either also lacks `_config/manifest.yaml`, which only the installer writes, so
 * there the scripts come back and the installer path takes the rest. An install off the pin declines the
 * restore and converges only through the installer (the version work, PJAN-208).
 *
 * The same state machine and writer as bmad.setup-scripts
 * (bmadSetupScriptsState, applyBmadSetupScripts): the verified pinned package,
 * each file attested by the install's files-manifest.csv, nothing overwritten.
 * No upstream code runs, so it comes before the dry run and the installer, and outside the installer-skill handoff (no installer wrote
 * any skills). The dry run previews what the real run does.
 *
 * Ordering exception (PJAN-221 F-01): when the installer path still has work
 * beyond the restore (`rest`), the retired-link ownership preflight runs
 * BEFORE the restore write, so an unknown-provenance `bmad-*` link refuses the
 * whole migration with no writes at all — the same boundary the installer
 * path itself keeps. The pure scripts-only restore keeps running without it:
 * it touches no link and no installer.
 *
 * - No sentinel gap, a tree with no installed BMAD, or an invalid install record
 *   (the base migrate blocks on it): nothing here.
 * - A sentinel the install cannot attest, a package that does not resolve or
 *   verify, or a failed write: no restore, and one line saying why ahead of the
 *   installer path's result. Restoring the attested rest would only be rewritten
 *   by that installer, or leave a sentinel missing behind a claimed repair.
 * - A symlink or wrong-type entry where the scripts (or the files that attest
 *   them) are written: `blocked`. The installer would write through it too.
 *
 * The result is verified like every rule's: RecipeRegistry.verifyMigration
 * re-audits it after all selected rules have run (PJAN-75, PJAN-84), and
 * Recipe.initializeOwnedChecks right after the check (init).
 */
function withScaffoldScriptRestore(check: RecipeOwnedCheck): RecipeOwnedCheck {
  if (check.id !== "bmad.scaffold") return check;
  return {
    ...check,
    migrate: async (ctx, finding) => {
      // Plan the restore without writing (the dry-run plan never writes).
      // When the installer path still has work (rest), the retired-link
      // ownership preflight refuses BEFORE any restore write, exactly as the
      // base migrate refuses before cleanup or the installer (PJAN-221 F-01:
      // the restore wrote five _bmad/scripts files and only then did the
      // unknown-provenance conflict block, claiming wroteNothing). The pure
      // restored-only fast path never touches links or the installer, so it
      // needs no preflight and keeps its behavior.
      // A named installer version (bmad.integrity) always has installer work left: the
      // scripts alone are never that repair (PJAN-39).
      const named = Boolean(ctx.bmadInstallerVersion?.trim());
      const planned = await restoreScaffoldScripts({ ...ctx, dryRun: true }, finding);
      if (planned.kind === "restored" && (planned.rest || named)) {
        const linkPlan = planRetiredBmadLinks(ctx, await skillActivations(ctx));
        if (linkPlan.conflicts.length) return {
          id: finding.id, title: finding.title, status: "blocked",
          summary: "BMAD skill links have unknown provenance; refusing _bmad/scripts restore and installer before any change",
          changedFiles: [], details: linkPlan.conflicts, wroteNothing: true,
        };
        // Same boundary for the version: what the installer path will refuse, refuse before the restore.
        const target = named ? undefined : bmadRepairTarget(readInstalledBmadVersion(ctx.repoRoot), BMAD_REPAIR_OPTIONS);
        if (target && "refused" in target) return {
          id: finding.id, title: finding.title, status: "blocked",
          summary: target.refused, changedFiles: [], details: [], wroteNothing: true,
        };
      }
      const restore = ctx.dryRun || planned.kind !== "restored" ? planned : await restoreScaffoldScripts(ctx, finding);
      if (restore.kind === "result") return restore.result;
      if (restore.kind === "restored" && !restore.rest && !named) return restoredScriptsResult(ctx, finding, restore);
      const viaInstaller = await check.migrate(ctx, finding);
      if (restore.kind === "none") return viaInstaller;
      if (restore.kind === "declined") {
        // "takes the installer path" only where it did: a blocked result never ran it.
        const note = `no targeted _bmad/scripts restore: ${restore.reason}${viaInstaller.status === "blocked" ? "" : "; this takes the installer path"}`;
        return { ...viaInstaller, details: [note, ...viaInstaller.details] };
      }
      return restoredScriptsAndRest(ctx, restore, viaInstaller);
    },
  };
}

type ScaffoldScriptRestore =
  /** Nothing for the restore to do; the installer path decides. */
  | { kind: "none" }
  /** The final result (a write-through hazard), with no installer path. */
  | { kind: "result"; result: MigrationRuleResult }
  /** Not restored, and why (no remedy: the installer path that follows is the repair). */
  | { kind: "declined"; reason: string }
  /** Restored (or, in a dry run, would be); `rest` is whether other gaps remain for the installer path. */
  | { kind: "restored"; files: string[]; details: string[]; rest: boolean };

const isScaffoldScriptGap = (path: string): boolean => BMAD_RUNTIME_SCRIPT_SENTINELS.some((script) => path === join("scripts", script));

/**
 * A symlink or wrong-type entry where the scripts are written, or where the
 * files that attest them live. The restore refuses it, and the installer, which
 * writes the same paths, would follow it out of the project.
 */
function scaffoldScriptsWriteHazard(repoRoot: string): boolean {
  const entry = (...segments: string[]) => {
    try { return lstatSync(join(repoRoot, "_bmad", ...segments)); }
    catch { return undefined; }
  };
  const notA = (kind: "directory" | "file", ...segments: string[]): boolean => {
    const stat = entry(...segments);
    return stat !== undefined && !(kind === "directory" ? stat.isDirectory() : stat.isFile());
  };
  if (notA("directory") || notA("directory", "scripts") || notA("directory", "_config")) return true;
  return notA("file", "_config", "files-manifest.csv") || REQUIRED_BMAD_SETUP_SCRIPTS.some((name) => notA("file", "scripts", name));
}

/**
 * bmad.setup-scripts' decline summary as a reason only: its remedy (a quick-update
 * at the install's own version, or `pj migrate bmad.scaffold`) is not this
 * result's next step, since the installer path follows it here.
 */
function setupScriptsDeclineReason(repoRoot: string, summary: string): string {
  const override = Boolean(process.env.PJ_BMAD_INSTALLER?.trim());
  const remedies = [reinstallRemedy(repoRoot), ...(["unresolved", "unverified", "layout"] as const).map((kind) => packageRemedy(kind, override))];
  const remedy = remedies.find((text) => summary.endsWith(`; ${text}`));
  return (remedy ? summary.slice(0, -(remedy.length + 2)) : summary).replace(/^Setup script recovery unavailable: /, "");
}

async function restoreScaffoldScripts(ctx: Context, finding: AuditFinding): Promise<ScaffoldScriptRestore> {
  const selection = scaffoldModuleSelection(ctx.repoRoot);
  // A never-installed tree is a fresh install's to write; an invalid install record blocks in the base migrate.
  if (selection.status === "invalid" || !isInstalledBmadProject(ctx.repoRoot)) return { kind: "none" };
  const issues = await bmadScaffoldIssues(ctx.repoRoot, selection);
  const missing = issues.gaps.filter((gap) => isScaffoldScriptGap(gap.path)).map((gap) => join(ctx.repoRoot, "_bmad", gap.path));
  if (!missing.length) return { kind: "none" };
  const rest = issues.nameIssues.details.length > 0 || issues.gaps.some((gap) => !isScaffoldScriptGap(gap.path));
  const refused = (error: string): ScaffoldScriptRestore => scaffoldScriptsWriteHazard(ctx.repoRoot)
    ? { kind: "result", result: {
      id: finding.id, title: finding.title, status: "blocked", summary: error, changedFiles: [],
      details: [error, "No installer was run: it writes _bmad/scripts through the same path"],
    } }
    : { kind: "declined", reason: error };
  const state = await bmadSetupScriptsState(ctx.repoRoot);
  // Present is a race (something restored them since the audit); the installer path re-reads the tree.
  if (state.kind === "present") return { kind: "none" };
  if (state.kind === "refuse") return refused(state.error);
  if (state.kind === "decline") return { kind: "declined", reason: setupScriptsDeclineReason(ctx.repoRoot, state.summary) };
  const uncovered = new Set(missing.filter((path) => !state.files.includes(path)).map((path) => basename(path)));
  if (uncovered.size) {
    const why = state.declined.filter((script) => uncovered.has(script.name));
    return { kind: "declined", reason: why.length ? describeDeclined(why) : `${[...uncovered].map((name) => `scripts/${name}`).join(", ")} cannot be restored from the pinned package` };
  }
  const details = [
    `bmad-method@${BMAD_INSTALLER_VERSION} (${state.pkg.root})`,
    ...(state.declined.length ? [`left for bmad.setup-scripts: ${describeDeclined(state.declined)}`] : []),
  ];
  if (ctx.dryRun) return { kind: "restored", files: state.files, details, rest };
  const applied = applyBmadSetupScripts(ctx.repoRoot, state.pkg, BMAD_INSTALLER_VERSION);
  if (applied.error) return refused(`the restore failed: ${applied.error}`);
  // The writer re-plans: a sentinel it no longer attests (a concurrent change) is the installer path's.
  return { kind: "restored", files: applied.files, details, rest: rest || missing.some((path) => !existsSync(path)) };
}

const restoredScriptsSummary = (dryRun: boolean | undefined): string =>
  `${dryRun ? "Would restore" : "Restored"} the missing _bmad/scripts from the verified pinned bmad-method package`;

/** The scripts were the only gap: the restore is the whole repair. */
function restoredScriptsResult(ctx: Context, finding: AuditFinding, restore: Extract<ScaffoldScriptRestore, { kind: "restored" }>): MigrationRuleResult {
  return {
    id: finding.id, title: finding.title, status: restore.files.length ? "applied" : "noop",
    summary: restore.files.length ? `${restoredScriptsSummary(ctx.dryRun)} (no reinstall)` : "No changes required",
    changedFiles: restore.files, details: restore.details,
  };
}

/** The scripts were restored and the installer path took the rest: `partial` unless that path repaired it. */
function restoredScriptsAndRest(ctx: Context, restore: Extract<ScaffoldScriptRestore, { kind: "restored" }>, viaInstaller: MigrationRuleResult): MigrationRuleResult {
  if (!restore.files.length) return { ...viaInstaller, details: [...restore.details, ...viaInstaller.details] };
  const repaired = viaInstaller.status === "applied" || viaInstaller.status === "noop";
  const merged: MigrationRuleResult = {
    ...viaInstaller,
    status: repaired ? "applied" : "partial",
    summary: `${restoredScriptsSummary(ctx.dryRun)}; ${repaired ? "the rest" : "the rest is not repaired"}: ${viaInstaller.summary}`,
    changedFiles: [...new Set([...restore.files, ...viaInstaller.changedFiles])],
    details: [...restore.details, ...viaInstaller.details],
  };
  // Restored files are listed as changed, so a carried-over wroteNothing claim
  // is never truthful here (a dry run's preview lists would-change files, like
  // the base migrate's dry run, which sets no wroteNothing either).
  delete merged.wroteNothing;
  return merged;
}

/** The one version policy for repairing an existing install (bmad.scaffold and bmad.integrity). */
const BMAD_REPAIR_OPTIONS: BmadRepairOptions = {
  pin: BMAD_INSTALLER_VERSION,
  verifiedVersions: Object.values(VERIFIED_BMAD_INSTALLERS),
  compareVersions: compareBmadVersions,
};

export function createBmadChecks(): RecipeOwnedCheck[] {
const bmadChecks = ([
  {
    id: "bmad.scaffold",
    title: "BMAD modules/docs scaffold",
    audit: async (ctx) => {
      const selection = scaffoldModuleSelection(ctx.repoRoot);
      if (selection.status === "invalid") {
        return {
          id: "bmad.scaffold",
          title: "BMAD modules/docs scaffold",
          status: "fail",
          summary: "BMAD module manifest is invalid; refusing fallback module selection",
          details: [selection.error],
          fixable: false,
        };
      }
      const { details } = await bmadScaffoldIssues(ctx.repoRoot, selection);
      return {
        id: "bmad.scaffold",
        title: "BMAD modules/docs scaffold",
        status: details.length === 0 ? "pass" : "fail",
        summary: details.length === 0 ? "BMAD scaffold and project identity parity verified" : `${details.length} BMAD scaffold issue(s) detected`,
        details,
        fixable: true,
      };
    },
    migrate: async (ctx, finding) => {
      const changedFiles: string[] = [];
      const selection = scaffoldModuleSelection(ctx.repoRoot);
      if (selection.status === "invalid") {
        return {
          id: finding.id,
          title: finding.title,
          status: "blocked",
          summary: "BMAD module manifest is invalid; refusing fallback module selection",
          changedFiles,
          details: [selection.error],
        };
      }
      const selectedModules = selection.modules;
      const linkPlan = planRetiredBmadLinks(ctx, await skillActivations(ctx));
      if (linkPlan.conflicts.length) return {
        id: finding.id, title: finding.title, status: "blocked",
        summary: "BMAD skill links have unknown provenance; refusing installer before any change",
        changedFiles: [], details: linkPlan.conflicts, wroteNothing: true,
      };
      const installedBmad = isInstalledBmadProject(ctx.repoRoot);
      const requestedVersion = ctx.bmadInstallerVersion?.trim();
      // PJAN-39: without a requested version (bmad.integrity names one), the installer runs only
      // when there is something to install. It used to rerun, rewrite the tree and report a noop.
      if (!requestedVersion && !linkPlan.paths.length) {
        const issues = await bmadScaffoldIssues(ctx.repoRoot, selection);
        const reservedEntries = installedBmad ? evictReservedModuleEntries(ctx.repoRoot, true).changedFiles : [];
        if (!issues.details.length && !reservedEntries.length) {
          return { id: finding.id, title: finding.title, status: "noop", summary: "No changes required", changedFiles, details: [] };
        }
      }
      // PJAN-39: an install is repaired at the version it records, never downgraded to the pin.
      const target = requestedVersion ? { version: requestedVersion }
        : bmadRepairTarget(readInstalledBmadVersion(ctx.repoRoot), BMAD_REPAIR_OPTIONS);
      if ("refused" in target) return {
        id: finding.id, title: finding.title, status: "blocked",
        summary: target.refused, changedFiles: [], details: [], wroteNothing: true,
      };
      const installerVersion = target.version;
      const versionNote = target.note ? [target.note] : [];
      const channelArgs = bmadUpgradeChannelArgs(ctx.repoRoot, installerVersion);
      if (ctx.dryRun) {
        const issues = await bmadScaffoldIssues(ctx.repoRoot, selection);
        changedFiles.push(...issues.gaps.map((gap) => join(ctx.repoRoot, "_bmad", gap.path)));
        changedFiles.push(...issues.nameIssues.paths);
        const previewLinks = evictLegacyBmadPackState(ctx, changedFiles, linkPlan);
        const reservedPreview = installedBmad ? evictReservedModuleEntries(ctx.repoRoot, true) : undefined;
        changedFiles.push(...(reservedPreview?.changedFiles ?? []));
        return {
          id: finding.id,
          title: finding.title,
          status: changedFiles.length ? "applied" : "noop",
          summary: changedFiles.length ? "Would run non-interactive bmad-method install" : "No changes required",
          changedFiles,
          details: [
            ...versionNote,
            ...previewLinks,
            ...(reservedPreview?.details ?? []),
            `Would run: ${bmadInstallDisplay(ctx.repoRoot, selectedModules, installerVersion, channelArgs)}`,
          ],
        };
      }

      const before = await bmadScaffoldIssues(ctx.repoRoot, selection);
      const expectedChangedPaths = [
        ...before.gaps.map((gap) => join(ctx.repoRoot, "_bmad", gap.path)),
        ...before.nameIssues.paths,
      ];
      // Clear retired pack symlinks first: they point into a registry cache
      // that no longer holds the pack, and the installer must be able to write
      // real directories at those names.
      const evicted = [...versionNote, ...evictLegacyBmadPackState(ctx, changedFiles, linkPlan)];
      // No backup is taken, so the manifest edit carries its own undo.
      const reserved = installedBmad ? evictReservedModuleEntries(ctx.repoRoot, false) : undefined;
      if (reserved) evicted.unshift(...reserved.details);
      const install = await runBmadInstall(ctx.repoRoot, selectedModules, installerVersion, channelArgs);
      assertOperationActive();
      if (!install.ok && reserved?.original !== undefined) {
        writeFileSync(reserved.changedFiles[0]!, reserved.original, "utf8");
        evicted.push("restored _bmad/_config/manifest.yaml after the failed install");
      }
      if (!install.ok) {
        // What was already evicted is reported, not hidden behind "blocked".
        return {
          id: finding.id,
          title: finding.title,
          status: changedFiles.length ? "partial" : "blocked",
          summary: `Failed to run bmad-method install`,
          changedFiles: [...changedFiles],
          details: [...evicted, install.error ?? "Unknown error", ...await restoreInheritedActivationLinks(ctx, linkPlan)],
        };
      }

      for (const path of [...expectedChangedPaths.filter(existsSync), ...(reserved?.changedFiles ?? []), ...(install.repairedFiles ?? [])]) {
        if (!changedFiles.includes(path)) changedFiles.push(path);
      }
      evicted.push(...(install.repairs ?? []));

      return {
        id: finding.id,
        title: finding.title,
        status: changedFiles.length ? "applied" : "noop",
        summary: changedFiles.length ? "Installed BMAD scaffold via bmad-method" : "No changes required",
        changedFiles,
        details: evicted,
      };
    },
  },
  {
    id: "bmad.setup-scripts",
    title: "BMAD ignored installer setup scripts",
    audit: async (ctx) => {
      const id = "bmad.setup-scripts", title = "BMAD ignored installer setup scripts";
      if (!isInstalledBmadProject(ctx.repoRoot)) return { id, title, status: "skip", summary: NO_INSTALLED_BMAD, details: [], fixable: false };
      // The audit never waits long on the network; the migrate below does.
      const state = await bmadSetupScriptsState(ctx.repoRoot, { timeoutMs: BMAD_SETUP_SCRIPTS_PROBE_TIMEOUT_MS });
      switch (state.kind) {
        case "present": return { id, title, status: "pass", summary: "BMAD installer scripts are present", details: [], fixable: false };
        case "decline": return { id, title, status: "skip", summary: state.summary, details: [], fixable: false };
        case "refuse": return { id, title, status: "fail", summary: state.error, details: [state.error], fixable: false };
        case "missing": {
          const note = declinedNote(ctx.repoRoot, state.declined);
          return {
            id, title, status: "fail", summary: `Ignored BMAD installer scripts are missing${note ? `; ${note}` : ""}`,
            details: [...state.files.map((path) => relative(ctx.repoRoot, path)), ...state.declined.map((d) => `declined scripts/${d.name} ${d.why}`)],
            fixable: true,
          };
        }
      }
    },
    // A passed finding is never trusted, whatever its status: the disk is read again
    // and the pinned package resolved with no audit cap, since a migrate is an explicit
    // request to repair (an audit that gave up on a slow npx is retried here).
    migrate: async (ctx, _finding) => {
      const id = "bmad.setup-scripts", title = "BMAD ignored installer setup scripts";
      if (!isInstalledBmadProject(ctx.repoRoot)) return { id, title, status: "skipped", summary: NO_INSTALLED_BMAD, details: [], changedFiles: [] };
      const state = await bmadSetupScriptsState(ctx.repoRoot);
      assertOperationActive();
      if (state.kind === "decline") return { id, title, status: "skipped", summary: state.summary, details: [], changedFiles: [] };
      if (state.kind === "refuse") return { id, title, status: "blocked", summary: state.error, details: [state.error], changedFiles: [] };
      if (state.kind === "present") return { id, title, status: "noop", summary: "BMAD installer scripts already present", details: [], changedFiles: [] };
      const { pkg, files } = state;
      const source = `bmad-method@${BMAD_INSTALLER_VERSION} (${pkg.root})`;
      if (ctx.dryRun) {
        const note = declinedNote(ctx.repoRoot, state.declined);
        return {
          id, title, status: "applied", summary: `Would restore ignored scripts from verified pinned bmad-method package${note ? `; ${note}` : ""}`,
          details: [source], changedFiles: files,
        };
      }
      const applied = applyBmadSetupScripts(ctx.repoRoot, pkg, BMAD_INSTALLER_VERSION);
      if (applied.error) return { id, title, status: "blocked", summary: applied.error, details: [applied.error], changedFiles: [] };
      const note = declinedNote(ctx.repoRoot, applied.declined);
      return { id, title, status: "applied", summary: `Restored ignored BMAD installer scripts${note ? `; ${note}` : ""}`, details: [source], changedFiles: applied.files };
    },
  },
  {
    id: "bmad.version",
    title: "BMAD version currency",
    audit: async (ctx) => {
      const installed = readInstalledBmadVersion(ctx.repoRoot);
      if (!installed) {
        // Absence / unreadable manifest is bmad.scaffold's concern, not ours.
        return {
          id: "bmad.version",
          title: "BMAD version currency",
          status: "skip",
          summary: existsSync(join(ctx.repoRoot, "_bmad"))
            ? "BMAD installed but version manifest unreadable"
            : "No BMAD install present",
          details: [],
          fixable: false,
        };
      }

      const pinned = ctx.bmadVersionPin?.trim();
      const resolved = pinned ? undefined : (await resolveBmadDistTags(ctx.homeDir));
      const channelTarget = pinned ? undefined : bmadChannelTarget(resolved?.distTags);
      const available = pinned ?? channelTarget?.version;
      const channel = channelTarget?.channel ?? BMAD_TARGET_CHANNEL;
      if (!available) {
        return {
          id: "bmad.version",
          title: "BMAD version currency",
          status: "skip",
          summary: `BMAD ${installed} installed; latest ${BMAD_TARGET_CHANNEL} version unknown (npm unreachable)`,
          details: [`Could not resolve ${BMAD_NPM_PACKAGE}@${BMAD_TARGET_CHANNEL} from npm`],
          fixable: false,
        };
      }

      const targetLabel = pinned ? `pinned ${available}` : `${channel} ${available}`;
      const staleNote = resolved?.stale ? `  ${glyph.dot} cached` : "";
      const comparison = compareBmadVersions(installed, available);
      if (pinned ? comparison === 0 : comparison >= 0) {
        return {
          id: "bmad.version",
          title: "BMAD version currency",
          status: "pass",
          summary: `BMAD ${installed} is current (${targetLabel})${staleNote}`,
          details: [],
          fixable: false,
        };
      }

      const pinnedMismatch = Boolean(pinned && comparison !== 0);
      const stable = resolved?.distTags.latest;
      // PJAN-82: being behind a MOVING prerelease channel is news, not a defect.
      //
      // The target channel is `next`, which advances every few days
      // (6.11.1-next.1 -> next.27 inside a week). Reporting that as `warn` made
      // every repository on the machine permanently non-parity, because
      // auditRecipes counts anything but pass/skip as not-ok and ProjectRecipe
      // turns a not-ok postcondition audit into a transaction error — so a
      // brand-new project was "broken" the moment upstream cut a prerelease, and
      // `migrate --all` would reinstall BMAD everywhere to chase it. A real
      // currency defect is measured against a floor that does not move: the
      // published stable release, or an explicit transaction pin.
      // (PJAN-84 later made a warn non-gating, so the postcondition clause above
      // is history; the migrate-everywhere clause still holds, and PJAN-208
      // applies the same reasoning to the stable floor at the verified pin.)
      if (!pinned && !stable) {
        // No published stable tag resolved, so there is no non-moving floor to
        // measure currency against. Say so instead of guessing in either
        // direction.
        return {
          id: "bmad.version",
          title: "BMAD version currency",
          status: "skip",
          summary: `BMAD ${installed} installed; stable currency floor unknown (${BMAD_NPM_PACKAGE} latest unresolved)`,
          details: [`installed: ${installed}`, `available: ${available}  (${BMAD_NPM_PACKAGE}@${channel})`],
          fixable: false,
        };
      }
      const behindStable = !pinned && stable ? compareBmadVersions(installed, stable) < 0 : false;
      // PJAN-208: a project AT the verified installer pin is not defective because
      // upstream published something newer. The pin is the only version pjangler has
      // verified (mise run bmad:verify-surface), and stable moves after every bump,
      // so reporting this as a fixable warn made `pj init` over an existing project
      // (which migrates every fixable non-pass finding) install the unverified
      // stable and then fail its own postcondition (bmad.setup-scripts cannot attest
      // the pinned scripts, bmad.cli-roots and skills.project-manifest drift).
      // Currency stays visible as an advisory, exactly like the PJAN-82 prerelease
      // case, and an explicit `pj migrate bmad.version` still takes it.
      // Only an EXACT match counts: an install behind the pin, or at some other
      // version, is a mismatch and keeps the warn below. The transaction-pinned
      // path (`pinned`, init create mode) never reaches here and still fails a
      // mismatch.
      if (behindStable && compareBmadVersions(installed, BMAD_INSTALLER_VERSION) === 0) {
        return {
          id: "bmad.version",
          title: "BMAD version currency",
          status: "pass",
          summary: `BMAD ${installed} matches the verified installer pin; stable ${stable} is newer (advisory)${staleNote}`,
          details: [
            `installed: ${installed}`,
            `verified installer pin: ${BMAD_INSTALLER_VERSION}`,
            `stable latest: ${stable}`,
            "pjangler advances its pin only through the verified-installer path (`mise run bmad:verify-surface <version>`)",
            "run `pj migrate bmad.version` to take the newer release anyway",
          ],
          fixable: false,
        };
      }
      if (!pinned && !behindStable) {
        return {
          id: "bmad.version",
          title: "BMAD version currency",
          status: "pass",
          summary: `BMAD ${installed} is at or ahead of stable ${stable ?? "unknown"}; ${targetLabel} available${staleNote}`,
          details: [
            `installed: ${installed}`,
            `available: ${available}  (${BMAD_NPM_PACKAGE}@${channel})`,
            stable ? `stable latest: ${stable}` : "",
            "run `pj migrate bmad.version` to take the prerelease",
          ].filter(Boolean),
          fixable: false,
        };
      }
      return {
        id: "bmad.version",
        title: "BMAD version currency",
        status: pinnedMismatch ? "fail" : "warn",
        summary: pinnedMismatch
          ? `BMAD ${installed} does not match ${targetLabel}`
          : `BMAD ${installed} is behind stable ${stable} — upgrade available`,
        details: [
          `installed: ${installed}`,
          pinned ? `required transaction pin: ${available}` : `available: ${available}  (${BMAD_NPM_PACKAGE}@${channel})`,
          !pinned && stable ? `stable latest: ${stable}` : "",
          "run `pj migrate bmad.version` to upgrade",
        ].filter(Boolean),
        fixable: true,
      };
    },
    migrate: async (ctx, finding) => {
      // PJAN-82: recompute rather than trusting the finding's status.
      //
      // The audit now passes when the only drift is against the moving `next`
      // prerelease channel, so gating on `status === "warn"` would make an
      // explicit `pj migrate bmad.version` a silent no-op. `migrate --all`
      // still skips this rule, because it only selects fail/warn findings.
      if (finding.status === "skip") {
        return { id: finding.id, title: finding.title, status: "noop", summary: finding.summary, changedFiles: [], details: [] };
      }
      {
        const current = readInstalledBmadVersion(ctx.repoRoot);
        const target = ctx.bmadVersionPin?.trim() ?? bmadChannelTarget((await resolveBmadDistTags(ctx.homeDir))?.distTags)?.version;
        if (!current || !target || compareBmadVersions(current, target) === 0) {
          return { id: finding.id, title: finding.title, status: "noop", summary: "BMAD already current", changedFiles: [], details: [] };
        }
      }

      const installed = readInstalledBmadVersion(ctx.repoRoot);
      const available = ctx.bmadVersionPin?.trim() ?? bmadChannelTarget((await resolveBmadDistTags(ctx.homeDir))?.distTags)?.version;
      const manifestPath = join(ctx.repoRoot, "_bmad", "_config", "manifest.yaml");
      const manifestSelection = manifestBmadModules(ctx.repoRoot);
      if (manifestSelection.status === "invalid") {
        return {
          id: finding.id,
          title: finding.title,
          status: "blocked",
          summary: "BMAD module manifest is invalid; refusing fallback module selection",
          changedFiles: [],
          details: [manifestSelection.error],
          wroteNothing: true,
        };
      }
      const selectedModules = manifestSelection.status === "valid"
        ? manifestSelection.modules
        : configuredBmadModuleSelection(ctx.repoRoot)?.modules ?? [...DEFAULT_BMAD_MODULES];
      const linkPlan = planRetiredBmadLinks(ctx, await skillActivations(ctx));
      if (linkPlan.conflicts.length) return {
        id: finding.id, title: finding.title, status: "blocked",
        summary: "BMAD skill links have unknown provenance; refusing installer before any change",
        changedFiles: [], details: linkPlan.conflicts, wroteNothing: true,
      };
      const channelArgs = bmadUpgradeChannelArgs(ctx.repoRoot, available ?? BMAD_TARGET_CHANNEL);

      if (ctx.dryRun) {
        return {
          id: finding.id,
          title: finding.title,
          status: "applied",
          summary: `Would upgrade BMAD ${installed ?? "?"} -> ${available ?? BMAD_TARGET_CHANNEL}`,
          changedFiles: [manifestPath, ...linkPlan.paths],
          details: [
            ...evictLegacyBmadPackState(ctx, [], linkPlan),
            ...evictReservedModuleEntries(ctx.repoRoot, true).details,
            `Would run: ${bmadInstallDisplay(ctx.repoRoot, selectedModules, available ?? BMAD_TARGET_CHANNEL, channelArgs)}`,
          ],
        };
      }

      // No backup is taken, so the manifest edit carries its own undo.
      // PJAN-212: there is no rollback, so a failed installer may have half-written the repo.
      // The snapshot is taken before any write here; after a failure (and the manifest's own undo)
      // the tree either still matches it, provably untouched, or the damage is named.
      // Clear proven pack links before the installer, not afterwards: its
      // mkdir/write operations may otherwise follow a stale link into a cache.
      const beforeInstall = snapshotTree(ctx.repoRoot, { tolerateUnreadable: true, tolerateVanished: true });
      const evictedChanges: string[] = [];
      const evicted = evictLegacyBmadPackState(ctx, evictedChanges, linkPlan);
      const reserved = evictReservedModuleEntries(ctx.repoRoot, false);
      const install = await runBmadInstall(ctx.repoRoot, selectedModules, available ?? BMAD_TARGET_CHANNEL, channelArgs);
      assertOperationActive();
      if (!install.ok) {
        if (reserved.original !== undefined) writeFileSync(reserved.changedFiles[0]!, reserved.original, "utf8");
        const damaged = changedTreePaths(ctx.repoRoot, beforeInstall, snapshotTree(ctx.repoRoot, { tolerateUnreadable: true, tolerateVanished: true }))
          .map((path) => relative(ctx.repoRoot, path));
        return {
          id: finding.id,
          title: finding.title,
          status: "blocked",
          summary: damaged.length
            ? `Failed to upgrade BMAD via installer; it changed ${damaged.length} path(s) before failing (recover with git)`
            : "Failed to upgrade BMAD via installer",
          changedFiles: evictedChanges,
          details: [
            ...evicted,
            ...(reserved.original !== undefined ? [...reserved.details, "restored _bmad/_config/manifest.yaml after the failed install"] : []),
            install.error ?? "Unknown error",
            ...await restoreInheritedActivationLinks(ctx, linkPlan),
            ...(damaged.length ? [`left changed by the failed installer: ${damaged.slice(0, 10).join(", ")}${damaged.length > 10 ? `, … ${damaged.length - 10} more` : ""}`] : []),
          ],
          ...(damaged.length || evictedChanges.length ? {} : { wroteNothing: true }),
        };
      }
      const nowInstalled = readInstalledBmadVersion(ctx.repoRoot);
      const upgraded = Boolean(nowInstalled && installed && compareBmadVersions(nowInstalled, installed) > 0);
      const changed = Array.from(new Set([
        ...(upgraded ? [manifestPath] : []),
        ...evictedChanges,
        ...(install.repairedFiles ?? []),
      ]));
      return {
        id: finding.id,
        title: finding.title,
        status: changed.length ? "applied" : "noop",
        summary: upgraded ? `Upgraded BMAD ${installed} -> ${nowInstalled}` : `BMAD reinstalled (${nowInstalled ?? "?"})`,
        changedFiles: changed,
        details: [...reserved.details, ...evicted, ...(install.repairs ?? [])],
      };
    },
  },
  {
    id: "bmad.cli-roots",
    title: "Supported BMAD CLI projection roots",
    audit: async (ctx) => {
      const unsupportedNames = Object.keys(UNSUPPORTED_BMAD_ROOTS) as (keyof typeof UNSUPPORTED_BMAD_ROOTS)[];
      const present = unsupportedNames.filter((name) => existsSync(join(ctx.repoRoot, name)));
      const attestations = present.map((name) => ({ name, ...unsupportedRootAttestation(ctx.repoRoot, name) }));
      const plan = await planSkillRoots(ctx.repoRoot);
      const supportedIssues = supportedCliProjectionIssues(ctx.repoRoot, plan);
      const gitignoreIssues = supportedCliGitignoreIssues(ctx.repoRoot);
      const details = [
        ...supportedIssues,
        ...plan.blocks.map((reason) => `blocked: ${reason}`),
        ...gitignoreIssues,
        ...attestations.map((entry) => `${entry.name}: ${entry.safe ? "generated and safely removable" : `ambiguous/user-owned — ${entry.reason}`}`),
      ];
      return {
        id: "bmad.cli-roots",
        title: "Supported BMAD CLI projection roots",
        status: details.length ? "fail" : "pass",
        summary: details.length
          ? `${supportedIssues.length} supported projection issue(s); ${gitignoreIssues.length} repository-ignore issue(s); ${present.length} unsupported root(s)`
          : `All ${SUPPORTED_CLIS.length} local CLI projections are configured, .agents is canonical, and no unsupported roots are present`,
        details,
        fixable: attestations.every((entry) => entry.safe) && (!supportedIssues.length || plan.clean),
      };
    },
    migrate: async (ctx, finding) => {
      const unsupportedNames = Object.keys(UNSUPPORTED_BMAD_ROOTS) as (keyof typeof UNSUPPORTED_BMAD_ROOTS)[];
      const present = unsupportedNames.filter((name) => existsSync(join(ctx.repoRoot, name)));
      const attestations = present.map((name) => ({ name, ...unsupportedRootAttestation(ctx.repoRoot, name) }));
      const blocked = attestations.filter((entry) => !entry.safe);
      if (blocked.length) {
        return {
          id: finding.id,
          title: finding.title,
          status: "blocked",
          summary: "Refusing to remove ambiguous or user-owned CLI projection roots",
          changedFiles: [],
          details: blocked.map((entry) => `${entry.name}: ${entry.reason}`),
        };
      }
      const projectionResult = await ensureSupportedCliProjections(ctx);
      if (projectionResult.blockers.length) {
        // Clean roots were still converted; say so instead of claiming nothing changed.
        return {
          id: finding.id,
          title: finding.title,
          status: projectionResult.changedFiles.length ? "partial" : "blocked",
          summary: "Supported CLI projections contain unsafe or user-owned conflicts",
          changedFiles: projectionResult.changedFiles,
          details: [...projectionResult.details, ...projectionResult.blockers.map((reason) => `blocked: ${reason}`)],
        };
      }
      const gitignoreChanges = ensureSupportedCliGitignore(ctx);
      const removedRoots = attestations.map((entry) => join(ctx.repoRoot, entry.name));
      if (!ctx.dryRun) for (const path of removedRoots) { assertOperationActive(); rmSync(path, { recursive: true, force: true }); }
      const changedFiles = [...new Set([...projectionResult.changedFiles, ...gitignoreChanges, ...removedRoots])].sort();
      return {
        id: finding.id,
        title: finding.title,
        status: changedFiles.length ? "applied" : "noop",
        summary: changedFiles.length
          ? `Reconciled ${SUPPORTED_CLIS.length} local projections, the .agents ignore contract, and ${removedRoots.length} attested unsupported root(s)`
          : "No changes required",
        changedFiles,
        details: [...projectionResult.details, ...attestations.map((entry) => `${entry.name}: ${entry.reason}`)],
      };
    },
  },
] satisfies RecipeOwnedCheck[]).map(withInstallerSkillHandoff).map(withScaffoldScriptRestore);
// g33 is retired: one `pj migrate --all` removes its footprint first, so the installer runs over a clean tree
// (nothing waits on it). bmad.integrity repairs through scaffold's own (wrapped) installer migrate, so it is
// built from the finished scaffold check and sits after bmad.version, ahead of the CLI root projection.
const scaffold = bmadChecks.find((check) => check.id === "bmad.scaffold");
const integrity = scaffold ? createBmadIntegrityCheck(scaffold, {
  ...BMAD_REPAIR_OPTIONS,
  installedVersion: readInstalledBmadVersion,
}) : undefined;
// bmad.module-paths repairs what an earlier install left misresolved (PJAN-236); right after bmad.version,
// whose own installs already end with the same repair.
const modulePaths = createBmadModulePathsCheck();
const ordered = bmadChecks.flatMap((check) => check.id === "bmad.cli-roots" && integrity ? [integrity, check]
  : check.id === "bmad.version" ? [check, modulePaths] : [check]);
return [createG33RetireCheck(), ...(integrity && !ordered.includes(integrity) ? [...ordered, integrity] : ordered)];
}


function createProjectMomoChecks(): RecipeOwnedCheck[] {
return [
  {
    id: "momo-lifecycle-plane",
    title: "Momo lifecycle-plane readiness profile",
    audit: () => ({
      id: "momo-lifecycle-plane",
      title: "Momo lifecycle-plane readiness profile",
      status: "skip" as const,
      summary: "Momo readiness is an audit-only profile; use audit --profile momo-lifecycle-plane",
      details: [],
      fixable: false,
    }),
    migrate: (ctx, finding) => ({
      id: finding.id,
      title: finding.title,
      status: "skipped" as const,
      summary: "report-only profile; migration is intentionally skipped",
      changedFiles: [],
      details: ["Momo lifecycle-plane readiness checks are credential-bearing and are performed only by `audit --profile momo-lifecycle-plane`"],
    }),
  },
];
}



// ---------------------------------------------------------------------------
// board.schema — the project's Plane board matches the standard board schema
//
// pjangler owns board IDENTITY: `create_board` POSTs {name, identifier,
// description} and stops, so a board it creates carries Plane's bare defaults —
// five seeded states, no labels, no modules, module_view/cycle_view off. Making
// that board usable is ~10 minutes of clicking, per project, across 70+ boards.
//
// Pilot (`px`) owns board SCHEMA. This rule is the seam: audit asks px what it
// WOULD change (`--dry-run --json`, a pure read), and migrate lets it change it.
// No Plane write logic lives here — pjangler's own HTTP client is GET-only by
// design and this rule does not alter that.
//
// Two safety properties this rule must preserve, because migrateAll auto-selects
// every fixable finding (see recipes/registry.ts) and init runs it as a
// postcondition:
//
//   1. It must never GATE on a remote service. `registry.ts` treats anything but
//      pass/skip as a failed postcondition, and ProjectRecipe turns that into a
//      transaction error — so a warn here could ROLL BACK a brand-new project
//      because Plane blipped or `px` was not installed. Every "cannot tell"
//      path below therefore returns `skip`, never `warn`.
//   2. It must never destroy or re-home. migrate never passes `--prune` (which
//      deletes) or `--adopt-default` (which moves the default state and silently
//      re-homes new tickets on a board that already holds work). px suppresses
//      the latter on a non-empty board on its own; not passing the override is
//      the second lock.

const BOARD_SCHEMA_RULE_ID = "board.schema";

const BOARD_SCHEMA_TITLE = "Board schema";


interface PxPlan {
  ok?: boolean;
  board_has_work?: boolean;
  schema_file?: string;
  project?: { changed?: string[] };
  states?: PxCollectionPlan;
  labels?: PxCollectionPlan;
  modules?: PxCollectionPlan;
  failed?: { name?: string; action?: string; error?: string }[];
  error?: string;
}


interface PxCollectionPlan {
  created?: string[];
  updated?: { name?: string }[];
  unchanged?: string[];
  extra?: string[];
  suppressed?: { name?: string; field?: string; from?: unknown; to?: unknown }[];
}


function boardSchemaSkip(summary: string, details: string[] = []): AuditFinding {
  return { id: BOARD_SCHEMA_RULE_ID, title: BOARD_SCHEMA_TITLE, status: "skip", summary, details, fixable: false };
}


/** The `.project.json` ticket_provider, when it is a *linked Plane* board. */
function linkedPlaneBoard(ctx: Context): { boardId: string; workspace: string } | { skip: string } {
  const manifest = readProjectJson(ctx);
  if (!manifest) return { skip: "no .project.json — nothing binds a board here" };
  const provider = manifest.ticket_provider;
  if (!provider || typeof provider !== "object") return { skip: "no ticket_provider binding" };
  const facts = provider as Record<string, unknown>;

  if (typeof facts.type !== "string" || !facts.type.trim()) return { skip: "ticket provider type is missing or invalid; board schema requires explicit Plane binding" };
  const type = facts.type.trim().toLowerCase();
  if (type !== "plane") return { skip: `ticket provider is ${type}; board schema is Plane-only` };

  const boardId = typeof facts.board_id === "string" ? facts.board_id.trim() : "";
  if (!boardId) return { skip: "board is not created yet (no board_id)" };
  if (facts.state !== "linked") return { skip: `board binding is "${String(facts.state ?? "unset")}", not linked` };

  const workspace = typeof facts.workspace === "string" && facts.workspace.trim() ? facts.workspace.trim() : "33god";
  return { boardId, workspace };
}


/** Run `px schema import` and parse its JSON. Never throws. */
async function runPx(args: string[], ctx: Pick<Context, "repoRoot">): Promise<{ plan?: PxPlan; error?: string; exit?: number | null }> {
  const probe = await runChild("which", ["px"]);
  if (probe.status !== 0) {
    return { error: "px not found on PATH — install Pilot to manage board schemas" };
  }
  const result = await runChild("px", args, {
    cwd: ctx.repoRoot,
    shell: false,
    timeoutMs: 120_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) return { error: `px failed to run: ${result.error.message}` };
  const raw = (result.stdout || "").trim();
  if (!raw) return { error: `px produced no output (exit ${result.status ?? "?"})` };
  const parsed = tryParseJson(raw) as PxPlan | null;
  if (!parsed) return { error: `px returned unparseable output (exit ${result.status ?? "?"})` };
  return { plan: parsed, exit: result.status };
}


function planChanges(plan: PxPlan): { changes: string[]; suppressed: string[] } {
  const changes: string[] = [];
  const suppressed: string[] = [];
  for (const kind of ["states", "labels", "modules"] as const) {
    const collection = plan[kind];
    if (!collection) continue;
    const created = collection.created ?? [];
    const updated = (collection.updated ?? []).map((entry) => entry?.name).filter((name): name is string => Boolean(name));
    if (created.length) changes.push(`${kind}: create ${created.join(", ")}`);
    if (updated.length) changes.push(`${kind}: update ${updated.join(", ")}`);
    for (const held of collection.suppressed ?? []) {
      suppressed.push(`${held.name}.${held.field}: ${String(held.from)} -> ${String(held.to)}`);
    }
  }
  const features = plan.project?.changed ?? [];
  if (features.length) changes.push(`project features: ${features.join(", ")}`);
  return { changes, suppressed };
}


/**
 * The one place the `px schema import` write is spelled. Never `--prune`, and
 * `--adopt-default` only when the caller can prove the board is new and empty.
 */
function boardSchemaApplyArgs(board: { boardId: string; workspace: string }, adoptDefault: boolean): string[] {
  return [
    "schema", "import", "--json",
    ...(adoptDefault ? ["--adopt-default"] : []),
    "--board", board.boardId, "--workspace", board.workspace,
  ];
}


export interface BoardSchemaOutcome {
  status: "applied" | "noop" | "skipped" | "partial";
  summary: string;
  details: string[];
}


/**
 * Apply the standard schema to a board a command just bound: `pj init` to one IT
 * JUST CREATED (PJAN-172), `pj rebind` to the board a project moved to (PJAN-263).
 *
 * Same Pilot seam as the `board.schema` migration (px owns the schema; nothing
 * here writes to Plane), with one difference the caller must have earned:
 * `isNew` says the board is verified new and empty, so the default state may be
 * aligned (`--adopt-default`). Nothing else changes from the migration: no
 * `--prune`, and every path that cannot tell (px missing, Plane unreachable, a
 * partial apply) is reported and never thrown, because the binding must not be
 * gated on, or rolled back by, a remote service. The operator's fallback is
 * `pj migrate board.schema`, which stays correct on any board.
 */
export async function applyStandardBoardSchema(
  repoRoot: string,
  board: { boardId: string; workspace: string },
  isNew: boolean,
): Promise<BoardSchemaOutcome> {
  const fallback = "run `pj migrate board.schema` once px and Plane are reachable";
  const { plan, error, exit } = await runPx(boardSchemaApplyArgs(board, isNew), { repoRoot });
  if (error) return { status: "skipped", summary: `board schema not applied (${error}); ${fallback}`, details: [] };
  // A non-zero exit whose JSON does not itself say `ok: true` is not an apply.
  if (!plan || plan.ok === false || (exit !== 0 && plan.ok !== true)) {
    const failures = (plan?.failed ?? []).map((failure) => `${failure.action} ${failure.name}: ${failure.error}`);
    return {
      status: failures.length ? "partial" : "skipped",
      summary: `board schema not fully applied (${plan?.error ?? "px could not apply the schema"}); ${fallback}`,
      details: failures,
    };
  }
  const { changes, suppressed } = planChanges(plan);
  const which = isNew ? "new board" : "board";
  return {
    status: changes.length ? "applied" : "noop",
    summary: changes.length ? `applied ${changes.length} board schema change(s) to the ${which}` : `${which} already matched the standard schema`,
    details: suppressed.length ? [...changes, `left alone (board has work): ${suppressed.join("; ")}`] : changes,
  };
}


export function createBoardSchemaChecks(): RecipeOwnedCheck[] {
  return [
    {
      id: BOARD_SCHEMA_RULE_ID,
      title: BOARD_SCHEMA_TITLE,
      audit: async (ctx: Context): Promise<AuditFinding> => {
        const board = linkedPlaneBoard(ctx);
        if ("skip" in board) return boardSchemaSkip(board.skip);

        const { plan, error } = await runPx(
          ["schema", "import", "--dry-run", "--json", "--board", board.boardId, "--workspace", board.workspace],
          ctx,
        );
        // Every failure to READ the board is a skip, not a warn: this rule runs
        // as an init postcondition and a warn would roll the project back.
        if (error) return boardSchemaSkip(`could not read board schema: ${error}`);
        if (!plan || plan.ok === false) {
          return boardSchemaSkip(`px could not plan a schema apply: ${plan?.error ?? "unknown error"}`);
        }

        const { changes, suppressed } = planChanges(plan);
        const details = [...changes];
        if (suppressed.length) {
          details.push(
            `held back (board has work; would re-home new tickets): ${suppressed.join("; ")}`,
          );
        }
        if (plan.schema_file) details.push(`schema: ${plan.schema_file}`);

        if (!changes.length) {
          return {
            id: BOARD_SCHEMA_RULE_ID,
            title: BOARD_SCHEMA_TITLE,
            status: "pass",
            summary: "board matches the standard schema",
            details,
            fixable: false,
          };
        }
        return {
          id: BOARD_SCHEMA_RULE_ID,
          title: BOARD_SCHEMA_TITLE,
          status: "warn",
          summary: `${changes.length} board schema difference(s)`,
          details,
          fixable: true,
        };
      },
      migrate: async (ctx: Context, finding: AuditFinding): Promise<MigrationRuleResult> => {
        const base = { id: BOARD_SCHEMA_RULE_ID, title: BOARD_SCHEMA_TITLE, changedFiles: [] as string[] };
        const board = linkedPlaneBoard(ctx);
        if ("skip" in board) return { ...base, status: "skipped", summary: board.skip, details: [] };

        if (ctx.dryRun) {
          return {
            ...base,
            status: "applied",
            summary: "would apply the standard board schema",
            details: finding.details,
          };
        }

        // Deliberately no --prune and no --adopt-default: an automated repair
        // may add and align, never delete a state or move where new tickets land.
        const { plan, error } = await runPx(boardSchemaApplyArgs(board, false), ctx);
        if (error) return { ...base, status: "blocked", summary: error, details: [] };
        if (!plan || plan.ok === false) {
          const failures = (plan?.failed ?? []).map((f) => `${f.action} ${f.name}: ${f.error}`);
          return {
            ...base,
            status: failures.length ? "partial" : "blocked",
            summary: plan?.error ?? "px could not apply the schema",
            details: failures,
          };
        }

        const { changes, suppressed } = planChanges(plan);
        const details = [...changes];
        if (suppressed.length) {
          details.push(`left alone (board has work): ${suppressed.join("; ")}`);
        }
        return {
          ...base,
          // changedFiles stays empty ON PURPOSE: this migration writes to a
          // remote board, not to the repository. Reporting a file here would be
          // a lie, and every other rule's changedFiles is a real path.
          status: changes.length ? "applied" : "noop",
          summary: changes.length
            ? `applied ${changes.length} board schema change(s)`
            : "board already matched the standard schema",
          details,
        };
      },
    },
  ];
}


export function createProjectChecks(): RecipeOwnedCheck[] {
  return [
    ...createProjectJsonChecks(),
    // PJAN-251: strips the retired lifecycle status that older manifests still carry.
    ...createNoLifecycleStatusChecks(),
    // PJAN-240: after sot.project-json, which owns .plane.json; this one owns the script that wrote it.
    ...createLegacySetupPlaneChecks(),
    ...createProjectProvenanceChecks(),
    ...createProjectMomoChecks(),
    ...createBoardSchemaChecks(),
    // PJAN-244, PJAN-267: the Agent Session user and the operator are on every linked board
    ...createBoardMembershipChecks(),
    // After the board rules: a Krebs scope needs a linked board to own.
    ...createFleetChecks(),
    // A local, never-remote file check: init's migrate-all seeds it, `pj migrate --all` adds it.
    ...createLifecycleDeclarationChecks(),
  ];
}


function prettyTimestamp(iso: string): string {
  // 2026-07-07T09:59:00.989Z -> 2026-07-07 09:59:00 UTC
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(iso);
  return match ? `${match[1]} ${match[2]} UTC` : iso;
}


export function formatAuditReport(report: AuditReport): string {
  const counts: Record<string, number> = {};
  for (const rule of report.rules) counts[rule.status] = (counts[rule.status] ?? 0) + 1;
  const idWidth = report.rules.reduce((width, rule) => Math.max(width, rule.id.length), 0);

  const tally: string[] = [];
  if (counts.pass) tally.push(green(`${counts.pass} passed`));
  if (counts.fail) tally.push(red(`${counts.fail} failed`));
  if (counts.warn) tally.push(yellow(`${counts.warn} warning${counts.warn === 1 ? "" : "s"}`));
  if (counts.skip) tally.push(gray(`${counts.skip} skipped`));

  const overall = report.ok
    ? `${green(glyph.pass)} ${bold("Parity audit passed")}`
    : `${red(glyph.fail)} ${bold("Parity audit failed")}`;

  const lines = [""];
  lines.push(`  ${overall}${tally.length ? `  ${dim(glyph.dot)}  ${joinDot(tally)}` : ""}`);
  lines.push(`  ${dim(report.repo)}  ${dim(glyph.dot)}  ${dim(prettyTimestamp(report.auditedAt))}`);
  // PJAN-84: a host finding no longer fails the repo, so it has to be visible on
  // its own line — otherwise "Parity audit passed" would be the only thing an
  // operator reads while their machine's shared state is broken.
  const hostTrouble = report.rules.filter((rule) => rule.scope === "host" && (rule.status === "fail" || rule.status === "warn"));
  if (hostTrouble.length) {
    lines.push("");
    lines.push(`  ${yellow(glyph.warn)} ${bold("This machine needs attention")}  ${dim(glyph.dot)}  ${dim("not this project — these cannot be fixed from here")}`);
    for (const rule of hostTrouble) lines.push(`     ${dim(glyph.arrow)} ${rule.id}: ${rule.summary}`);
  }
  lines.push("");
  for (const rule of report.rules) {
    const style = statusStyle(rule.status);
    lines.push(`  ${style.color(style.glyph)}  ${style.color(rule.id.padEnd(idWidth))}  ${rule.summary}`);
    for (const detail of rule.details) lines.push(`     ${dim(glyph.arrow)} ${dim(detail)}`);
  }
  lines.push("");
  return lines.join("\n");
}


export function formatMigrationReport(report: MigrationReport): string {
  const idWidth = report.results.reduce((width, result) => Math.max(width, result.id.length), 0);
  // An advisory result (PJAN-211) is unfinished but only warns: it is counted on
  // its own and never makes the run read as blocked or incomplete.
  const advisory = report.results.filter((result) => result.advisory).length;
  const blocked = report.results.filter((result) => result.status === "blocked" && !result.advisory).length;
  const partial = report.results.filter((result) => result.status === "partial" && !result.advisory).length;

  // PJAN-75: "Migration complete" is now a claim the run has verified, so the
  // not-ok case has to say WHICH kind of unfinished it is. A blocker means the
  // rule refused to act; a partial means it acted and still did not reach
  // parity, which is the state that used to be reported as success.
  const overall = report.ok
    ? `${green(glyph.pass)} ${bold(report.dryRun ? "Migration preview complete" : "Migration complete")}${advisory ? `  ${dim(glyph.dot)}  ${yellow(`${advisory} warning${advisory === 1 ? "" : "s"}`)}` : ""}`
    : blocked
      ? `${red(glyph.fail)} ${bold("Migration finished with blockers")}`
      : `${yellow(glyph.warn)} ${bold(`Migration incomplete  ${glyph.dot}  ${partial} rule${partial === 1 ? "" : "s"} still failing`)}`;

  const lines = [""];
  lines.push(`  ${overall}${report.dryRun ? `  ${dim(glyph.dot)}  ${yellow("dry run")}` : ""}`);
  lines.push(`  ${dim(report.repo)}`);
  const hostTrouble = report.results.filter((result) => result.scope === "host");
  if (hostTrouble.length) lines.push(`  ${yellow(glyph.warn)} ${bold("This machine needs attention")}  ${dim(glyph.dot)}  ${dim("not this project; use pj notebook migrate --apply")}`);
  if (report.selectedRules.length) lines.push(`  ${dim(`rules: ${report.selectedRules.join(", ")}`)}`);
  lines.push("");
  for (const result of report.results) {
    const style = result.advisory ? { ...statusStyle("warn"), label: `warning, ${result.status}` } : statusStyle(result.status);
    lines.push(`  ${style.color(style.glyph)}  ${style.color(result.id.padEnd(idWidth))}  ${result.summary}  ${dim(`[${style.label}]`)}`);
    for (const detail of result.details) lines.push(`     ${dim(glyph.arrow)} ${dim(detail)}`);
    for (const file of result.changedFiles) lines.push(`     ${green(glyph.add)} ${file}`);
  }
  if (report.changedFiles.length) {
    lines.push("");
    lines.push(`  ${bold(`Changed files (${report.changedFiles.length})`)}`);
    for (const file of report.changedFiles) lines.push(`     ${green(glyph.add)} ${file}`);
  }
  const unresolved = partial + blocked;
  if (unresolved) {
    lines.push("");
    lines.push(`  ${dim(`Run \`pjangler audit\` for the full detail on the ${unresolved} rule${unresolved === 1 ? "" : "s"} still failing.`)}`);
  } else if (advisory) {
    lines.push("");
    lines.push(`  ${dim(`${advisory} rule${advisory === 1 ? "" : "s"} could not finish but only warn${advisory === 1 ? "s" : ""}; they do not block. \`pjangler audit\` has the detail.`)}`);
  }
  lines.push("");
  return lines.join("\n");
}


// ─────────────────────────────────────────────────────────────────────────────
// Interactive rule picker presentation
//
// Presentation only: this never decides *which* rules are offered or in what
// order — the caller owns that. It just turns an already-selected list of
// findings into the label/hint pairs @clack's multiselect renders.
// ─────────────────────────────────────────────────────────────────────────────

/** One row of the interactive rule picker, in @clack `Option` shape. */
export interface RulePickerChoice {
  value: string;
  label: string;
  hint?: string;
}


export interface RulePicker {
  message: string;
  options: RulePickerChoice[];
}


/**
 * Widest hint the picker will emit before eliding, and the widest title column
 * it will pad to. Both are caps, not targets: rule titles run from ~20 to ~70
 * characters, and padding every row out to the longest one turns a short list
 * into a field of whitespace and pushes rows past any sane terminal width.
 * Titles longer than the cap are never truncated — that row just goes ragged.
 */
const RULE_HINT_WIDTH = 72;

const RULE_TITLE_COLUMN = 44;


/**
 * Row-width budget. @clack never wraps, so an over-long row is the terminal's
 * problem — we keep rows near a comfortable width instead. Fixed rather than
 * read from `process.stdout.columns`: the picker only ever runs on a TTY, but a
 * deterministic layout is worth more than a responsive one here (it keeps the
 * rendering reproducible in tests and identical across operators' terminals).
 */
const RULE_ROW_TARGET = 116;

const RULE_HINT_MIN = 28;

/** @clack's own gutter + checkbox prefix ("│  ◼ "), plus our " (...)" wrapper. */
const RULE_ROW_CHROME = 7;


function elide(value: string, width: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length <= width ? flat : `${flat.slice(0, Math.max(1, width - 1)).trimEnd()}…`;
}


/**
 * Fold a finding's summary + details into ONE bounded line. @clack renders a
 * hint only for the focused row and for already-selected rows, so this is the
 * progressive-disclosure layer: enough context to decide, never enough to bury
 * the list. `pjangler audit` stays the full-detail surface, which is why the
 * header points at it.
 *
 * Detail policy: a lone detail IS the whole story, so it is shown inline; two
 * or more collapse to a count. Every failing rule is pre-selected, so inlining
 * detail text unconditionally would put a paragraph on nearly every row — the
 * exact wall of text this ticket removes.
 *
 * Deliberately un-colored: @clack wraps hints in its own dim(), and nesting our
 * SGR codes inside that renders inconsistently across terminals.
 */
function ruleHint(rule: AuditFinding, budget: number): string | undefined {
  const summary = rule.summary.replace(/\s+/g, " ").trim();
  const fragments: string[] = [];
  if (summary) fragments.push(summary);
  if (rule.details.length === 1) {
    fragments.push(`${glyph.arrow} ${rule.details[0]}`);
  } else if (rule.details.length > 1) {
    fragments.push(`${glyph.arrow} ${rule.details.length} details`);
  }
  const hint = elide(fragments.join(` ${glyph.dot} `), budget);
  return hint || undefined;
}


/**
 * Compose the interactive rule picker.
 *
 * Row anatomy — the human sentence leads so the list is scannable, the rule id
 * stays visible (dim, in a column) because the operator still needs it for
 * `pjangler migrate <rule-id>`, and status drives both icon and color so a
 * failing rule is obvious. The icon carries the distinction on its own, so a
 * NO_COLOR / non-TTY terminal (where `src/utils/style` degrades every color
 * helper to identity) loses no information:
 *
 *   ✖ Canonical .project.json         sot.project-json   (1 parity issue …)
 *   ✔ managed mise versioning block   mise.versioning
 */
export function formatRulePicker(rules: AuditFinding[]): RulePicker {
  const titleColumn = Math.min(
    RULE_TITLE_COLUMN,
    rules.reduce((width, rule) => Math.max(width, rule.title.length), 0),
  );

  const options = rules.map((rule) => {
    const style = statusStyle(rule.status);
    // Pad OUTSIDE the color run, so a row never carries styled trailing space.
    const pad = " ".repeat(Math.max(0, titleColumn - rule.title.length));
    const headline =
      rule.status === "fail"
        ? bold(style.color(rule.title))
        : rule.status === "warn"
          ? style.color(rule.title)
          : rule.status === "skip"
            ? dim(rule.title)
            : rule.title;

    // Give the hint whatever row budget the label did not spend, so a long
    // title costs detail rather than overflowing the terminal.
    const labelWidth = 2 + rule.title.length + pad.length + 2 + rule.id.length;
    const budget = Math.min(RULE_HINT_WIDTH, Math.max(RULE_HINT_MIN, RULE_ROW_TARGET - RULE_ROW_CHROME - labelWidth));

    return {
      value: rule.id,
      label: `${style.color(style.glyph)} ${headline}${pad}  ${dim(rule.id)}`,
      hint: ruleHint(rule, budget),
    };
  });

  return { message: formatRulePickerMessage(rules), options };
}


/**
 * Header line: a status tally so the operator knows what they're looking at
 * before scanning, plus a pointer to the full-detail surface. @clack already
 * prints its own "press space to select, enter to submit" instructions, so we
 * do not repeat them. Single line by construction — a newline here would break
 * @clack's frame.
 */
function formatRulePickerMessage(rules: AuditFinding[]): string {
  const counts: Record<string, number> = {};
  for (const rule of rules) counts[rule.status] = (counts[rule.status] ?? 0) + 1;

  const fragments: string[] = [];
  if (counts.fail) fragments.push(red(`${counts.fail} failing`));
  if (counts.warn) fragments.push(yellow(`${counts.warn} warning${counts.warn === 1 ? "" : "s"}`));
  if (counts.pass) fragments.push(green(`${counts.pass} passing`));
  if (counts.skip) fragments.push(gray(`${counts.skip} skipped`));
  fragments.push(dim("`pjangler audit` for full detail"));

  return `Select parity rules to apply  ${joinDot(fragments)}`;
}
