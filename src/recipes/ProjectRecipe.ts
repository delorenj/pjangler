import { assertOperationActive, currentOperation, runChild, OperationStopped } from "../lifecycle/operation";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, relative as relativePath, resolve } from "node:path";
import {
  createSafeRecord,
  executeProjectInitPlan,
  normalizeAgentRole,
  providerAssignsIdentifiers,
  type ProjectAgentRecord,
  type ProjectInitExecutionOptions,
  type ProjectInitExecutionResult,
  type ProjectInitPlan,
  type ProjectManifest,
  type ProjectTicketProvider,
  validateSafePathSegment,
} from "../project/index";
import { ticketScope } from "../project/ticketScope";
import { validateManifestShape } from "../project/manifestIndex";
import {
  BMAD_INSTALLER_VERSION,
  createProjectChecks,
  preflightBmadLifecycle,
  type AuditReport,
  type BmadLifecyclePreflightResult,
  type MigrationReport,
} from "../parity/rules";
import { Recipe } from "./Recipe";
import type { RecipeRegistry } from "./registry";
import { describeFinding, gatesProject } from "./types";
import type {
  LifecycleContext,
  RecipeInitResult,
  RecipeMetadata,
  RecipePhaseOutcome,
} from "./types";
import { changedTreePaths, snapshotTree } from "../utils/tree-diff";
import type { TrustedCopierIdentity } from "../lifecycle/preflight";
import type { NotebookPlanV1 } from "../notebook/observation";
import { NotebookRecipe } from "./NotebookRecipe";
import { ensureKrebsScope, KREBS_SCOPE_RULE_ID, krebsScopeDisabled } from "../parity/krebs-scope";
import {
  AGENT_ENROLLMENT_SKIP_ENV,
  agentEnrollmentDisabled,
  BOARD_MEMBERSHIPS,
  BOARD_MEMBERSHIP_IDS,
  ensureBoardMembership,
} from "../parity/board-enrollment";
import { applyStandardSchemaToNewBoard } from "../parity/rules";

export interface ProjectRecipeInput {
  plan: ProjectInitPlan;
  mode: "create" | "sync";
  selectedRuleIds?: readonly string[];
  selectedOperations?: readonly string[];
  quiet?: boolean;
  trustedCopier?: TrustedCopierIdentity;
  requireTrustedCopier?: boolean;
}

export interface ProjectRecipeResult extends RecipeInitResult {
  plan: ProjectInitPlan;
  mode: "create" | "sync";
  audit?: AuditReport;
  migrationReport?: MigrationReport;
  /**
   * PJAN-211: rules that did not finish but only WARN. They are reported here
   * (and flagged `advisory` in `migrationReport`) and never fail the transaction.
   */
  warnings: string[];
  selectedOperations: readonly string[];
  selectedParityRules: readonly string[];
}

export interface ProjectRecipeRuntime {
  executePlan(plan: ProjectInitPlan, options?: ProjectInitExecutionOptions): Promise<ProjectInitExecutionResult>;
  preflightBmad(ctx: LifecycleContext): BmadLifecyclePreflightResult | Promise<BmadLifecyclePreflightResult>;
  runGit(
    cwd: string,
    args: readonly string[],
    options?: { env?: NodeJS.ProcessEnv },
  ): { status: number | null; stdout: string; stderr: string; error?: Error } | Promise<{ status: number | null; stdout: string; stderr: string; error?: Error }>;
}

const BOOTSTRAP_GIT_IDENTITY: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: "Pjangler Lifecycle",
  GIT_AUTHOR_EMAIL: "pjangler@localhost.invalid",
  GIT_COMMITTER_NAME: "Pjangler Lifecycle",
  GIT_COMMITTER_EMAIL: "pjangler@localhost.invalid",
};

const PRODUCTION_RUNTIME: ProjectRecipeRuntime = {
  executePlan: executeProjectInitPlan,
  preflightBmad: preflightBmadLifecycle,
  async runGit(cwd, args, options) {
    if (currentOperation()) return await runChild("git", args, { cwd, env: options?.env ? { ...process.env, ...options.env } : process.env });
    const result = spawnSync("git", [...args], {
      cwd,
      encoding: "utf8",
      env: options?.env ? { ...process.env, ...options.env } : process.env,
    });
    return {
      status: result.status,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      error: result.error,
    };
  },
};

/**
 * PJAN-84: prove the path being deleted is the path that was created.
 *
 * The rollback was `rmSync(targetDir, {recursive: true, force: true})` on the
 * sole evidence that `existsSync(targetDir)` had been false at the start. Node's
 * recursive remove does not FOLLOW a symlink at the leaf, but it does traverse
 * symlinked PARENT components — so if any ancestor of the target became a
 * symlink during the transaction, the delete lands somewhere nobody named. Every
 * other place in this codebase that touches an unproved path checks this first
 * (src/notebook/hooks.ts); the one operation that deletes a
 * whole directory tree did not.
 *
 * Returns null when the path is safe to remove, or the reason it is not.
 */
export function unsafeToRemove(targetDir: string): string | null {
  const absolute = resolve(targetDir);
  let cursor = absolute;
  const seen = new Set<string>();
  while (!seen.has(cursor)) {
    seen.add(cursor);
    try {
      const stat = lstatSync(cursor);
      if (stat.isSymbolicLink()) {
        return cursor === absolute
          ? `${absolute} is a symlink; removing it would leave the tree it points at orphaned`
          : `${cursor} is a symlink on the path to ${absolute}; a recursive remove would traverse it`;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        return `${cursor} could not be inspected: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return null;
}

/**
 * Would the registry refuse the manifest that is on disk right now?
 *
 * Judged by the registry's own validator (PJAN-211). `undefined` when it accepts
 * the manifest, and also when there is no manifest to judge. Used right before
 * the ticket-provider phase, because nothing a parity rule or an operator's
 * hand-edit wrote may reach the board step unless the registry will take it.
 */
function manifestRefusal(manifestPath: string): string | undefined {
  if (!existsSync(manifestPath)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return `Expected a JSON object: ${manifestPath}`;
    validateManifestShape(parsed as Record<string, any>, manifestPath);
    return undefined;
  } catch (error) {
    return error instanceof SyntaxError ? `Malformed JSON: ${manifestPath}` : error instanceof Error ? error.message : String(error);
  }
}

function publicAudit(report: Awaited<ReturnType<RecipeRegistry["auditRecipes"]>>): AuditReport {
  return {
    ...report,
    rules: report.rules.map(({ recipeId: _recipeId, ...finding }) => finding),
  } as AuditReport;
}

function publicMigration(report: Awaited<ReturnType<RecipeRegistry["migrateRules"]>>): MigrationReport {
  return {
    ...report,
    results: report.results.map(({ recipeId: _recipeId, ...result }) => result),
  } as MigrationReport;
}

async function hasGitRepository(runtime: ProjectRecipeRuntime, targetDir: string): Promise<boolean> {
  if (!existsSync(join(targetDir, ".git"))) return false;
  return (await runtime.runGit(targetDir, ["rev-parse", "--is-inside-work-tree"])).status === 0;
}

/**
 * The repo-local manifest is authoritative for state discovered while running
 * the project transaction (most notably Hermes role directories). Project the
 * canonical result back into the pending central-registry write so persisting
 * the registry last cannot reintroduce pre-provisioning state on the next run.
 */
export function refreshPlanFromCanonicalManifest(plan: ProjectInitPlan): void {
  const manifestPath = join(plan.project.repo_path, ".project.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as ProjectManifest;
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(`${manifestPath} must contain a JSON object`);
  }

  const agents = createSafeRecord<ProjectAgentRecord>();
  // PJAN-173: the projection is keyed by AGENT ID, exactly as `.project.json`
  // keys it. It used to be keyed by role, so the registry write-back
  // (ManifestIndex.applyRecord copies `agents` verbatim) wrote a "pm" key beside
  // or instead of "<id>-pm". The one-agent-per-role rule is kept, separately.
  const seenRoles = new Set<string>();
  for (const [agentId, entry] of Object.entries(manifest.agents ?? {})) {
    const rawRole = typeof entry?.role === "string" ? entry.role : "";
    if (!rawRole.trim()) throw new Error(`${manifestPath} agents.${agentId}.role is missing`);
    const role = normalizeAgentRole(rawRole);
    validateSafePathSegment(agentId, `${manifestPath} agents key`);
    if (seenRoles.has(role)) throw new Error(`${manifestPath} declares more than one ${role} agent`);
    seenRoles.add(role);
    agents[agentId] = {
      ...entry,
      role,
      role_dir: entry.role_dir,
      provisioning_state: entry.provisioning_state ?? "provisioned",
    };
  }
  const manifestTicket = manifest.ticket_provider;
  if (!manifestTicket || typeof manifestTicket !== "object") {
    throw new Error(`${manifestPath} ticket_provider is missing`);
  }
  const manifestIdentifier = String(manifestTicket.identifier ?? "");
  const manifestBoardId = String(manifestTicket.board_id ?? "");
  const manifestType = String(manifestTicket.type ?? "");
  // `.project.json` is authoritative for the BINDING, and the adapter that
  // wrote it stamps `board_confirmed_at` at the instant the provider handed the
  // board back — so board-binding provenance travels with the binding.
  // IDENTIFIER provenance does not: the manifest cannot say where a key came
  // from beyond what it was told, so keep what the registry already knows when
  // the manifest agrees, and otherwise degrade to "proposed" until
  // `pj project identity` re-reads the truth.
  const recorded = plan.project.ticket_provider;
  const carriesProvenance =
    (recorded?.identifier ?? "") === manifestIdentifier && (recorded?.board_id ?? "") === manifestBoardId;
  const identifierSource = (carriesProvenance ? recorded?.identifier_source : undefined) ?? "proposed";
  const manifestConfirmedAt =
    typeof manifestTicket.board_confirmed_at === "string" ? manifestTicket.board_confirmed_at.trim() : "";
  const boardConfirmedAt =
    manifestConfirmedAt || ((recorded?.board_id ?? "") === manifestBoardId ? recorded?.board_confirmed_at ?? "" : "");
  // Plane names its own boards; Trello does not. A link needs a confirmed
  // board from either, and a provider-sourced key only from the former.
  const keyIsProven = !providerAssignsIdentifiers(manifestType) || identifierSource === "provider";
  const manifestState = typeof manifestTicket.state === "string" ? manifestTicket.state : undefined;
  const ticketProvider: ProjectTicketProvider = {
    type: manifestType,
    workspace: String(manifestTicket.workspace ?? ""),
    identifier: manifestIdentifier,
    identifier_source: identifierSource,
    ...(carriesProvenance && identifierSource === "provider" && recorded?.identifier_fetched_at
      ? { identifier_fetched_at: recorded.identifier_fetched_at }
      : {}),
    board_id: manifestBoardId,
    ...(boardConfirmedAt ? { board_confirmed_at: boardConfirmedAt } : {}),
    ...ticketScope(manifestTicket),
    state:
      manifestState === "skipped"
        ? "skipped"
        : manifestBoardId && boardConfirmedAt && keyIsProven
          ? "linked"
          : "planned",
  };

  plan.manifest = manifest;
  plan.project.agents = agents;
  plan.project.ticket_provider = ticketProvider;
  for (const action of plan.actions) {
    if (action.kind === "project.write-manifest") action.manifest = manifest;
    if (action.kind === "registry.upsert") action.project = plan.project;
  }
}

/**
 * Project-level transaction boundary shared by CLI and MCP.
 *
 * It executes the selected plan, initializes declared lifecycle dependencies
 * only for a fresh scaffold, applies only explicitly selected sync migrations,
 * proves eligibility, initializes Git, runs the external tail, then hires the
 * optional Krebs scope before the final Registry mutation.
 * Only read-only postcondition verification follows that finalizer.
 * No implicit migrate-all repair phase exists.
 */
export class ProjectRecipe extends Recipe<ProjectRecipeInput | ProjectInitPlan> {
  readonly orchestratesDependencies = true;
  readonly checks = createProjectChecks();
  readonly metadata: RecipeMetadata = {
    id: "project",
    name: "project",
    description: "CommonProject plan, lifecycle composition, audit, and Git boundary",
    dependencies: ["mise", "agent-hooks", "bmad", "notebook"],
    commands: [],
    publicRuleIds: this.checks.map((check) => check.id),
  };

  private registry?: RecipeRegistry;

  constructor(private readonly runtime: ProjectRecipeRuntime = PRODUCTION_RUNTIME) {
    super();
  }

  attachRegistry(registry: RecipeRegistry): void {
    this.registry = registry;
  }

  /**
   * PJAN-172: commit the provider-confirmed board link as ONE follow-up commit.
   *
   * The initial commit has to precede the provider tail (a git failure must roll
   * a fresh target back before anything external has happened), so the link the
   * tail writes afterwards is a second, tiny commit rather than an amend of the
   * first and rather than provisioning before the commit. The rule is as narrow
   * as the history it touches:
   *
   *  - `baseHead` is the one HEAD init may build on, recorded before the
   *    provider tail: either the initial commit THIS run made (`git init` +
   *    first commit), or, in a repo that already existed (recovery re-run,
   *    adopt, sync), the HEAD of a tree that was FULLY clean before the tail.
   *    A repo whose operator left other changes behind never gets a commit from
   *    init, and operator history is never amended;
   *  - HEAD must still be `baseHead`, so nothing moved the history meanwhile;
   *  - the tree must be exactly ` M .project.json` (porcelain, untracked
   *    included). Any other path means the tree is not what init left, and
   *    nothing is committed: it never stages unrelated changes;
   *  - the commit is path-limited to .project.json, never `-A`;
   *  - any failure is an advisory, never an init failure. The link is already
   *    confirmed and on disk; an uncommitted manifest is the pre-PJAN-172 state.
   */
  private async commitBoardLink(
    targetDir: string,
    provider: string | undefined,
    baseHead: string,
  ): Promise<{ status: "committed" | "unchanged" | "skipped"; message: string }> {
    const head = await this.runtime.runGit(targetDir, ["rev-parse", "HEAD"]);
    if (head.status !== 0 || head.stdout.trim() !== baseHead) {
      return { status: "skipped", message: "board link left uncommitted: HEAD moved since init recorded it" };
    }
    const status = await this.runtime.runGit(targetDir, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    if (status.status !== 0) return { status: "skipped", message: "board link left uncommitted: git status failed" };
    const entries = status.stdout.split("\0").filter(Boolean);
    if (entries.length === 0) return { status: "unchanged", message: "the board link is already part of the initial commit" };
    if (entries.length !== 1 || entries[0] !== " M .project.json") {
      const others = entries.filter((entry) => entry !== " M .project.json").map((entry) => entry.slice(3));
      return {
        status: "skipped",
        message: `board link left uncommitted: the tree also holds ${others.length ? others.join(", ") : "changes"} besides .project.json`,
      };
    }
    const label = provider?.trim() || "ticket";
    for (const args of [
      ["add", "--", ".project.json"],
      ["commit", "--no-gpg-sign", "-m", `chore: link ${label} board`, "--", ".project.json"],
    ]) {
      const result = await this.runtime.runGit(targetDir, args, { env: BOOTSTRAP_GIT_IDENTITY });
      if (result.status !== 0) {
        // A staged-but-uncommitted manifest would read as operator work.
        if (args[0] === "commit") await this.runtime.runGit(targetDir, ["reset", "-q", "--", ".project.json"]);
        return {
          status: "skipped",
          message: `board link left uncommitted: git ${args[0]} failed: ${(result.stderr || result.stdout || result.error?.message || "unknown error").trim()}`,
        };
      }
    }
    return { status: "committed", message: `committed the ${label} board link (chore: link ${label} board)` };
  }

  private async runNotebookLifecycle(plan: ProjectInitPlan, mode: "create" | "sync", ctx: LifecycleContext): Promise<NotebookPlanV1> {
    if (!this.registry) throw new Error("ProjectRecipe is not attached to a RecipeRegistry");
    const result = await this.registry.initRecipe("notebook", ctx, { plan, mode });
    if (!result.ok || !result.notebookPlan) throw new Error(result.errors.join("; ") || "Notebook lifecycle planning failed");
    return result.notebookPlan as NotebookPlanV1;
  }

  override async init(ctx: LifecycleContext, input: ProjectRecipeInput | ProjectInitPlan): Promise<ProjectRecipeResult> {
    if (!this.registry) throw new Error("ProjectRecipe is not attached to a RecipeRegistry");
    const normalized: ProjectRecipeInput = "plan" in input
      ? input
      : {
          plan: input,
          mode: input.actions.some((action) => action.kind === "copier.copy.commonproject") ? "create" : "sync",
        };
    const { plan, mode } = normalized;
    const targetDir = plan.project.repo_path;
    const phases: RecipePhaseOutcome[] = [];
    const logs: string[] = [];
    const errors: string[] = [];
    const changedFiles: string[] = [];
    const targetExistedAtStart = existsSync(targetDir);
    const transactionContext: LifecycleContext = {
      ...ctx,
      targetDir,
      repoRoot: targetDir,
      bmadVersionPin: mode === "create" ? BMAD_INSTALLER_VERSION : ctx.bmadVersionPin,
    };
    let migrationReport: MigrationReport | undefined;
    let unfinishedMigrations: { result: MigrationReport["results"][number]; phase: RecipePhaseOutcome }[] = [];
    const warnings: string[] = [];
    /** HEAD init may build the board-link commit on; see commitBoardLink(). */
    let linkBaseHead: string | undefined;
    let audit: AuditReport | undefined;
    let notebookPlan: NotebookPlanV1 | undefined;
    let notebookRecipeForCommit: NotebookRecipe | undefined;
    let notebookJournals: Parameters<NotebookRecipe["commitExternal"]>[0] = [];
    let externalDispatchStarted = false;
    let rollbackEligible = true;
    let registryFinalizerEligible = false;
    /**
     * PJAN-233: the transaction errors that ARE an unfinished parity migration
     * (blocked/partial, not advisory) that wrote nothing, and nothing else. They block the
     * transaction's verdict, but not the registry record of an ADOPTED repo.
     */
    const migrationErrors = new Set<string>();
    let damagedByMigration = false;

    try {
      if (mode === "create") {
        const preflight = await this.runtime.preflightBmad(transactionContext);
        phases.push({
          id: "project.preflight:bmad",
          status: preflight.ok ? "unchanged" : "failed",
          changedFiles: [],
          message: preflight.ok ? "Pinned BMAD installer is available" : preflight.error,
        });
        if (!preflight.ok) errors.push(`BMAD preflight failed: ${preflight.error ?? "unknown error"}`);
      }

      const registryActions = plan.actions.filter((action) => action.kind === "registry.upsert");
      const externalPlanActions = plan.actions.filter((action) => action.kind === "ticket-provider.create-or-link");
      const filesystemPlan: ProjectInitPlan = {
        ...plan,
        actions: plan.actions.filter((action) =>
          action.kind !== "registry.upsert"
          && action.kind !== "ticket-provider.create-or-link"),
      };
      const planBlocked = errors.length > 0;
      const executed = !planBlocked && filesystemPlan.actions.length
        ? await this.runtime.executePlan(filesystemPlan, {
            trustedCopier: normalized.trustedCopier,
            requireTrustedCopier: normalized.requireTrustedCopier,
            signal: ctx.signal,
            deadlineMs: ctx.deadlineMs,
          })
        : { ok: !planBlocked, plan: filesystemPlan, logs: [], errors: [], changedFiles: [] };
      logs.push(...executed.logs);
      errors.push(...executed.errors);
      changedFiles.push(...executed.changedFiles);
      phases.push({
        id: "project.plan",
        status: planBlocked ? "skipped" : executed.ok ? (executed.changedFiles.length ? "changed" : "unchanged") : "failed",
        changedFiles: executed.ok ? executed.changedFiles : [],
        message: planBlocked ? "Project plan skipped after failed preflight" : executed.ok ? "Project plan executed" : executed.errors.join("; "),
      });

      if (errors.length === 0 && executed.ok && mode === "create") {
        const dependencyResult = await this.registry.initDependencies(this.metadata.id, transactionContext, normalized, ["notebook"]);
        logs.push(...dependencyResult.logs);
        errors.push(...dependencyResult.errors);
        changedFiles.push(...dependencyResult.changedFiles);
        phases.push(...dependencyResult.phases);
      }

      if (errors.length === 0 && executed.ok) {
        try {
          notebookPlan = await this.runNotebookLifecycle(plan, mode, transactionContext);
          phases.push({
            id: "notebook.plan",
            status: notebookPlan.remote_effect === "reconcile" ? "planned" : "skipped",
            changedFiles: [],
            message: notebookPlan.reason,
          });
        } catch (error) {
          errors.push(`notebook lifecycle planning failed: ${error instanceof Error ? error.message : String(error)}`);
          phases.push({ id: "notebook.plan", status: "failed", changedFiles: [], message: errors.at(-1) });
        }
      }

      if (errors.length === 0 && notebookPlan) {
        const notebookRecipe = this.registry.get("notebook");
        if (!(notebookRecipe instanceof NotebookRecipe)) throw new Error("Registered notebook recipe is not the singleton NotebookRecipe");
        const localNotebook = await notebookRecipe.applyLocal(transactionContext, plan, notebookPlan);
        logs.push(...localNotebook.logs);
        errors.push(...localNotebook.errors);
        changedFiles.push(...localNotebook.changedFiles);
        phases.push(...localNotebook.phases);
      }

      if (errors.length === 0 && mode === "create") {
        const projectLifecycle = await this.initializeOwnedChecks(transactionContext, this.checks.filter((check) => !BOARD_MEMBERSHIP_IDS.includes(check.id)));
        logs.push(...projectLifecycle.logs);
        errors.push(...projectLifecycle.errors);
        changedFiles.push(...projectLifecycle.changedFiles);
        phases.push(...projectLifecycle.phases);
        if (projectLifecycle.ok) {
          try {
            refreshPlanFromCanonicalManifest(plan);
          } catch (error) {
            errors.push(`project manifest refresh failed: ${error instanceof Error ? error.message : String(error)}`);
            phases.push({
              id: "project.manifest-refresh",
              status: "failed",
              changedFiles: [],
              message: errors.at(-1),
            });
          }
        }
      }

      const selectedInitRules = normalized.selectedRuleIds?.filter((id) => !BOARD_MEMBERSHIP_IDS.includes(id)) ?? [];
      if (errors.length === 0 && selectedInitRules.length) {
        migrationReport = publicMigration(await this.registry.migrateRules(
          { ...transactionContext, dryRun: false },
          selectedInitRules,
        ));
        changedFiles.push(...migrationReport.changedFiles);
        const migrationPhases = migrationReport.results.map((result) => ({
          id: result.id,
          status: result.status === "applied" ? "changed" : result.status === "noop" ? "unchanged" : result.status === "skipped" ? "skipped" : "failed",
          // A `partial` failed, but its writes really happened, so they stay
          // accounted for rather than vanishing from the transaction record.
          changedFiles: result.status === "applied" || result.status === "partial" ? result.changedFiles : [],
          message: result.summary,
        } as RecipePhaseOutcome));
        phases.push(...migrationPhases);
        // PJAN-211: whether an unfinished rule fails the transaction is decided
        // by the rule's own AUDIT, after the whole run, not by the migration's
        // word for it. `blocked`/`partial` used to fail the transaction
        // outright, so a `bmad.version` that refused before any write (audit
        // status `warn`) stopped the registry finalizer
        // and made a re-apply of an already-adopted repo exit 1 with the
        // project unregistered. Every other gate here already follows the same
        // rule (`gatesProject`: a project-scoped `fail`); this one did not.
        unfinishedMigrations = migrationReport.results
          .map((result, index) => ({ result, phase: migrationPhases[index]! }))
          .filter(({ result }) => result.status === "blocked" || result.status === "partial");
      }

      const eligibilityAudit = errors.length === 0
        ? publicAudit(await this.registry.auditRecipes({ ...transactionContext, dryRun: true }))
        : undefined;
      audit = eligibilityAudit;
      // A rule with no gating audit finding only warns: report it, flag it, move on.
      const gating = new Set((eligibilityAudit?.rules ?? []).filter((finding) => gatesProject(finding)).map((finding) => finding.id));
      const reportedByMigration = new Set<string>();
      for (const { result, phase } of unfinishedMigrations) {
        // PJAN-212: a warn-level audit is not enough. The downgrade also needs the rule's word
        // that the tree is as it found it: a BMAD installer that crashed half-way leaves the
        // audit at "behind stable" while _bmad is truncated, and init used to exit 0, link the
        // board and register the project on top of that.
        if (!eligibilityAudit || gating.has(result.id) || result.wroteNothing !== true) {
          const described = describeFinding(result);
          errors.push(described);
          // PJAN-212 still holds: only a rule that REFUSED before touching the
          // tree is recoverable. One that wrote and then failed may have left
          // the repo damaged, and a damaged repo is not registered.
          if (result.wroteNothing === true) migrationErrors.add(described);
          else damagedByMigration = true;
          reportedByMigration.add(result.id);
        } else {
          result.advisory = true;
          phase.status = "skipped";
          phase.message = `advisory (does not block init): ${result.summary}`;
          warnings.push(`${result.id}: ${result.summary}`);
        }
      }
      if (migrationReport && unfinishedMigrations.length && !unfinishedMigrations.some(({ result }) => !result.advisory)) {
        // Every unfinished rule only warns: the run, as a whole, completed.
        migrationReport.ok = true;
      }
      if (eligibilityAudit && !eligibilityAudit.ok) {
        errors.push(...eligibilityAudit.rules
          // PJAN-84: only a PROJECT-scoped failure is this transaction's problem.
          // A host finding — a drifted ~/.agents symlink, a systemd unit, the
          // fleet registry — cannot be fixed by the repo being created, and
          // failing here used to delete it (see the rollback guard below).
          .filter((finding) => gatesProject(finding) && !reportedByMigration.has(finding.id))
          .map((finding) => describeFinding(finding)));
      }
      phases.push({
        id: "project.audit:eligibility",
        status: eligibilityAudit?.ok ? "unchanged" : "failed",
        changedFiles: [],
        message: eligibilityAudit?.ok
          ? "Lifecycle eligibility audit passed before external effects"
          : "Lifecycle eligibility audit failed or was skipped; external effects remain disabled",
      });

      // Complete every required ordinary local operation that can fail before
      // entering the external tail. External scripts persist their identifiers.
      // The optional Krebs scope can write before the finalizer; its failure
      // never changes rollback latches or fails required init.
      if (errors.length === 0 && mode === "create") {
        if (await hasGitRepository(this.runtime, targetDir)) {
          phases.push({ id: "project.git", status: "unchanged", changedFiles: [], message: "Git repository already initialized" });
        } else {
          const gitPath = join(targetDir, ".git");
          for (const { args, label, options } of [
            { args: ["init", "--initial-branch=main"], label: "git init" },
            { args: ["add", "-A"], label: "git add" },
            {
              args: ["commit", "--no-gpg-sign", "-m", "chore: initialize project"],
              label: "git commit",
              options: { env: BOOTSTRAP_GIT_IDENTITY },
            },
          ] as const) {
            assertOperationActive();
            const result = await this.runtime.runGit(targetDir, args, options);
            assertOperationActive();
            if (result.status !== 0) {
              errors.push(`${label} failed: ${(result.stderr || result.stdout || result.error?.message || "unknown error").trim()}`);
              phases.push({ id: `project.git:${label}`, status: "failed", changedFiles: changedFiles.includes(gitPath) ? [gitPath] : [], message: errors.at(-1) });
              break;
            }
            if (label === "git init" && existsSync(gitPath)) changedFiles.push(gitPath);
            logs.push(`${label}: ok`);
          }
          if (errors.length === 0) {
            const repositoryReady = await hasGitRepository(this.runtime, targetDir);
            const headReady = repositoryReady && (await this.runtime.runGit(targetDir, ["rev-parse", "--verify", "HEAD"])).status === 0;
            if (!headReady) {
              errors.push("git postcondition failed: repository or initial commit is missing");
              phases.push({ id: "project.git:postcondition", status: "failed", changedFiles: existsSync(gitPath) ? [gitPath] : [], message: errors.at(-1) });
            } else {
              if (!changedFiles.includes(gitPath)) changedFiles.push(gitPath);
              // PJAN-172: remember the one commit that is ours, so the
              // post-link follow-up can prove history is still exactly that.
              linkBaseHead = (await this.runtime.runGit(targetDir, ["rev-parse", "HEAD"])).stdout.trim() || undefined;
              phases.push({ id: "project.git", status: "changed", changedFiles: [gitPath], message: "Git repository initialized and committed" });
            }
          }
        }
      }
      // PJAN-211: nothing below this line may run for a manifest the registry
      // would refuse. The plan was validated before anything was written, but a
      // parity rule, a deselected manifest write or a concurrent edit can change
      // what is on disk since, and the ticket-provider phase is the first thing
      // that cannot be taken back.
      //
      // PJAN-233: an ADOPTED repo (mode "sync": it existed before this run, so
      // nothing is rolled back) whose ONLY errors are unfinished parity
      // migrations is still registered. The scaffold files (.project.json,
      // mise.toml, AGENTS.md) are already on disk, so refusing the registry
      // record left a half-adopted repo that `pj list` could not see and that
      // no later command could repair by name. The verdict does not soften:
      // `errors` still carries every blocking migration, `ok` stays false, the
      // ticket-provider, Krebs and link-commit tails stay skipped (they gate on
      // an empty `errors`), and the finalizer phase names what blocked.
      const adoptionRecoverable = mode !== "create" && !ctx.dryRun
        && !damagedByMigration && errors.length > 0 && errors.every((error) => migrationErrors.has(error));
      if (errors.length === 0 || adoptionRecoverable) {
        const refusal = manifestRefusal(join(targetDir, ".project.json"));
        if (refusal) {
          errors.push(`manifest refused before external effects: ${refusal}`);
          phases.push({ id: "project.manifest:validate", status: "failed", changedFiles: [], message: refusal });
        }
      }
      registryFinalizerEligible = errors.length === 0
        || (adoptionRecoverable && errors.every((error) => migrationErrors.has(error)));

      if (errors.length === 0 && externalPlanActions.length) {
        assertOperationActive();
        // Any enabled provider action crosses an adapter boundary, including a
        // link/reconcile of an already-known board. Latch before handing the
        // action to the adapter so fresh-target rollback can never delete local
        // recovery evidence after external dispatch might have started.
        const dispatching = externalPlanActions.some((action) => action.kind === "ticket-provider.create-or-link" && action.enabled);
        if (dispatching) {
          externalDispatchStarted = true;
          rollbackEligible = false;
          // PJAN-172: a repo init did not just create (recovery re-run, adopt,
          // sync) may still take the link commit when it was FULLY clean going
          // into the tail, so the only change can be our manifest write.
          if (!linkBaseHead && !ctx.dryRun) {
            const pre = await this.runtime.runGit(targetDir, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
            const head = await this.runtime.runGit(targetDir, ["rev-parse", "HEAD"]);
            if (pre.status === 0 && pre.stdout === "" && head.status === 0) linkBaseHead = head.stdout.trim() || undefined;
          }
        }
        const externalPlan: ProjectInitPlan = {
          ...plan,
          actions: externalPlanActions,
        };
        const external = await this.runtime.executePlan(externalPlan);
        logs.push(...external.logs);
        errors.push(...external.errors);
        changedFiles.push(...external.changedFiles);
        phases.push({
          id: "project.external:ticket-provider",
          status: external.ok ? (external.changedFiles.length ? "changed" : "unchanged") : "failed",
          changedFiles: external.ok ? external.changedFiles : [],
          message: external.ok ? "Deferred ticket-provider phase completed" : external.errors.join("; "),
        });
        // PJAN-172: a board this very call created is verified new and empty,
        // so it gets the standard schema now instead of a manual
        // `pj migrate board.schema`. Advisory only: never an init failure.
        if (external.ok && external.createdBoard?.provider === "plane") {
          const applied = await applyStandardSchemaToNewBoard(targetDir, external.createdBoard);
          logs.push(`board.schema (new board): ${applied.summary}`, ...applied.details.map((detail) => `  ${detail}`));
          if (applied.status === "skipped" || applied.status === "partial") warnings.push(`board.schema: ${applied.summary}`);
          phases.push({
            id: "project.external:board-schema",
            status: applied.status === "applied" ? "changed" : applied.status === "noop" ? "unchanged" : "skipped",
            changedFiles: [],
            message: applied.summary,
          });
        }
      }


      if (errors.length === 0 && notebookPlan?.remote_effect === "reconcile") {
        assertOperationActive();
        if (!ctx.live) {
          phases.push({ id: "project.external:notebook", status: "skipped", changedFiles: [], message: "Notebook remote reconciliation requires --live" });
        } else {
          externalDispatchStarted = true;
          rollbackEligible = false;
          const notebookRecipe = this.registry.get("notebook");
          if (!(notebookRecipe instanceof NotebookRecipe)) throw new Error("Registered notebook recipe is not the singleton NotebookRecipe");
          try {
            const applied = await notebookRecipe.applyExternal(plan, notebookPlan);
            notebookRecipeForCommit = notebookRecipe;
            notebookJournals = applied.data.journals ?? [];
            logs.push(`notebook: reconciled ${applied.data.notebook_id} with Overview ${applied.data.overview_note_id}`);
            const manifestActions = plan.actions.filter((action) => action.kind === "project.write-manifest");
            const projected = manifestActions.length
              ? await this.runtime.executePlan({ ...plan, actions: manifestActions })
              : { ok: true, logs: [], errors: [], changedFiles: [] };
            logs.push(...projected.logs);
            errors.push(...projected.errors);
            changedFiles.push(...projected.changedFiles);
            if (projected.ok) {
              notebookPlan = notebookRecipe.refreshPlan(plan, notebookPlan);
              transactionContext.notebookPlan = notebookPlan;
              const projectedNotebook = (plan.manifest as ProjectManifest & { notebook?: { binding?: Record<string, unknown> } }).notebook;
              transactionContext.notebookManifestBinding = projectedNotebook?.binding
                ? Object.freeze({ ...projectedNotebook.binding })
                : null;
              transactionContext.notebookObservation = Object.freeze(await notebookRecipe.observeExternal(plan, notebookPlan));
              const candidateAudit = publicAudit(await this.registry.auditRecipes(transactionContext, ["notebook"]));
              if (!candidateAudit.ok) errors.push(...candidateAudit.rules.filter((item) => item.status === "fail" || item.status === "warn").map((item) => describeFinding(item)));
            }
            phases.push({
              id: "project.external:notebook",
              status: errors.length === 0 ? (projected.changedFiles.length ? "changed" : "unchanged") : "failed",
              changedFiles: errors.length === 0 ? projected.changedFiles : [],
              message: errors.length === 0 ? "Notebook and stable Overview reconciled and observation-audited" : errors.at(-1),
            });
          } catch (error) {
            errors.push(`notebook external effect failed: ${error instanceof Error ? error.message : String(error)}`);
            phases.push({ id: "project.external:notebook", status: "failed", changedFiles: [], message: errors.at(-1) });
          }
        }
      }

      if (registryFinalizerEligible && (externalPlanActions.length || notebookPlan)) {
        try {
          refreshPlanFromCanonicalManifest(plan);
        } catch (error) {
          errors.push(`project manifest refresh after external effects failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      if (errors.length === 0 && registryFinalizerEligible && !ctx.dryRun && plan.project.ticket_provider.state === "linked") {
        // PJAN-250, PJAN-267: every linked board gets the Agent Session user and the
        // operator (owner-approved defaults, 2026-12-14 and 2026-12-29). Optional like
        // the Krebs scope: a failure is a warning, never an error or a rollback.
        for (const kind of BOARD_MEMBERSHIPS) {
          const id = `project.optional:${kind.slug}`;
          if (agentEnrollmentDisabled()) {
            phases.push({ id, status: "skipped", changedFiles: [], message: `${kind.what} disabled by ${AGENT_ENROLLMENT_SKIP_ENV}` });
            continue;
          }
          const enrollment = await ensureBoardMembership(kind, { repoRoot: targetDir, dryRun: false });
          logs.push(`${kind.what} (${enrollment.status}): ${enrollment.summary}`, ...enrollment.details);
          // Blocked, or a workspace px has no such account for: the board stays
          // without it, so say so instead of passing it off as a quiet skip.
          if (enrollment.status === "blocked" || enrollment.notApplicable) warnings.push(`${kind.id}: ${enrollment.summary}`);
          phases.push({ id, status: enrollment.status === "applied" ? "changed" : enrollment.status === "noop" ? "unchanged" : "skipped", changedFiles: [], message: enrollment.summary });
        }
      }

      // Every project with a linked Plane board gets a Krebs scope (rule
      // fleet.krebs-scope): the owner CLIs do the work (Flume hires, Krebs says
      // whether it took). Optional: a failure is an advisory, never an
      // init failure or a rollback, and a dry run, or PJ_SKIP_KREBS_SCOPE=1, runs
      // nothing. It runs before the Registry finalizer because the hire writes the
      // PM into .project.json agents, which the finalizer persists.
      if (errors.length === 0 && registryFinalizerEligible && mode === "create" && !ctx.dryRun && !krebsScopeDisabled()
        && plan.project.ticket_provider.state === "linked") {
        const scope = await ensureKrebsScope({ repoRoot: targetDir, dryRun: false });
        logs.push(`krebs scope (${scope.status}): ${scope.summary}`, ...scope.details);
        changedFiles.push(...scope.changedFiles);
        if (scope.status === "blocked" || scope.status === "partial") warnings.push(`${KREBS_SCOPE_RULE_ID}: ${scope.summary}`);
        phases.push({
          id: "project.optional:krebs-scope",
          status: scope.status === "applied" ? "changed" : scope.status === "noop" ? "unchanged" : "skipped",
          changedFiles: scope.changedFiles,
          message: `Optional Krebs scope (${scope.status}): ${scope.summary}`,
        });
        if (scope.changedFiles.length) {
          try { refreshPlanFromCanonicalManifest(plan); }
          catch (error) { warnings.push(`${KREBS_SCOPE_RULE_ID}: the hire left a manifest the registry projection could not read: ${error instanceof Error ? error.message : String(error)}`); }
        }
      }

      // PJAN-172: the board link the provider tail wrote after the initial
      // commit would sit as ` M .project.json`. Land it as one follow-up commit
      // (never an amend), under the rules in commitBoardLink().
      if (errors.length === 0 && registryFinalizerEligible && !ctx.dryRun
        && linkBaseHead && plan.project.ticket_provider.state === "linked") {
        const linked = await this.commitBoardLink(targetDir, plan.project.ticket_provider.type, linkBaseHead);
        logs.push(`git: ${linked.message}`);
        if (linked.status === "skipped") warnings.push(`project.git:link-commit: ${linked.message}`);
        phases.push({
          id: "project.git:link-commit",
          status: linked.status === "committed" ? "changed" : linked.status === "skipped" ? "skipped" : "unchanged",
          changedFiles: [],
          message: linked.message,
        });
      }

      // One Registry-only finalizer is the last mutation. It persists linked
      // successes and planned/blocked recovery even when an external effect
      // failed, then no lifecycle writer runs again in this transaction.
      if (registryFinalizerEligible && registryActions.length) {
        assertOperationActive();
        rollbackEligible = false;
        const registryPlan: ProjectInitPlan = { ...plan, actions: registryActions };
        const persisted = await this.runtime.executePlan(registryPlan);
        logs.push(...persisted.logs);
        errors.push(...persisted.errors);
        changedFiles.push(...persisted.changedFiles);
        const recovered = migrationErrors.size > 0 && errors.some((error) => migrationErrors.has(error));
        phases.push({
          id: "project.registry:finalizer",
          status: persisted.ok ? (persisted.changedFiles.length ? "changed" : "unchanged") : "failed",
          changedFiles: persisted.ok ? persisted.changedFiles : [],
          message: persisted.ok
            ? recovered
              ? `Project Registry persisted although ${[...new Set((migrationReport?.results ?? []).filter((result) => !result.advisory && (result.status === "blocked" || result.status === "partial")).map((result) => result.id))].join(", ")} did not finish; fix the cause and re-run pj init`
              : "Project Registry persisted as the final mutation"
            : persisted.errors.join("; "),
        });
        if (persisted.ok && recovered) warnings.push("registry: the adopted repo is registered, but its parity migration did not finish (see errors)");
        if (errors.length === 0 && persisted.ok && notebookRecipeForCommit && notebookJournals.length) {
          try { notebookRecipeForCommit.commitExternal(notebookJournals); }
          catch (error) { errors.push(`notebook ownership journal finalization failed: ${error instanceof Error ? error.message : String(error)}`); }
        }
      }

      audit = errors.length === 0
        ? publicAudit(await this.registry.auditRecipes({ ...transactionContext, dryRun: true }))
        : audit;
      if (errors.length === 0 && audit && !audit.ok) {
        errors.push(...audit.rules
          // PJAN-84: only a PROJECT-scoped failure is this transaction's problem.
          // A host finding — a drifted ~/.agents symlink, a systemd unit, the
          // fleet registry — cannot be fixed by the repo being created, and
          // failing here used to delete it (see the rollback guard below).
          .filter((finding) => gatesProject(finding))
          .map((finding) => describeFinding(finding)));
      }
      phases.push({
        id: "project.audit",
        status: errors.length === 0 && audit?.ok ? "unchanged" : "failed",
        changedFiles: [],
        message: errors.length === 0 && audit?.ok
          ? "Lifecycle postcondition audit passed"
          : "Lifecycle postcondition audit failed or was skipped",
      });

    } catch (error) {
      if (error instanceof OperationStopped || currentOperation()?.stopReason()) {
        rollbackEligible = false;
        registryFinalizerEligible = false;
        throw error instanceof OperationStopped ? error : new OperationStopped(currentOperation()!.stopReason()!);
      }
      errors.push(`project transaction failed: ${error instanceof Error ? error.message : String(error)}`);
      phases.push({
        id: "project.transaction",
        status: "failed",
        changedFiles: [],
        message: errors.at(-1),
      });
    }

    // `externalDispatchStarted` and `rollbackEligible` were assigned together
    // everywhere except the registry finalizer, so this conjunction always
    // reduced to `rollbackEligible` — two names for one fact. Because the latch
    // had no single meaning, nothing forced the notebook and Hermes HOST writes
    // earlier in this method to answer "does this need to latch?", and a failure
    // after them deleted the project while leaving that host state behind.
    if (errors.length > 0 && mode === "create" && !targetExistedAtStart && rollbackEligible && existsSync(targetDir)) {
      const unsafe = unsafeToRemove(targetDir);
      if (unsafe) {
        // Refusing leaves the target in place and says why. That is strictly
        // better than deleting through a symlink: the operator can inspect it,
        // and `pj init` over an existing directory is a supported path.
        errors.push(`fresh-target rollback refused: ${unsafe}`);
        phases.push({
          id: "project.rollback",
          status: "failed",
          changedFiles: [],
          message: errors.at(-1),
        });
      } else try {
        rmSync(targetDir, { recursive: true, force: true });
        // Report what survived rather than erasing the record.
        //
        // This used to be `changedFiles.length = 0`, which claimed the
        // transaction had changed nothing — while every write it made OUTSIDE
        // the target was still on disk. A run that installed a global skill
        // link and rewrote ~/.claude/settings.json reported `changedFiles: []`
        // and deleted the only thing that referenced them.
        const insideTarget = (path: string) => {
          const relative = relativePath(resolve(targetDir), resolve(path));
          return relative === "" || (!relative.startsWith("..") && !isAbsolute(relative));
        };
        const orphaned = [...new Set(changedFiles.filter((path) => !insideTarget(path)))].sort();
        changedFiles.length = 0;
        changedFiles.push(...orphaned);
        logs.push(`Rolled back newly-created target: ${targetDir}`);
        for (const path of orphaned) logs.push(`  not undone (outside the target): ${path}`);
        phases.push({
          id: "project.rollback",
          status: "changed",
          changedFiles: orphaned,
          message: orphaned.length
            ? `Removed the newly-created target; ${orphaned.length} change(s) outside it were NOT undone`
            : "Removed the newly-created target after transaction failure",
        });
      } catch (error) {
        errors.push(`fresh-target rollback failed: ${error instanceof Error ? error.message : String(error)}`);
        phases.push({
          id: "project.rollback",
          status: "failed",
          changedFiles: [],
          message: errors.at(-1),
        });
      }
    }

    return {
      recipeId: this.metadata.id,
      ok: errors.length === 0 && Boolean(audit?.ok),
      dryRun: Boolean(ctx.dryRun),
      changedFiles: [...new Set(changedFiles)].sort(),
      logs,
      errors,
      phases,
      plan,
      mode,
      audit,
      selectedOperations: normalized.selectedOperations ?? [],
      selectedParityRules: normalized.selectedRuleIds ?? [],
      migrationReport,
      warnings,
    };
  }

  protected printNextSteps(): void {
    // Project init surfaces format the structured result themselves.
  }
}
