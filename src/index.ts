#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { Command, CommanderError, Option } from "commander";
import type { CommandContext } from "./commands/Command";
import {
  RECIPE_REGISTRY,
  COMMAND_REGISTRY,
  getRecipeNames,
  getRecipeInfo,
  getCommandNames,
  getCommandInfo,
  getCommandsByGroup,
} from "./utils/registry";
import { cancel, multiselect, text, isCancel } from "@clack/prompts";
import { recipeRegistry, lifecycleContext, runAudit, runMigration, runMigrationForRules, formatAuditReport, formatMigrationReport, formatRulePicker, getParityRuleIds, runMomoReadinessAudit, formatMomoReadinessReport, type AuditFinding } from "./parity/index";
import {
  boardDelivery,
  doctorProjectRegistry,
  formatProjectInitPlan,
  formatProjectList,
  loadProjectRegistry,
  getProject,
  registryRequest,
  resolveRegistryLocation,
  planProjectInit,
  projectRegistryPath,
  projectRecordEquivalent,
  removeProjectRecord,
  projectTargetDirUnder,
  type BoardDelivery,
} from "./project/index";
import { readProjectInfo, doctorCurrentProject } from "./project/info";
import { DomainError, editDomainEdges, getDomain, initDomain, showDomain } from "./project/domainOps";
import { formatDomainEdgeResult, formatDomainInit, formatDomainList, formatDomainShow } from "./project/domainRender";
import { manifestDisplayId } from "./project/registryClient";
import { resolveBoardUrl } from "./project/boardUrl";
import { resolveDashboardUrl } from "./project/dashboardUrl";
import { formatIdentityReport, linkProjectBoard, reconcileProjectIdentity } from "./project/identity";
import { RebindError, rebindProject, type RebindResult } from "./project/rebind";
import { RenameError, renameProject, type RenameResult, type RenameStepStatus } from "./project/rename";
import {
  BoardError,
  fetchModules,
  fetchRecentTickets,
  fetchStartedTickets,
  resolveBoardContext,
  resolveProject,
  resolveProvider,
} from "./project/boardQuery";
import { formatModuleList, formatTicketTable } from "./project/boardRender";
import { openUrl } from "./project/openUrl";
import { describeProject, formatProjectDescription } from "./describe/index";
import { computeRepoActivityBatch } from "./describe/activity";
import { runChecklist } from "./describe/checklist";
import type { ProjectRecipeInput, ProjectRecipeResult } from "./recipes/ProjectRecipe";
import { projectNotebookDryRunProjection } from "./recipes/NotebookRecipe";
import { PJANGLER_VERSION } from "./utils/version";
import { exitAfterFlush, guardBrokenPipe, writeStdout } from "./utils/stdout";
import { bold, cyan, dim, green, red, yellow, glyph, heading } from "./utils/style";
import type { MigrationReport } from "./parity/index";
import { isNotebookJsonInvocation, notebookParserFailureEnvelope, registerNotebookCli } from "./notebook/cli";
import { BOARD_ROUTING_PATH, BOARD_ROUTING_PORT, BOARD_ROUTING_TOKENS_ENV, boardRoutingTokenDigests, readBoardRouting, startBoardRoutingServer } from "./project/boardRouting";
import { registerBindingCli } from "./binding/cli";
import { notebookEnvelopeExitCode, renderNotebookJson } from "./notebook/output";
import { registerSkillsCli } from "./skills/cli";
import { registerCrankCli } from "./crank/cli";
import { registerDailyUpdateCli } from "./daily-update/cli";
import { registerGraveyardCli } from "./graveyard/cli";
import { initHint } from "./graveyard/state";
import { ImportProject } from "./commands/ImportProject";

/** Red ✖ prefix for user-facing error lines. */
const xmark = `${red(glyph.fail)}`;

type JsonObject = Record<string, unknown>;

interface ProjectInitCliOptions {
  description?: string;
  targetDir?: string;
  sourceSkill?: string;
  primaryLanguage?: string;
  obsidianPlugin?: boolean;
  apply?: boolean;
  dryRun?: boolean;
  live?: boolean;
  id?: string;
  slug?: string;
  identifier?: string;
  ticketProvider?: string;
  boardId?: string;
  boardUrl?: string;
  skipBoard?: boolean;
  workspace?: string;
  registry?: string;
  force?: boolean;
  yes?: boolean;
  tui?: boolean;
  json?: boolean;
}

interface ProjectInitSelection {
  selectedOperations: string[];
  selectedParityRules: string[];
}

function printMigrationReport(report: MigrationReport, asJson: boolean): void {
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatMigrationReport(report));
  }
}

async function promptForRuleIds(rules: AuditFinding[]): Promise<string[]> {
  // Which rules are offered, and in what order, is unchanged — only how they
  // are rendered. formatRulePicker is pure presentation over this same list.
  const fixable = rules.filter((rule) => rule.fixable);
  const { message, options } = formatRulePicker(fixable);

  if (!options.length) {
    return [];
  }

  const initialValues = fixable
    .filter((rule) => rule.status !== "pass" && rule.status !== "skip")
    .map((rule) => rule.id);

  const selected = await multiselect<string>({
    message,
    options,
    initialValues,
  });

  if (isCancel(selected)) {
    return [];
  }

  return selected;
}

function readJson(path: string): JsonObject | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as JsonObject) : undefined;
  } catch {
    return undefined;
  }
}

function findGitRoot(cwd: string): string | undefined {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  if (result.status !== 0) return undefined;
  return resolve(result.stdout.trim());
}

function packageNameToProjectName(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const name = value.split("/").pop() ?? value;
  return name
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .trim();
}

interface LocalProjectDefaults { name: string; description: string; slug?: string; identifier?: string; ticketProvider?: string; workspace?: string }

function deriveProjectDefaults(targetDir: string): LocalProjectDefaults {
  const manifest = readJson(join(targetDir, ".project.json"));
  const pkg = readJson(join(targetDir, "package.json"));
  const name =
    String(manifest?.project_name ?? "").trim() ||
    packageNameToProjectName(typeof pkg?.name === "string" ? pkg.name : undefined) ||
    packageNameToProjectName(basename(targetDir)) ||
    "Project";
  const ticketProvider = manifest?.ticket_provider && typeof manifest.ticket_provider === "object" ? (manifest.ticket_provider as JsonObject) : {};
  return {
    name,
    description: String(manifest?.project_description ?? pkg?.description ?? ""),
    // PJAN-140: a legacy dotted slug adopts as its canonical id; an invalid
    // explicit id passes through as written so the plan refuses it.
    slug: manifestDisplayId(manifest),
    identifier: typeof ticketProvider.identifier === "string" ? ticketProvider.identifier : undefined,
    ticketProvider: typeof ticketProvider.type === "string" ? ticketProvider.type : undefined,
    workspace: typeof ticketProvider.workspace === "string" ? ticketProvider.workspace : undefined,
  };
}

function isInteractiveProjectInit(options: ProjectInitCliOptions): boolean {
  return !options.json && !options.yes && options.tui !== false && Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

async function promptTextValue(message: string, initialValue?: string): Promise<string> {
  const value = await text({
    message,
    initialValue,
    validate: (input) => input?.trim() ? undefined : "Required",
  });
  if (isCancel(value)) {
    cancel("project init cancelled");
    process.exit(1);
  }
  return value.trim();
}

/**
 * Say — unmissably — whether this init ended with a board the provider
 * confirmed.
 *
 * The reported defect was an ingress that "seemed to work without incident"
 * while silently doing less than the operator believed: no board, `board_id`
 * left "", exit 0, and not one line of output about any of it. Eleven of
 * twenty-four registry records were built that way.
 *
 * So the rule is now: `pj init` claims success only when the board is
 * confirmed. `--skip-board` is the one path that is allowed to end unlinked,
 * because the operator asked for it — it still prints a warning block, it just
 * does not fail. Everything else is a failed ingress and exits non-zero, with
 * the two commands that actually fix it.
 *
 * Returns true when the ingress delivered what it promised.
 */
function reportBoardDelivery(board: BoardDelivery, slug: string, skipRequested: boolean, reached = true): boolean {
  if (board.confirmed) {
    console.log(`  ${green(glyph.pass)} ${bold("Board linked")}  ${dim(glyph.dot)}  ${cyan(`${board.provider}/${board.workspace}/${board.identifier}`)}  ${dim(board.boardId)}`);
    return true;
  }
  if (!reached && !skipRequested) {
    // The transaction failed BEFORE the ticket-provider phase, so no adapter was
    // ever called. Saying "the board was not confirmed ... once the provider
    // credential resolves" here blamed the credential for a failure that was
    // somewhere else entirely (PJAN-209). The errors above are the problem.
    console.error("");
    console.error(`  ${xmark} ${bold("Board step not reached")}  ${dim(glyph.dot)}  ${cyan(slug)}`);
    console.error(`     ${dim("project init failed before the ticket-provider phase; no board was created or looked up")}`);
    console.error(`     ${dim("fix the error(s) above, then re-run the same command. The provider credential is not the cause.")}`);
    console.error("");
    return false;
  }
  const mark = skipRequested ? `${yellow(glyph.warn)}` : xmark;
  const title = skipRequested ? "No ticket board (--skip-board)" : "No ticket board";
  const log = skipRequested ? console.log : console.error;
  log("");
  log(`  ${mark} ${bold(title)}  ${dim(glyph.dot)}  ${cyan(slug)}`);
  log(`     ${dim(`the ${board.provider} board was not confirmed; the record stays state=${board.state} with board_id ""`)}`);
  // Only a SUPPRESSED action needs its plan reason repeated. When the action
  // ran and came back empty, the adapter's own log line above already said why,
  // and echoing the intent underneath it reads like a contradiction.
  if (!board.intended && board.reason) log(`     ${dim(`why: ${board.reason}`)}`);
  if (!skipRequested) {
    log(`     ${dim("fix:")} ${cyan(`pj link ${slug} <board-id> --apply`)} ${dim("to bind an existing board")}`);
    log(`     ${dim("  or")} ${cyan(`pj init --target-dir <repo>`)} ${dim("again once the provider credential resolves")}`);
    log(`     ${dim("  or")} ${cyan("--skip-board")} ${dim("if this project is meant to have none")}`);
  }
  log("");
  return skipRequested;
}

function projectInitActionLabel(action: ReturnType<typeof planProjectInit>["actions"][number]): string {
  switch (action.kind) {
    case "registry.upsert":
      return "Refresh the project registry index";
    case "copier.copy.commonproject":
      return action.data.project_type && action.data.project_type !== "base"
        ? `Render CommonProject scaffold (${action.data.project_type})`
        : "Render CommonProject scaffold";
    case "project.write-manifest":
      return "Write authoritative repo-local .project.json";
    case "ticket-provider.create-or-link":
      return "Create/link ticket provider project";
    default:
      return (action as { kind: string }).kind;
  }
}

function registryNeedsUpsert(plan: ReturnType<typeof planProjectInit>): boolean {
  const registry = loadProjectRegistry(plan.registryPath);
  const existing = registry.projects[plan.project.slug];
  if (!existing) return true;
  return !projectRecordEquivalent(existing, plan.project);
}

function actionNeedsRun(plan: ReturnType<typeof planProjectInit>, kind: string, syncMode: boolean): boolean {
  if (kind === "registry.upsert") return registryNeedsUpsert(plan);
  if (kind === "project.write-manifest") {
    const action = plan.actions.find((item) => item.kind === "project.write-manifest");
    if (!action || action.kind !== "project.write-manifest") return false;
    const next = `${JSON.stringify(action.manifest, null, 2)}\n`;
    return !existsSync(action.path) || readFileSync(action.path, "utf8") !== next;
  }
  if (kind === "copier.copy.commonproject") return true;
  if (kind === "ticket-provider.create-or-link") return plan.actions.some((action) => action.kind === kind && action.enabled);
  return true;
}

async function selectProjectInitOperations(input: {
  plan: ReturnType<typeof planProjectInit>;
  auditRules: AuditFinding[];
  syncMode: boolean;
  options: ProjectInitCliOptions;
}): Promise<ProjectInitSelection> {
  const planOperations = input.plan.actions
    .filter((action) => actionNeedsRun(input.plan, action.kind, input.syncMode))
    .map((action) => ({
      value: action.kind,
      label: projectInitActionLabel(action),
      hint: action.kind === "registry.upsert" ? input.plan.registryPath : action.kind,
    }));
  const parityOperations = input.auditRules
    .filter((rule) => rule.fixable && rule.status !== "pass" && rule.status !== "skip")
    .map((rule) => ({
      value: `parity:${rule.id}`,
      label: `${rule.title}`,
      hint: `${rule.id}: ${rule.summary}`,
    }));
  const operations = [...planOperations, ...parityOperations];
  const all = operations.map((operation) => operation.value);
  if (input.options.yes || (input.options.apply && !isInteractiveProjectInit(input.options))) {
    return {
      selectedOperations: all,
      selectedParityRules: parityOperations.map((operation) => operation.value.replace(/^parity:/, "")),
    };
  }
  if (input.options.dryRun || !isInteractiveProjectInit(input.options)) {
    return { selectedOperations: [], selectedParityRules: [] };
  }
  if (!operations.length) return { selectedOperations: [], selectedParityRules: [] };
  const selected = await multiselect<string>({
    message: "Select project init operations to run:",
    options: operations,
    initialValues: all,
  });
  if (isCancel(selected)) {
    cancel("project init cancelled");
    process.exit(1);
  }
  return {
    selectedOperations: selected,
    selectedParityRules: selected.filter((value) => value.startsWith("parity:")).map((value) => value.replace(/^parity:/, "")),
  };
}

async function resolveProjectInitTarget(name: string | undefined, options: ProjectInitCliOptions): Promise<LocalProjectDefaults & { targetDir: string; syncMode: boolean; boardId?: string }> {
  const interactive = isInteractiveProjectInit(options);
  const cwd = process.cwd();
  const cwdGitRoot = findGitRoot(cwd);
  let targetDir = options.targetDir ? resolve(options.targetDir) : undefined;

  // A positional name is a request to CREATE `./<name>`. It is never a request
  // to rename where you are standing.
  //
  // This block used to come AFTER the cwd-git-root adoption below, so
  // `pj init sidepiece` inside /home/delorenj/code/33GOD never looked at
  // `sidepiece` as a directory at all: targetDir was already the 33GOD root,
  // `syncMode` was true because that root is a git root, and the name survived
  // only as the DISPLAY name — which init then wrote into .project.json,
  // .copier-answers.yml, every _bmad config and the live registry row. No new
  // directory, one silently renamed platform, exit 0.
  //
  // findGitRoot is `git rev-parse --show-toplevel`, which answers with the repo
  // ROOT from any depth, so this fired from subdirectories too.
  //
  // The help text has always said the positional is "omit inside an existing
  // git repo": adoption is what you get when you say NOTHING. So adoption is
  // now conditional on there being no name to honour.
  if (!targetDir && name) {
    targetDir = projectTargetDirUnder(name, cwd);
    // A project directory inside an existing repo is legal and occasionally
    // wanted, but it is never what someone means by accident. Say it out loud.
    if (cwdGitRoot && !options.json) {
      console.error(`${yellow(glyph.warn)} ${dim(`creating ${targetDir} inside the existing repo ${cwdGitRoot}`)}`);
    }
  }

  if (!targetDir && cwdGitRoot) {
    targetDir = cwdGitRoot;
  }

  // Not every project is a git repo. DeLoDocs is Syncthing-only: it carries a
  // .project.json and no .git. Standing in one with no name is the same request
  // as standing in a git root -- adopt it -- not an error demanding --target-dir.
  if (!targetDir && !name && existsSync(join(cwd, ".project.json"))) {
    targetDir = cwd;
  }

  if (!targetDir && interactive) {
    const promptedName = await promptTextValue("Project name", packageNameToProjectName(basename(cwd)));
    targetDir = resolve(await promptTextValue("Project directory", projectTargetDirUnder(promptedName, cwd)));
    name = promptedName;
  }

  if (!targetDir) {
    throw new Error("Project name or --target-dir is required when project init is not run inside a git repo or a directory carrying .project.json");
  }

  const targetExists = existsSync(targetDir);
  if (targetExists && !statSync(targetDir).isDirectory()) throw new Error(`Target path is not a directory: ${targetDir}`);
  const targetGitRoot = targetExists ? findGitRoot(targetDir) : undefined;
  // PJAN-84: adopt anything that is ALREADY a pjangler project, not only a git root.
  //
  // `syncMode` used to mean "this directory is a git root". A failed init over a
  // pre-existing target leaves an orphan carrying .project.json,
  // .copier-answers.yml, mise.toml, _bmad/ and the CLI roots but NO .git and no
  // registry row — so re-planning it reported `mode: create` and proposed
  // `copier.copy.commonproject` again, re-rendering the template over a
  // populated tree. Every retry produced the same orphan, which is what "fails
  // in a new way on every repo" actually was.
  //
  // `.project.json` is the canonical manifest and the thing `sot.project-json`
  // owns; `.copier-answers.yml` is proof a render already happened. Either one
  // means this is not greenfield, so finish what is here instead of starting
  // over. Copier's post-render tasks were made idempotent in PJAN-82, so an
  // adopting re-render no longer destroys .gitignore or a hand-written
  // CLAUDE.md — which is what made adoption safe to do at all.
  const alreadyScaffolded = targetExists && (
    existsSync(join(targetDir, ".project.json"))
    || existsSync(join(targetDir, ".copier-answers.yml"))
  );
  const syncMode = Boolean(
    (targetGitRoot && resolve(targetGitRoot) === resolve(targetDir))
    || alreadyScaffolded,
  );

  // The MCP bootstrap tool has refused this since day one
  // (mcp-server.ts: "Target already exists"). The CLI never did, so
  // `pj init foo` onto a populated non-pjangler directory renders copier over
  // whatever is in it. syncMode targets are exempt — adopting a half-built
  // project is the whole point of PJAN-84.
  if (targetExists && !syncMode && !options.force && readdirSync(targetDir).length > 0) {
    throw new Error(`Target already exists and is not empty: ${targetDir} (pass --force to render over it)`);
  }

  const defaults = targetExists ? deriveProjectDefaults(targetDir) : { name: packageNameToProjectName(basename(targetDir)) ?? "Project", description: "" };
  if (!name && interactive && !syncMode) {
    name = await promptTextValue("Project name", defaults.name);
  }

  return {
    name: name ?? defaults.name,
    targetDir,
    description: options.description ?? defaults.description,
    syncMode,
    slug: options.id ?? options.slug ?? defaults.slug,
    identifier: options.identifier ?? defaults.identifier,
    // Only what the operator typed: the planner inherits the recorded board
    // itself, and has to tell "keep it" from "use this one" (PJAN-263).
    boardId: options.boardId,
    ticketProvider: options.ticketProvider ?? defaults.ticketProvider,
    workspace: options.workspace ?? defaults.workspace,
  };
}

/**
 * Recipes whose `init` requires a resolved plan that only a higher-level
 * command builds: ProjectRecipe reads `input.actions`/`input.plan` and
 * NotebookRecipe reads `input.plan`, but `pj add` / `pj recipe run` have no
 * plan to give them — they used to pass `{}` and crash with a TypeError
 * (PJAN-114). They are rejected cleanly here instead, naming the real door.
 * Every entry point that scaffolds a recipe by name funnels through
 * runRecipeSubsystem, so this one seam covers `pj add <id>`,
 * `pj recipe run <id>` and the deprecated `pj init <id>` forwarding.
 */
const PLAN_BACKED_RECIPE_GUIDANCE: Record<string, string> = {
  project: '"pj add project" cannot scaffold a project from a name alone — use "pj init" to create or sync a project.',
  notebook: '"pj add notebook" cannot bootstrap the Project Notebook — use "pj notebook" (or "pj init") instead.',
};

/** Shared body for scaffolding a single subsystem/recipe into the cwd. Used by
 * `pjangler add`, `pjangler recipe run`, and the deprecated `pjangler init <subsystem>`. */
async function runRecipeSubsystem(name: string, options: { force?: boolean; dryRun?: boolean; json?: boolean }): Promise<void> {
  const context: CommandContext = {
    targetDir: process.cwd(),
    force: options.force || false,
    dryRun: options.dryRun || false,
  };
  try {
    if (!recipeRegistry.get(name)) {
      console.error(`${xmark} Unknown subsystem: ${bold(name)}`);
      console.error(`  ${dim("Available:")} ${getRecipeNames().map((available) => cyan(available)).join(dim(", "))}`);
      process.exit(1);
    }
    const guidance = PLAN_BACKED_RECIPE_GUIDANCE[name];
    if (guidance) {
      if (options.json) console.log(JSON.stringify({ ok: false, error: guidance }, null, 2));
      else console.error(`${xmark} ${guidance}`);
      process.exit(1);
    }
    const result = await recipeRegistry.initRecipe(
      name,
      lifecycleContext(context.targetDir, Boolean(context.dryRun), false, context),
      {},
    );
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else {
      for (const line of result.logs) console.log(line.split("\n").map((part) => part ? `  ${part}` : part).join("\n"));
      for (const error of result.errors) console.error(`${xmark} ${error}`);
    }
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.error(`${xmark} Error scaffolding ${bold(name)}:`, error);
    process.exit(1);
  }
}

const program = new Command();
const commandArgs = process.argv.slice(2);
if (commandArgs.includes("--usage-spec") && !commandArgs.slice(0, commandArgs.indexOf("--usage-spec")).includes("--")) {
  process.stdout.write(readFileSync(new URL("./pj.usage.kdl", import.meta.url), "utf8"));
  process.exit(0);
}
program.exitOverride();
program.configureOutput({
  writeErr: (text) => { if (!isNotebookJsonInvocation(commandArgs)) process.stderr.write(text); },
});
registerNotebookCli(program);
registerBindingCli(program);

program
  .name("pjangler")
  .description("Project subsystem bootstrapper CLI")
  .version(PJANGLER_VERSION);

// ============================================================================
// INIT COMMAND
// ============================================================================

program
  .command("init")
  .argument("[name]", "Name of a NEW project; creates ./<name>. Omit to adopt the repo you are standing in.")
  .description("Initialize the project manifest, scaffold and registry index")
  .option("--description <text>", "Project description")
  .option("--target-dir <path>", "Adopt an existing repo at this path (the only way to init a directory you are not standing in)")
  .option("--source-skill <path>", "Source skill/template provenance path")
  .option("--primary-language <language>", "Primary language recorded for the project (default: the recorded one, else the project type's, else python)")
  .option("--obsidian-plugin", "Render the CommonProject variant built on the canonical Obsidian sample plugin (new projects; on an existing repo, records one that already is a plugin)")
  .option("--apply", "Write the project manifest, render the scaffold and refresh its index")
  .option("--dry-run", "Preview changes without writing files (default)")
  .option("--live", "Allow host-level external effects (systemd, notebook reconcile). The ticket board is created by default and does not need this.")
  .option("--id <project-id>", "Canonical project ID (case-insensitive)")
  .addOption(new Option("--slug <slug>", "Legacy alias for --id").hideHelp())
  .option("--identifier <identifier>", "Provider ticket prefix (board metadata)")
  .option("--ticket-provider <type>", "Ticket provider: plane | trello (default: existing binding or plane)")
  .option("--board-id <id>", "Board id (Plane project UUID or Trello board id)")
  .option("--board-url <url>", "Deprecated no-op; board URLs are derived from provider + workspace + board-id")
  .option("--skip-board", "Do not create or link a ticket board (the record stays unlinked, and init says so)")
  .option("--workspace <name>", "Ticket workspace/org (Plane workspace; blank for Trello)")
  .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
  .option("-f, --force", "Allow replacing an existing registry entry, re-rendering files, and renaming an already-registered project")
  .option("-y, --yes", "Apply every proposed operation without prompting")
  .option("--no-tui", "Disable interactive prompts")
  .option("--json", "Output machine-parseable JSON")
  .action(async (name: string | undefined, options: ProjectInitCliOptions) => {
    // Back-compat: `pjangler init <subsystem>` used to scaffold a component.
    // That is now `pjangler add <subsystem>`; forward with a deprecation notice.
    if (name && getRecipeNames().includes(name)) {
      if (!options.json) {
        console.error(`${yellow(glyph.warn)} ${dim(`"pjangler init ${name}" is deprecated — use "pjangler add ${name}". Forwarding…`)}`);
      }
      await runRecipeSubsystem(name, { force: options.force, dryRun: options.dryRun });
      return;
    }
    // PJAN-247 necromancer hint: one stderr line when a dead project already
    // looks like this one. Reads only a recorded scan; never blocks or fails init.
    if (name) initHint(name);
    await runProjectInit(name, options);
  });

// ============================================================================
// ADD COMMAND (scaffold a subsystem/component into the current repo)
// ============================================================================

program
  .command("add")
  .argument("<subsystem>", "Subsystem to scaffold (mise, docker, node, agent-hooks, …)")
  .description("Scaffold a subsystem/component into the current repo")
  .option("--dry-run", "Preview changes without writing files")
  .option("-f, --force", "Overwrite existing files")
  .action(async (subsystem: string, options) => {
    await runRecipeSubsystem(subsystem, options);
  });

// ============================================================================
// LIST COMMAND
// ============================================================================

program
  .command("subsystems")
  .description("List available subsystems")
  .action(() => {
    const width = Object.keys(RECIPE_REGISTRY).reduce((max, name) => Math.max(max, name.length), 0);
    console.log("");
    console.log(`  ${heading("Available subsystems")}`);
    console.log("");
    for (const [name, info] of Object.entries(RECIPE_REGISTRY)) {
      console.log(`  ${cyan(name.padEnd(width))}  ${dim(info.description)}`);
    }
    console.log("");
    console.log(`  ${dim("Examples")}`);
    for (const example of ["pj add mise", "pj add docker", "pj add node"]) {
      console.log(`     ${dim(glyph.pointer)} ${dim(example)}`);
    }
    console.log("");
  });

// DASHBOARD (project walkthrough home; manifest identity, never the board)
program
  .command("dashboard")
  .description("Open this project's Holocene walkthrough dashboard")
  .option("--print", "Print the resolved URL instead of opening it")
  .action(async (options: { print?: boolean }) => {
    let url: string;
    try {
      url = await resolveDashboardUrl(process.cwd());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`${xmark} ${message}`);
      process.exitCode = 1;
      return;
    }
    if (options.print) {
      console.log(url);
      return;
    }
    const outcome = await openUrl(url);
    console.log(`  ${cyan(glyph.pointer)} ${outcome.display}`);
    if (outcome.reason) console.log(`  ${dim(outcome.reason)}`);
  });

// ============================================================================
// BOARD (open this project's ticket board, or read from it)
//
// `board` keeps its original behaviour — an optional work-item ref, opened in
// a browser — and grows read subcommands underneath. Commander dispatches a
// matching subcommand name before it reaches the parent action handler, so
// `board provider` reads the board while `board 71` still opens PJAN-71.
//
// None of the subcommands take a project: they all walk up from the working
// directory to the nearest `.project.json`. The board you can read is the one
// you are standing in.
// ============================================================================

/** Print a board failure the way it was written, and stop. */
function boardFailure(error: unknown): never {
  const message = error instanceof BoardError || error instanceof Error ? error.message : String(error);
  console.error(`${xmark} ${message}`);
  process.exit(1);
}

/** `board recent [count]` — reject junk rather than silently defaulting. */
function parseTicketCount(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    console.error(`${xmark} count must be a positive integer, got "${raw}"`);
    process.exit(1);
  }
  return value;
}

const boardCmd = program
  .command("board")
  .argument("[ref]", "Work item to open (71, PJAN-71); defaults to the current branch's ticket, then the board")
  .description("Open this project's ticket board — or one work item — in a browser")
  .option("--print", "Print the resolved URL instead of opening it")
  .action(async (ref: string | undefined, options: { print?: boolean }) => {
    const url = resolveBoardUrl(process.cwd(), ref);
    if (!url) {
      console.error(`${xmark} No ticket board here: need a .project.json with ticket_provider.board_id`);
      process.exit(1);
    }
    if (options.print) {
      console.log(url);
      return;
    }
    const outcome = await openUrl(url);
    // The URL is always shown, opened or not. A browser that silently failed
    // to appear leaves you with nothing; a printed link leaves you with the
    // thing you actually wanted.
    console.log(`  ${cyan(glyph.pointer)} ${outcome.display}`);
    if (outcome.reason) console.log(`  ${dim(outcome.reason)}`);
  });

boardCmd
  .command("provider")
  .description("Print this project's ticket provider (plane|trello)")
  .option("--json", "Emit the provider as a JSON string")
  .action((options: { json?: boolean }) => {
    try {
      const provider = resolveProvider(resolveProject(process.cwd()));
      console.log(options.json ? JSON.stringify(provider) : provider);
    } catch (error) {
      boardFailure(error);
    }
  });

boardCmd
  .command("slug")
  .description("Print this project's slug")
  .option("--json", "Emit the slug as a JSON string")
  .action((options: { json?: boolean }) => {
    try {
      const slug = resolveProject(process.cwd()).slug;
      console.log(options.json ? JSON.stringify(slug) : slug);
    } catch (error) {
      boardFailure(error);
    }
  });

boardCmd
  .command("status")
  .description("List work items in a started state, most recently added or updated first")
  .option("--json", "Emit the work items as JSON")
  .option("--limit <count>", "Show at most this many work items")
  .action(async (options: { json?: boolean; limit?: string }) => {
    try {
      const context = resolveBoardContext(process.cwd());
      const limit = options.limit === undefined ? undefined : parseTicketCount(options.limit, 0);
      const tickets = await fetchStartedTickets(context, limit);
      if (options.json) {
        console.log(JSON.stringify(tickets, null, 2));
        return;
      }
      if (!tickets.length) {
        console.log(`  ${dim(`Nothing started on ${context.slug}.`)}`);
        return;
      }
      for (const line of formatTicketTable(tickets)) console.log(line);
    } catch (error) {
      boardFailure(error);
    }
  });

boardCmd
  .command("recent")
  .argument("[count]", "How many work items to show", "5")
  .description("List the most recently added or updated work items in any state")
  .option("--json", "Emit the work items as JSON")
  .action(async (count: string | undefined, options: { json?: boolean }) => {
    try {
      const context = resolveBoardContext(process.cwd());
      const tickets = await fetchRecentTickets(context, parseTicketCount(count, 5));
      if (options.json) {
        console.log(JSON.stringify(tickets, null, 2));
        return;
      }
      if (!tickets.length) {
        console.log(`  ${dim(`No work items on ${context.slug}.`)}`);
        return;
      }
      for (const line of formatTicketTable(tickets)) console.log(line);
    } catch (error) {
      boardFailure(error);
    }
  });

boardCmd
  .command("modules")
  .description("List this project's modules")
  .option("--json", "Emit the modules as JSON")
  .action(async (options: { json?: boolean }) => {
    try {
      const context = resolveBoardContext(process.cwd());
      const modules = await fetchModules(context);
      if (options.json) {
        console.log(JSON.stringify(modules, null, 2));
        return;
      }
      if (!modules.length) {
        console.log(`  ${dim(`No modules on ${context.slug}.`)}`);
        return;
      }
      for (const line of formatModuleList(modules)) console.log(line);
    } catch (error) {
      boardFailure(error);
    }
  });

// ============================================================================
// PROJECT REGISTRY COMMANDS
// ============================================================================

const projectCmd = program
  .command("project", { hidden: true })
  .description("Legacy aliases for project commands");

projectCmd
  .command("init")
  .argument("[name]", "Project display name")
  .description("Plan or apply a registry-backed CommonProject initialization or legacy repo sync")
  .option("--description <text>", "Project description")
  .option("--target-dir <path>", "Adopt an existing repo at this path (the only way to init a directory you are not standing in)")
  .option("--source-skill <path>", "Source skill/template provenance path")
  .option("--primary-language <language>", "Primary language recorded for the project (default: the recorded one, else the project type's, else python)")
  .option("--obsidian-plugin", "Render the CommonProject variant built on the canonical Obsidian sample plugin (new projects; on an existing repo, records one that already is a plugin)")
  .option("--apply", "Write the project manifest, render the scaffold and refresh its index")
  .option("--dry-run", "Preview changes without writing files (default)")
  .option("--live", "Allow host-level external effects (systemd, notebook reconcile). The ticket board is created by default and does not need this.")
  .option("--id <project-id>", "Canonical project ID (case-insensitive)")
  .addOption(new Option("--slug <slug>", "Legacy alias for --id").hideHelp())
  .option("--identifier <identifier>", "Provider ticket prefix (board metadata)")
  .option("--ticket-provider <type>", "Ticket provider: plane | trello (default: existing binding or plane)")
  .option("--board-id <id>", "Board id (Plane project UUID or Trello board id)")
  .option("--board-url <url>", "Deprecated no-op; board URLs are derived from provider + workspace + board-id")
  .option("--skip-board", "Do not create or link a ticket board (the record stays unlinked, and init says so)")
  .option("--workspace <name>", "Ticket workspace/org (Plane workspace; blank for Trello)")
  .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
  .option("-f, --force", "Allow replacing an existing registry entry, re-rendering files, and renaming an already-registered project")
  .option("-y, --yes", "Apply every proposed operation without prompting")
  .option("--no-tui", "Disable interactive prompts")
  .option("--json", "Output machine-parseable JSON")
  .action((name: string | undefined, options: ProjectInitCliOptions) => {
    if (!options.json) console.error(`${yellow(glyph.warn)} ${dim("\"pjangler project init\" is deprecated — use \"pjangler init\".")}`);
    return runProjectInit(name, options);
  });

/** Full project bootstrap: plan + (optionally) apply the registry/scaffold/manifest. */
async function runProjectInit(name: string | undefined, options: ProjectInitCliOptions): Promise<void> {
    try {
      const target = await resolveProjectInitTarget(name, options);
      const interactive = isInteractiveProjectInit(options);
      const apply = Boolean(!options.dryRun && (options.yes || options.apply || interactive));
      const plan = planProjectInit({
        name: target.name,
        description: target.description,
        targetDir: target.targetDir,
        sourceSkill: options.sourceSkill,
        primaryLanguage: options.primaryLanguage,
        projectType: options.obsidianPlugin ? "obsidian-plugin" : undefined,
        apply,
        live: options.live ?? false,
        projectSlug: target.slug,
        projectIdentifier: target.identifier,
        // The planner inherits the canonical binding itself; a display default
        // is not an explicit request to revive a skipped provider.
        ticketProvider: options.ticketProvider,
        boardId: target.boardId,
        boardUrl: options.boardUrl,
        skipPlane: options.skipBoard ?? false,
        boardWorkspace: target.workspace,
        registryPath: options.registry,
        force: options.force ?? false,
        overwrite: options.force ?? false,
        cwd: process.cwd(),
        scaffold: !target.syncMode,
      });
      // PJAN-115: the sync pre-audit must judge against the registry the
      // operator chose. runAudit's second parameter is the --registry
      // override; without it the plan wrote registry A while this audit
      // judged the repo against the default registry.
      const preAudit = target.syncMode ? await runAudit(target.targetDir, options.registry) : undefined;
      const selection = await selectProjectInitOperations({
        plan,
        auditRules: preAudit?.rules ?? [],
        syncMode: target.syncMode,
        options,
      });
      const selectedPlanActionKinds = new Set(selection.selectedOperations.filter((value) => !value.startsWith("parity:")));
      const selectedPlan = {
        ...plan,
        apply,
        dryRun: !apply,
        actions: apply ? plan.actions.filter((action) => selectedPlanActionKinds.has(action.kind)) : plan.actions,
      };

      if (!apply) {
        const notebookPlan = projectNotebookDryRunProjection(plan, target.syncMode ? "sync" : "create");
        const payload = {
          ...plan,
          mode: target.syncMode ? "sync" : "create",
          audit: preAudit,
          board: boardDelivery(plan),
          notebookPlan,
          proposedOperations: [
            ...plan.actions
              .filter((action) => actionNeedsRun(plan, action.kind, target.syncMode))
              .map((action) => action.kind),
            ...(preAudit?.rules ?? [])
              .filter((rule) => rule.fixable && rule.status !== "pass" && rule.status !== "skip")
              .map((rule) => `parity:${rule.id}`),
          ],
        };
        if (options.json) console.log(JSON.stringify(payload, null, 2));
        else {
          console.log(formatProjectInitPlan(plan));
          console.log(`  ${bold("Project Notebook")} ${dim(`(${notebookPlan.phases.length} phases)`)}`);
          for (const phase of notebookPlan.phases) {
            console.log(`     ${cyan(glyph.bullet)} ${phase.id} ${dim(`[${phase.scope}/${phase.status}] ${phase.summary}`)}`);
          }
          if (payload.proposedOperations.length) {
            console.log(`  ${bold("Proposed operations")} ${dim(`(${payload.proposedOperations.length})`)}`);
            for (const operation of payload.proposedOperations) console.log(`     ${cyan(glyph.bullet)} ${operation}`);
          } else {
            console.log(`  ${green(glyph.pass)} ${dim("Project is already in parity.")}`);
          }
          console.log("");
        }
        return;
      }

      const projectInput: ProjectRecipeInput = {
        plan: selectedPlan,
        mode: target.syncMode ? "sync" : "create",
        selectedRuleIds: selection.selectedParityRules,
        selectedOperations: selection.selectedOperations,
        quiet: Boolean(options.json),
      };
      const result = await recipeRegistry.initRecipe(
        "project",
        // PJAN-115: the eligibility and postcondition audits run inside this
        // context (ProjectRecipe spreads it into every auditRecipes call).
        // Carrying the --registry override here is what keeps them from
        // judging the transaction against the default registry while the
        // plan itself writes the override.
        lifecycleContext(target.targetDir, false, false, {
          force: options.force ?? false,
          live: options.live ?? false,
          quiet: Boolean(options.json),
          registryPath: options.registry,
        }),
        projectInput,
      ) as ProjectRecipeResult;
      // The board is read off the plan the transaction actually finished with
      // (ProjectRecipe refreshes it from the canonical manifest), never off the
      // plan we hoped for on the way in.
      // Actions the operator did not select are filtered out of `selectedPlan`
      // — including a suppressed board action. Read the OUTCOME off the plan
      // the transaction finished with, but the INTENT off the full plan, or a
      // `--skip-board` run loses the very reason it has no board. That
      // filtering is what made the original defect invisible.
      const board = boardDelivery({ ...result.plan, actions: plan.actions });
      const skipRequested = Boolean(options.skipBoard || (!board.intended && board.state === "skipped"));
      const boardDelivered = board.confirmed || skipRequested;
      // Did the transaction get as far as the ticket-provider adapter? Only then
      // is "the board was not confirmed" a statement about the provider.
      const boardStepReached = result.phases.some((phase) => phase.id === "project.external:ticket-provider");
      if (options.json) {
        console.log(JSON.stringify({ ...result, ok: result.ok && boardDelivered, board: { ...board, reached: boardStepReached } }, null, 2));
      } else {
        console.log(formatProjectInitPlan(selectedPlan));
        for (const line of result.logs) console.log(line);
        for (const line of result.errors) console.error(`  ${xmark} ${line}`);
        if (result.migrationReport) console.log(formatMigrationReport(result.migrationReport));
        if (result.ok && result.changedFiles.length) console.log(`  ${green(glyph.pass)} ${bold("Project synchronized")}  ${dim(glyph.dot)}  ${cyan(plan.project.slug)}`);
        if (result.ok && result.changedFiles.length === 0) console.log(`  ${green(glyph.pass)} ${dim("Already in parity")}  ${dim(glyph.dot)}  ${cyan(plan.project.slug)}`);
        reportBoardDelivery(board, plan.project.slug, skipRequested, boardStepReached || result.ok);
        const rendered = selectedPlan.actions.find((action) => action.kind === "copier.copy.commonproject");
        if (result.ok && rendered?.kind === "copier.copy.commonproject" && rendered.data.project_type === "obsidian-plugin") {
          console.log(`  ${bold("Next")}  ${dim(`cd ${target.targetDir}`)}`);
          console.log(`     ${cyan("npm install")} ${dim("dev dependencies, pinned by the committed package-lock.json")}`);
          console.log(`     ${cyan("npm run dev")} ${dim("watch build -> main.js")}`);
          console.log(`     ${cyan("mise run plugin:link <vault>")} ${dim("load it in an Obsidian vault")}`);
          console.log("");
        }
      }
      process.exitCode = result.ok && boardDelivered ? 0 : 1;
    } catch (err) {
      if (options.json) {
        console.log(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }, null, 2));
      } else {
        console.error(`${xmark} project init failed:`, err instanceof Error ? err.message : err);
      }
      process.exit(1);
    }
}

const RENAME_MARK: Record<RenameStepStatus, string> = {
  planned: "plan",
  done: "done",
  already: "ok",
  skipped: "skip",
  blocked: "blocked",
  failed: "FAIL",
};

function formatRenameResult(result: RenameResult): string {
  const lines: string[] = [""];
  const headline = result.noop
    ? "Nothing to rename"
    : result.apply ? (result.ok ? "Renamed" : "Rename incomplete") : "Would rename";
  const mark = !result.ok ? red(glyph.fail) : result.apply && !result.noop ? green(glyph.pass) : yellow(glyph.warn);
  lines.push(`  ${mark} ${bold(headline)}  ${dim(glyph.dot)}  ${cyan(result.oldId)} ${dim(glyph.pointer)} ${cyan(result.newId)}${result.resumed ? dim("  (resuming an earlier run)") : ""}`);
  lines.push(`  ${dim("board".padEnd(14))} ${result.oldIdentifier || dim("(none)")} ${dim(glyph.pointer)} ${result.newIdentifier}${result.boardId ? dim(`  ${result.provider}/${result.workspace} ${result.boardId}`) : ""}`);
  lines.push(...formatProjectionReport(result));
  return lines.join("\n");
}

/** The part of a rename and a rebind that reads the same: steps, files, warnings, error. */
function formatProjectionReport(result: Pick<RenameResult, "apply" | "steps" | "changedFiles" | "warnings" | "error">): string[] {
  const lines: string[] = [""];
  const width = Math.max(...result.steps.map((step) => step.step.length));
  for (const step of result.steps) {
    const label = RENAME_MARK[step.status].padEnd(7);
    const colored = step.status === "failed" ? red(label) : step.status === "done" ? green(label) : step.status === "planned" ? yellow(label) : dim(label);
    lines.push(`  ${colored} ${step.step.padEnd(width)}  ${step.status === "failed" ? step.detail : dim(step.detail)}`);
  }
  if (result.changedFiles.length) {
    lines.push("");
    lines.push(`  ${dim(result.apply ? "files changed" : "files that would change")}`);
    for (const file of result.changedFiles) lines.push(`    ${dim(file)}`);
  }
  lines.push("");
  for (const warning of result.warnings) lines.push(`  ${yellow(glyph.warn)} ${dim(warning)}`);
  if (result.error) lines.push(`  ${red(glyph.fail)} ${result.error}`);
  if (!result.apply) lines.push(`  ${dim("dry run — re-run with --apply to write")}`);
  lines.push("");
  return lines;
}

function formatRebindResult(result: RebindResult): string {
  const lines: string[] = [""];
  const { before, after } = result;
  const headline = result.apply
    ? result.noop ? "Nothing to rebind" : result.ok ? "Rebound" : "Rebind incomplete"
    : result.resumed ? "Already bound" : "Would rebind";
  const mark = !result.ok ? red(glyph.fail) : result.apply && !result.noop ? green(glyph.pass) : yellow(glyph.warn);
  const ref = (one: { workspace: string; identifier: string; boardId: string }) =>
    one.identifier || one.boardId ? `${one.identifier || "?"} ${dim(`${one.workspace}/${one.boardId || "(new board)"}`)}` : dim("(no board)");
  lines.push(`  ${mark} ${bold(headline)}  ${dim(glyph.dot)}  ${cyan(result.project)}`);
  lines.push(`  ${dim("board".padEnd(14))} ${result.resumed && !before.boardId ? "" : `${ref(before)} ${dim(glyph.pointer)} `}${ref(after)}${after.name ? dim(`  "${after.name}"`) : ""}`);
  if (result.resumed) lines.push(`  ${dim(result.apply ? "the manifest already named this board; this run re-checked what follows it" : "the manifest already names this board; --apply re-checks what follows it")}`);
  lines.push(...formatProjectionReport(result));
  return lines.join("\n");
}

function registerProjectCommands(parent: Command, legacy = false): void {
  parent
    .command("list")
    .description("List projects in the pjangler registry")
    .option("--kind <kind>", "Which registrations to list: project (default), domain or all", "project")
    .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
    .option("--json", "Output machine-parseable JSON")
    .action(async (options) => {
      try {
        const kind = String(options.kind ?? "project").trim().toLowerCase();
        if (kind !== "project" && kind !== "domain" && kind !== "all") throw new Error(`--kind must be project, domain or all (got ${options.kind})`);
        const registry = loadProjectRegistry(options.registry ?? projectRegistryPath());
        if (options.json) {
          // project (the default) keeps today's document exactly; domain and all add the `domains` map.
          if (kind === "project") {
            const { domains: _domains, ...projectsOnly } = registry;
            console.log(JSON.stringify(projectsOnly, null, 2));
          } else if (kind === "domain") {
            const { projects: _projects, __registry_hashes: _hashes, __registry_baseline: _baseline, ...domainsOnly } = registry;
            console.log(JSON.stringify({ ...domainsOnly, domains: registry.domains ?? {} }, null, 2));
          } else console.log(JSON.stringify({ ...registry, domains: registry.domains ?? {} }, null, 2));
          return;
        }
        if (kind !== "domain") {
          // Scan every registered repo concurrently so ordering by real recency
          // does not cost a visible stall on a registry this size.
          const activity = await computeRepoActivityBatch(
            Object.values(registry.projects).map((project) => project.repo_path),
          );
          console.log(formatProjectList(registry, activity));
        }
        if (kind !== "project") console.log(formatDomainList(registry));
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        if (options.json) console.log(JSON.stringify({ ok: false, error }, null, 2));
        else console.error(`${xmark} list failed: ${error}`);
        process.exit(1);
      }
    });

  parent
    .command(legacy ? "show" : "info")
    .argument("[project-id]", "Canonical project ID (defaults to the current repository)")
    .description("Read the authoritative project manifest and its registry status")
    .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
    .option("--json", "Output machine-parseable JSON")
    .action((projectId: string | undefined, options) => {
      try {
        const info = readProjectInfo({ projectId, registryPath: options.registry });
        if (options.json) console.log(JSON.stringify(info, null, 2));
        else {
          console.log("");
          console.log(`  ${heading(String(info.manifest.project_name ?? info.project_id))} ${dim(`(${info.project_id})`)}${info.kind === "domain" ? ` ${dim("domain")}` : ""}`);
          console.log(`  ${dim(info.repo_path)}`);
          if (info.manifest.project_description) console.log(`  ${info.manifest.project_description}`);
          console.log(`  ${dim("kind")} ${info.kind}`);
          if (info.domain) {
            console.log(`  ${dim("specialist")} ${info.domain.specialist ?? dim("none hired yet")}`);
            console.log(`  ${dim("projects")} ${info.domain.projects.length ? info.domain.projects.map((id) => info.domain!.dangling.includes(id) ? `${id} (dangling)` : id).join(", ") : dim("(none)")}`);
          }
          if (info.domains) console.log(`  ${dim("domains")} ${info.domains.length ? info.domains.join(", ") : dim("(none)")}`);
          console.log(`  ${dim("registry")} ${info.registry.status}`);
          if (info.registry.message) console.log(`  ${info.registry.message}`);
          console.log("");
        }
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        if (options.json) console.log(JSON.stringify({ ok: false, error }, null, 2));
        else console.error(`${xmark} info failed: ${error}`);
        process.exitCode = 1;
      }
    });

  parent
    .command("remove")
    .alias("rm")
    .argument("[project-id]", "Canonical project ID (defaults to the current repository)")
    .description("Remove a project from the pjangler registry (the repo and its board are left alone)")
    .option("--apply", "Write the removal (default is a dry run)")
    .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
    .option("--json", "Output machine-parseable JSON")
    .action((slug: string | undefined, options) => {
      try {
        const target = (slug ?? resolveProject(process.cwd()).slug).trim().toLowerCase();
        const result = removeProjectRecord({ slug: target, apply: Boolean(options.apply), registryPath: options.registry });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        const provider = result.removed.ticket_provider;
        const binding = provider.board_id
          ? `${provider.type}/${provider.workspace ?? ""}/${provider.identifier ?? ""} ${dim(provider.board_id)}`
          : dim("no board");
        console.log("");
        console.log(`  ${result.apply ? green(glyph.pass) : yellow(glyph.warn)} ${bold(result.apply ? "Removed" : "Would remove")}  ${dim(glyph.dot)}  ${cyan(result.slug)} ${dim(`(${result.removed.name})`)}`);
        console.log(`  ${dim("registry".padEnd(8))} ${dim(result.registryPath)}`);
        console.log(`  ${dim("repo".padEnd(8))} ${dim(result.removed.repo_path)} ${dim("(left on disk)")}`);
        console.log(`  ${dim("board".padEnd(8))} ${binding} ${dim("(left with the provider)")}`);
        if (!result.apply) console.log(`  ${dim("dry run — re-run with --apply to write")}`);
        console.log("");
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (options.json) console.log(JSON.stringify({ ok: false, error: message }, null, 2));
        else console.error(`${xmark} project remove failed: ${message}`);
        process.exit(1);
      }
    });

  parent
    .command("link")
    .argument("<project-or-board-id>", "Project ID, or board UUID when using the current repository")
    .argument("[board-id]", "Provider board UUID when a project ID is supplied")
    .description("Bind the project to an existing board, reading its identity back from the provider")
    .option("--apply", "Write the binding (default is a dry run)")
    .option("--workspace <name>", "Workspace to look the board up in (default: the record's workspace)")
    .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
    .option("--json", "Output machine-parseable JSON")
    .action(async (projectOrBoardId: string, explicitBoardId: string | undefined, options) => {
      try {
        const slug = (explicitBoardId ? projectOrBoardId : resolveProject(process.cwd()).slug).trim().toLowerCase();
        const boardId = explicitBoardId ?? projectOrBoardId;
        const result = await linkProjectBoard({
          slug,
          boardId,
          apply: Boolean(options.apply),
          workspace: options.workspace,
          registryPath: options.registry,
        });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log("");
        console.log(`  ${result.apply ? green(glyph.pass) : yellow(glyph.warn)} ${bold(result.apply ? "Linked" : "Would link")}  ${dim(glyph.dot)}  ${cyan(slug)} ${dim(glyph.pointer)} ${cyan(result.boardId)}${result.boardName ? dim(` (${result.boardName})`) : ""}`);
        console.log(`  ${dim("provider".padEnd(18))} ${result.provider}${result.workspace ? dim(`/${result.workspace}`) : ""}`);
        console.log(`  ${dim("identifier".padEnd(18))} ${cyan(result.identifier || dim("(none)"))}${result.before.identifier && result.before.identifier !== result.identifier ? dim(`  was ${result.before.identifier}`) : ""}`);
        // The two provenance halves are separate facts and are printed as such:
        // any provider can confirm a board exists; only Plane assigns
        // the key, so Trello's stays a proposal by contract, not by failure.
        console.log(`  ${dim("identifier_source".padEnd(18))} ${result.identifierSource}${result.identifierSource === "proposed" ? dim(`  (${result.provider} assigns no key)`) : ""}`);
        console.log(`  ${dim("board_confirmed_at".padEnd(18))} ${result.boardConfirmedAt}`);
        console.log(`  ${dim("state".padEnd(18))} ${result.state === "linked" ? green(result.state) : yellow(result.state)}${result.before.state !== result.state ? dim(`  was ${result.before.state}`) : ""}`);
        if (result.manifestPath) console.log(`  ${dim("manifest".padEnd(18))} ${dim(result.manifestPath)}${result.apply ? "" : dim(" (would be updated)")}`);
        if (!result.apply) console.log(`  ${dim("dry run — re-run with --apply to write")}`);
        console.log("");
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (options.json) console.log(JSON.stringify({ ok: false, error: message }, null, 2));
        else console.error(`${xmark} project link failed: ${message}`);
        process.exit(1);
      }
    });

  parent
    .command("rename")
    .argument("<old-id>", "Current project ID")
    .argument("<new-id>", "New project ID; also becomes the board identifier, upper-cased (1-12 lowercase letters/digits)")
    .description("Rename a project: one key becomes the project ID and the board identifier, across registry, manifest and provider")
    .option("--apply", "Write the rename (default is a dry run)")
    .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
    .option("--json", "Output machine-parseable JSON")
    .action(async (oldId: string, newId: string, options) => {
      try {
        const result = await renameProject({
          oldId,
          newId,
          apply: Boolean(options.apply),
          registryPath: options.registry,
        });
        if (options.json) console.log(JSON.stringify(result, null, 2));
        else console.log(formatRenameResult(result));
        if (!result.ok) process.exit(1);
      } catch (err) {
        const code = err instanceof RenameError ? err.code : "error";
        const text = err instanceof Error ? err.message : String(err);
        if (options.json) console.log(JSON.stringify({ ok: false, error: text, code }, null, 2));
        else console.error(`${xmark} project rename failed: [${code}] ${text}`);
        process.exit(1);
      }
    });

  parent
    .command("rebind")
    .argument("[project-or-board]", "Project ID; with no second argument and no --create, the new board's UUID")
    .argument("[board-id]", "UUID of the board to move the project to")
    .description("Move a project to another Plane board, and every copy of the binding with it")
    .option("--create <name-and-key...>", "Create the board instead: its name, then its key")
    .option("--workspace <name>", "Plane workspace of the new board (default: the project's current one)")
    .option("--apply", "Write the move (default is a dry run)")
    .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
    .option("--json", "Output machine-parseable JSON")
    .action(async (first: string | undefined, second: string | undefined, options) => {
      try {
        const create: string[] | undefined = options.create;
        if (create && create.length !== 2) throw new RebindError("bad_usage", `--create takes the board's name and its key, got ${create.length} value(s); put the project before --create`);
        if (create && second) throw new RebindError("bad_usage", "name an existing board or --create one, not both");
        const boardId = create ? undefined : second ?? first;
        // One argument names the board; the project is then the one you stand in.
        let project = create || second ? first : undefined;
        if (!project) {
          if (!create && !boardId) throw new RebindError("bad_usage", "name the new board: an existing board's UUID, or --create <name> <KEY>");
          try {
            project = resolveProject(process.cwd()).slug;
          } catch {
            throw new RebindError("unknown_project", "not inside a pjangler project: pass the project ID first");
          }
        }
        const result = await rebindProject({
          project,
          boardId,
          ...(create ? { create: { name: create[0]!, identifier: create[1]! } } : {}),
          workspace: options.workspace,
          apply: Boolean(options.apply),
          registryPath: options.registry,
        });
        if (options.json) console.log(JSON.stringify(result, null, 2));
        else console.log(formatRebindResult(result));
        if (!result.ok) process.exit(1);
      } catch (err) {
        const code = err instanceof RebindError ? err.code : "error";
        const text = err instanceof Error ? err.message : String(err);
        if (options.json) console.log(JSON.stringify({ ok: false, error: text, code }, null, 2));
        else console.error(`${xmark} project rebind failed: [${code}] ${text}`);
        process.exit(1);
      }
    });

  parent
    .command("identity")
    .argument("[project-id]", "Canonical project ID (defaults to the current repository)")
    .description("Read board identifiers back from the provider and repair the registries")
    .option("--all", "Reconcile every agent in the Hermes fleet registry")
    .option("--apply", "Write the repairs (default is a dry-run diff)")
    .option("--json", "Output machine-parseable JSON")
    .option("--hermes-registry <path>", "Hermes agents registry override (default: ~/.hermes/agents-registry.yaml)")
    .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
    .action(async (slug: string | undefined, options) => {
      try {
        // No argument means "this project" — the same implicit resolution `pj board`
        // and `pj describe` use. Only when cwd is not inside a project does the
        // operator have to say which one they meant.
        let target = slug?.trim().toLowerCase();
        if (!target && !options.all) {
          try {
            target = resolveProject(process.cwd()).slug;
          } catch {
            throw new Error(
              "not inside a pjangler project — pass a project ID or --all",
            );
          }
        }
        const report = await reconcileProjectIdentity({
          target,
          all: Boolean(options.all),
          apply: Boolean(options.apply),
          hermesRegistryPath: options.hermesRegistry,
          registryPath: options.registry,
        });
        console.log(options.json ? JSON.stringify(report, null, 2) : formatIdentityReport(report));
        process.exit(report.ok ? 0 : 1);
      } catch (err) {
        console.error(`${xmark} project identity failed:`, err instanceof Error ? err.message : err);
        process.exit(1);
      }
    });

  parent
    .command("doctor")
    .argument("[project-id]", "Canonical project ID (defaults to the current repository)")
    .description("Validate the current project manifest and its registry entry")
    .option("--all", "Validate every registered project")
    .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
    .option("--json", "Output machine-parseable JSON")
    .action((slug: string | undefined, options) => {
      try {
        if (slug && options.all) throw new Error("Pass a project ID or --all, not both");
        const report = options.all
          ? doctorProjectRegistry(options.registry ?? projectRegistryPath())
          : doctorCurrentProject({ projectId: slug, registryPath: options.registry });
        if (options.json) {
          console.log(JSON.stringify(report, null, 2));
        } else if (!report.issues.length) {
          console.log("");
          console.log(`  ${green(glyph.pass)} ${bold("Project registry OK")}  ${dim(glyph.dot)}  ${dim(report.registryPath)}`);
          console.log("");
        } else {
          console.log("");
          // Warnings alone (ok: true, exit 0) are not a failure: a registered domain whose
          // specialist is not hired yet is a warning, so the header must not read as an error.
          const header = report.ok
            ? `${yellow(glyph.warn)} ${bold("Project registry warnings")}`
            : `${red(glyph.fail)} ${bold("Project registry issues")}`;
          console.log(`  ${header}  ${dim(glyph.dot)}  ${dim(report.registryPath)}`);
          console.log("");
          for (const issue of report.issues) {
            const mark = issue.level === "error" ? red(glyph.fail) : yellow(glyph.warn);
            console.log(`  ${mark}  ${bold(issue.slug ?? "registry")}  ${issue.message}`);
          }
          console.log("");
        }
        process.exit(report.ok ? 0 : 1);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        if (options.json) console.log(JSON.stringify({ ok: false, error }, null, 2));
        else console.error(`${xmark} doctor failed: ${error}`);
        process.exit(1);
      }
    });

}
registerProjectCommands(program);
registerProjectCommands(projectCmd, true);

// ============================================================================
// DOMAIN COMMANDS
//
// A repository is a registered PROJECT (a bound PM) or a registered DOMAIN (a
// bound portable specialist). Domains relate many-to-many to projects through
// the edges a domain declares in its own .project.json. Dry run unless --apply.
// ============================================================================

function reportDomainFailure(options: { json?: boolean }, label: string, err: unknown): never {
  const code = err instanceof DomainError ? err.code : "error";
  const text = err instanceof Error ? err.message : String(err);
  if (options.json) console.log(JSON.stringify({ ok: false, error: text, code }, null, 2));
  else console.error(`${xmark} ${label} failed: [${code}] ${text}`);
  process.exit(1);
}

const collect = (value: string, previous: string[] = []) => [...previous, value];

const domainCmd = program
  .command("domain")
  .description("Registered domains: a repo bound to a portable specialist, related many-to-many to projects");

domainCmd
  .command("list")
  .description("List registered domains")
  .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
  .option("--json", "Output machine-parseable JSON")
  .action((options) => {
    try {
      const registry = loadProjectRegistry(options.registry ?? projectRegistryPath());
      if (options.json) {
        const domains = Object.keys(registry.domains ?? {}).sort().map((id) => registry.domains![id]!);
        console.log(JSON.stringify({ ok: true, count: domains.length, domains }, null, 2));
      } else console.log(formatDomainList(registry));
    } catch (err) { reportDomainFailure(options, "domain list", err); }
  });

domainCmd
  .command("show")
  .argument("<domain-id>", "Registered domain id")
  .description("Show a domain: its specialist, declared project edges and the reverse edges")
  .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
  .option("--json", "Output machine-parseable JSON")
  .action((id: string, options) => {
    try {
      const view = showDomain(loadProjectRegistry(options.registry ?? projectRegistryPath()), id);
      console.log(options.json ? JSON.stringify(view, null, 2) : formatDomainShow(view));
    } catch (err) { reportDomainFailure(options, "domain show", err); }
  });

for (const action of ["link", "unlink"] as const) {
  const link = action === "link";
  domainCmd
    .command(action)
    .argument("<domain-id>", "Registered domain id")
    .argument("<project-id...>", "Project ids")
    .description(link ? "Declare that a domain serves projects (edits the domain's .project.json, then reindexes)" : "Remove a domain's declared edges to projects (edits the domain's .project.json, then reindexes)")
    .option("--apply", `Write the change (default is a dry run)`)
    .option("--allow-dangling", link ? "Record an edge to a project that is not registered yet" : "Accepted for symmetry; unlink never needs it")
    .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
    .option("--json", "Output machine-parseable JSON")
    .action(async (domainId: string, projectIds: string[], options) => {
      try {
        const result = await editDomainEdges({ action, domain: domainId, projects: projectIds, apply: Boolean(options.apply), allowDangling: Boolean(options.allowDangling), registryPath: options.registry });
        console.log(options.json ? JSON.stringify(result, null, 2) : formatDomainEdgeResult(result));
      } catch (err) { reportDomainFailure(options, `domain ${action}`, err); }
    });
}

domainCmd
  .command("init")
  .argument("[dir]", "Existing directory or repo to register as a domain (default: current directory)")
  .description("Register a directory as a domain: write a minimal .project.json (kind: domain) and index it. No board, no PM, no scaffold")
  .option("--id <id>", "Domain id; shares the project_id namespace (required unless the directory already holds a domain manifest)")
  .option("--name <name>", "Display name")
  .option("--specialist <id|none>", "Flume portable-specialist id (~/.agents/workforce/<id>), or none until one is hired")
  .option("--about <text>", "One paragraph on what the domain covers; classifiers read it")
  .option("--description <text>", "project_description (default: the about text)")
  .option("--alias <phrase>", "Short hint phrase (repeatable)", collect)
  .option("--project <project-id>", "Declare an edge to a project (repeatable)", collect)
  .option("--allow-dangling", "Record edges to projects that are not registered yet")
  .option("--apply", "Write the manifest and index it (default is a dry run)")
  .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
  .option("--json", "Output machine-parseable JSON")
  .action(async (dir: string | undefined, options) => {
    try {
      const result = await initDomain({
        dir, id: options.id, name: options.name, specialist: options.specialist, about: options.about, description: options.description,
        aliases: options.alias, projects: options.project, allowDangling: Boolean(options.allowDangling), apply: Boolean(options.apply), registryPath: options.registry,
      });
      console.log(options.json ? JSON.stringify(result, null, 2) : formatDomainInit(result));
    } catch (err) { reportDomainFailure(options, "domain init", err); }
  });

program
  .command("import")
  .argument("<source>", "Local checkout, github.com/owner/repo or Git URL")
  .description("Adopt a repository as a submodule and enroll its canonical project path")
  .option("--name <name>", "Destination directory and submodule name (default: repository basename)")
  .option("--dry-run", "Explain the adoption without moving or enrolling files")
  .option("--registry <url>", "Project registry service URL")
  .option("--bindings-home <path>", "Home containing executable/service bindings (default: current user's home)")
  .option("--json", "Output machine-parseable JSON")
  .action(async (source: string, options) => {
    const { result } = await new ImportProject({ targetDir: process.cwd(), dryRun: Boolean(options.dryRun) }, { source, name: options.name, registry: options.registry, bindingsHome: options.bindingsHome }).invoke();
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`Import ${result.status}: ${result.plan?.target ?? source}`);
      for (const change of result.plan?.changes ?? []) console.log(`  ${change}`);
      if (result.error) console.error(result.error);
      if (result.recovery) { console.error(result.recovery.receipt ? `Recovery receipt: ${result.recovery.receipt}` : `Recovery for ${result.recovery.checkout}:`); for (const instruction of result.recovery.instructions) console.error(instruction); }
    }
    if (!result.ok) process.exitCode = 1;
  });

/** A registered project's or domain's repo path, by its one id namespace. */
function repoPathForId(registry: ReturnType<typeof loadProjectRegistry>, id: string): string {
  const key = id.trim().toLowerCase();
  if (registry.domains && Object.hasOwn(registry.domains, key) && !Object.hasOwn(registry.projects, key)) return getDomain(registry, key).repo_path;
  return getProject(registry, id).repo_path;
}

// The board claims of the registry, for a reader in a container that must not see the rest of it (PJAN-243).
const routingCmd = program
  .command("routing")
  .description("The board claims of the project registry (which project claims which Plane board), without the rest of it");

routingCmd
  .command("show")
  .description("Print the board claims of every enrolled project (contracts/board-routing.schema.json); read-only")
  .option("--registry <url>", `Registry service URL (default: ${projectRegistryPath()})`)
  .action(async (options) => {
    try { await writeStdout(`${JSON.stringify(await readBoardRouting(options.registry), null, 2)}\n`); }
    catch (error) { console.error((error as Error).message); await exitAfterFlush(1); }
  });

routingCmd
  .command("serve")
  .description(`Serve the claims at GET ${BOARD_ROUTING_PATH} to callers whose bearer token matches ${BOARD_ROUTING_TOKENS_ENV} (one or two SHA-256 digests, never the token)`)
  .option("--registry <url>", `Registry service URL (default: ${projectRegistryPath()})`)
  .option("--host <host>", "Listen host (default: 127.0.0.1)")
  .option("--port <port>", `Listen port (default: ${BOARD_ROUTING_PORT})`, (value: string) => Number(value))
  .action(async (options) => {
    try {
      const digests = boardRoutingTokenDigests(process.env[BOARD_ROUTING_TOKENS_ENV]);
      const { server, url } = await startBoardRoutingServer({ registry: options.registry, digests, host: options.host, port: options.port });
      await writeStdout(`${JSON.stringify({ event: "listening", url })}\n`);
      const stop = () => { server.close(() => process.exit(0)); server.closeAllConnections(); };
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
    } catch (error) {
      console.error((error as Error).message);
      await exitAfterFlush(1);
    }
  });

program
  .command("reindex")
  .argument("[project-id]", "Canonical project ID (defaults to the current repository)")
  .description("Refresh the project index from authoritative manifests")
  .option("--all", "Refresh every manifest already known to the registry")
  .option("--receipt <path>", "Rebuild discovery from a migration receipt")
  .option("--registry <location>", `Registry service URL (default: ${projectRegistryPath()})`)
  .option("--json", "Output machine-parseable JSON")
  .action((projectId: string | undefined, options) => {
    try {
      if (Number(Boolean(projectId)) + Number(Boolean(options.all)) + Number(Boolean(options.receipt)) > 1) {
        throw new Error("Choose a project ID, --all or --receipt");
      }
      const location = resolveRegistryLocation(options.registry);
      let result: Record<string, unknown>;
      if (options.receipt) result = registryRequest(location, "POST", "/v1/rebuild", { receipt_path: resolve(options.receipt) });
      else if (options.all) result = registryRequest(location, "POST", "/v1/reindex", {});
      else {
        const repo = projectId
          ? repoPathForId(loadProjectRegistry(location), projectId)
          : resolveProject(process.cwd()).root;
        result = registryRequest(location, "POST", "/v1/index", { manifest_path: join(repo, ".project.json") });
      }
      const statuses = result.__registry_status as Record<string, { status: string }> | undefined;
      const stale = Object.entries(statuses ?? {}).filter(([, item]) => item.status !== "ok");
      if (options.json) console.log(JSON.stringify(result, null, 2));
      else console.log(stale.length ? `Registry refreshed; ${stale.length} manifest(s) unavailable or invalid. Run pj doctor --all.` : "Project registry index refreshed.");
      if (stale.length) process.exitCode = 1;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      if (options.json) console.log(JSON.stringify({ ok: false, error }, null, 2));
      else console.error(`${xmark} reindex failed: ${error}`);
      process.exitCode = 1;
    }
  });


// ============================================================================
// RECIPE COMMANDS
// ============================================================================

const recipeCmd = program
  .command("recipe")
  .description("Manage pjangler recipes");

recipeCmd
  .command("list")
  .description("List all available recipes")
  .action(() => {
    console.log("");
    console.log(`  ${heading("Recipes")}`);
    console.log("");
    for (const [name, info] of Object.entries(RECIPE_REGISTRY)) {
      console.log(`  ${cyan(bold(name))}`);
      console.log(`     ${dim(info.description)}`);
      console.log(`     ${dim("commands")}  ${info.commands.map((command) => cyan(command)).join(dim(", "))}`);
      console.log("");
    }
    console.log(`  ${dim("Usage")}`);
    console.log(`     ${dim(glyph.pointer)} ${dim("pj recipe run <name>")}`);
    console.log(`     ${dim(glyph.pointer)} ${dim("pj recipe describe <name>")}`);
    console.log("");
  });

recipeCmd
  .command("describe")
  .argument("<name>", "Recipe name")
  .description("Show detailed information about a recipe")
  .action((name: string) => {
    const info = getRecipeInfo(name);

    if (!info) {
      console.error(`${xmark} Recipe not found: ${bold(name)}`);
      console.error(`  ${dim("Available:")} ${getRecipeNames().map((available) => cyan(available)).join(dim(", "))}`);
      process.exit(1);
    }

    console.log("");
    console.log(`  ${heading(info.name)}`);
    console.log(`  ${dim(info.description)}`);
    console.log("");
    console.log(`  ${bold("Commands")}`);
    for (const command of info.commands) console.log(`     ${cyan(glyph.bullet)} ${command}`);
    console.log("");
    console.log(`  ${dim("Usage")}`);
    console.log(`     ${dim(glyph.pointer)} ${dim(`pj recipe run ${name}`)}`);
    console.log(`     ${dim(glyph.pointer)} ${dim(`pj add ${name}`)}`);
    console.log("");
  });

recipeCmd
  .command("run")
  .argument("<name>", "Recipe name")
  .description("Execute a specific recipe")
  .option("--dry-run", "Preview changes without writing files")
  .option("--json", "Print the structured recipe result, including optional extensions")
  .option("-f, --force", "Overwrite existing files")
  .action(async (name: string, options) => {
    await runRecipeSubsystem(name, options);
  });

// ============================================================================
// COMMAND COMMANDS
// ============================================================================

const commandCmd = program
  .command("command")
  .alias("cmd")
  .description("Manage pjangler commands");

commandCmd
  .command("list")
  .description("List all available commands")
  .option("-g, --group", "Group commands by category")
  .action((options) => {
    console.log("");
    if (options.group) {
      console.log(`  ${heading("Commands by category")}`);
      for (const [group, commands] of Object.entries(getCommandsByGroup())) {
        const width = commands.reduce((max, command) => Math.max(max, command.name.length), 0);
        console.log("");
        console.log(`  ${bold(group.toUpperCase())}`);
        for (const command of commands) {
          console.log(`     ${cyan(command.name.padEnd(width))}  ${dim(command.description)}`);
        }
      }
      console.log("");
    } else {
      const width = Object.keys(COMMAND_REGISTRY).reduce((max, name) => Math.max(max, name.length), 0);
      console.log(`  ${heading("Commands")}`);
      console.log("");
      for (const [name, info] of Object.entries(COMMAND_REGISTRY)) {
        console.log(`  ${cyan(name.padEnd(width))}  ${dim(info.description)}`);
      }
      console.log("");
    }

    console.log(`  ${dim("Usage")}`);
    console.log(`     ${dim(glyph.pointer)} ${dim("pj command list --group")}     ${dim("# group by category")}`);
    console.log(`     ${dim(glyph.pointer)} ${dim("pj command describe <name>")}  ${dim("# command details")}`);
    console.log("");
  });

commandCmd
  .command("describe")
  .argument("<name>", "Command name")
  .description("Show detailed information about a command")
  .action((name: string) => {
    const info = getCommandInfo(name);

    if (!info) {
      console.error(`${xmark} Command not found: ${bold(name)}`);
      console.error(`  ${dim("Available:")} ${getCommandNames().map((available) => cyan(available)).join(dim(", "))}`);
      process.exit(1);
    }

    const usedIn = Object.entries(RECIPE_REGISTRY)
      .filter(([, recipeInfo]) => recipeInfo.commands.includes(name))
      .map(([recipeName]) => recipeName);

    console.log("");
    console.log(`  ${heading(info.name)}`);
    console.log(`  ${dim(info.description)}`);
    console.log("");
    console.log(`  ${dim("group".padEnd(7))} ${cyan(info.group)}`);
    console.log(`  ${dim("recipes".padEnd(7))} ${usedIn.length ? usedIn.map((recipeName) => cyan(recipeName)).join(dim(", ")) : dim("(none)")}`);
    console.log("");
    console.log(`  ${dim("Part of recipe execution (not run directly).")}`);
    console.log("");
  });

commandCmd
  .command("create")
  .argument("<name>", "Command name")
  .argument("<prompt>", "Description of what the command should do")
  .description("Create a new command from template (placeholder for STORY-005)")
  .option("-t, --template <type>", "Template type (toml, json, yaml, dockerfile)")
  .option("-m, --model <model>", "LLM model to use (OpenRouter)")
  .action((name: string, prompt: string, options) => {
    console.log("");
    console.log(`  ${yellow(glyph.warn)} ${bold("Command generation coming in STORY-005")}`);
    console.log("");
    console.log(`  ${dim("Planned")}`);
    console.log(`     ${cyan(glyph.bullet)} Generate ${bold(name)} from prompt: ${dim(`"${prompt}"`)}`);
    if (options.template) console.log(`     ${cyan(glyph.bullet)} Template type: ${cyan(options.template)}`);
    if (options.model) console.log(`     ${cyan(glyph.bullet)} LLM model: ${cyan(options.model)}`);
    console.log("");
    console.log(`  ${dim("For now, manually create commands in src/commands/")}`);
    console.log("");
  });

// ============================================================================
// AUDIT COMMAND
// ============================================================================

program
  .command("audit")
  .argument("[repo]", "Path to repo to audit (default: cwd)")
  .description("Deterministic parity audit against 33god project standard")
  .option("--profile <profile>", "Audit profile, e.g. momo-lifecycle-plane (opt-in; does not affect default audit)")
  .option("--rules <ids>", "Comma-separated rule ids; report only these (an unknown id is an error, never an empty pass)")
  .option("--live", "Run credentialed live checks for supported profiles (only affects supported profiles such as momo-lifecycle-plane)")
  .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
  .option("--json", "Output machine-parseable JSON")
  // Async, and every write is FLUSHED before the exit that follows it.
  //
  // `console.log(...)` + `process.exit(n)` is the truncation defect this epic
  // exists to stop reproducing: on Linux `process.stdout` is asynchronous for a
  // pipe, so the exit discards whatever is still queued -- and still exits 0.
  // Measured on this runtime: a 200 000-character document reached a file
  // complete and a pipe at 131 072 bytes.
  //
  // It matters MORE here than anywhere else in this file, because
  // `pjangler fleet status --live` parses this command's stdout. A truncated
  // audit report is no longer a latent bug in one command; it is a wrong answer
  // about the whole fleet. `process.exit` is KEPT -- the audit's nonzero exit on
  // a drifted repo is a documented part of its contract -- it just flushes first.
  .action(async (repo: string | undefined, options) => {
    // BEFORE the first write, and persistent. `writeStdout` removes its own
    // error listener when it settles, so an EPIPE that arrives after that --
    // which is what `| head -c 10` produces against a multi-megabyte report --
    // reached the process as an unhandled 'error' event and a stack trace.
    // Measured 5/5 before this line; `process.exit` used to hide it by racing.
    guardBrokenPipe();
    try {
      const profile = options.profile as string | undefined;
      const live = (options.live as boolean | undefined) ?? false;
      if (profile === "momo-lifecycle-plane") {
        const report = await runMomoReadinessAudit(repo, live);
        if (options.json) {
          await writeStdout(`${JSON.stringify(report, null, 2)}\n`);
        } else {
          await writeStdout(`${formatMomoReadinessReport(report)}\n`);
        }
        await exitAfterFlush(report.ready ? 0 : 1);
      }
      if (profile) {
        console.error(`${xmark} Unknown audit profile: ${bold(profile)}`);
        await exitAfterFlush(1);
      }
      const ruleIds = String(options.rules ?? "").split(",").map((id: string) => id.trim()).filter(Boolean);
      const report = await runAudit(repo, options.registry as string | undefined, ruleIds);
      if (options.json) {
        await writeStdout(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        await writeStdout(`${formatAuditReport(report)}\n`);
      }
      await exitAfterFlush(report.ok ? 0 : 1);
    } catch (err) {
      console.error(`${xmark} audit failed:`, err);
      await exitAfterFlush(1);
    }
  });

// ============================================================================
// MIGRATE COMMAND
// ============================================================================

program
  .command("migrate")
  .argument("[rule-id]", "Rule ID to migrate (omit to open interactive rule selector)")
  .argument("[repo]", "Path to repo (default: cwd)")
  .description("Idempotent migration recipe for a parity rule (or open the rule selector)")
  .option("--all", "Apply every migration recipe in order")
  .option("--rules <ids>", "Comma-separated rule ids to migrate (instead of a positional rule id)")
  .option("--dry-run", "Preview changes without writing files")
  .option(
    "--accept-registry-matches",
    "Retired: refuses and names the reviewed path instead (pj skills migrate --project <repo> [--apply])"
  )
  .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
  .option("--json", "Output machine-parseable JSON")
  .action(async (ruleId: string | undefined, repo: string | undefined, options) => {
    const knownRules = getParityRuleIds();
    // One refusal shape for every way migrate stops without a report (PJAN-146, PJAN-237): with --json a
    // {ok:false,error[,hint][,validRuleIds]} envelope on stdout (as PJAN-114 always did), otherwise the
    // message on stderr with the hint and valid ids beneath it. The guards refuse before anything is
    // read or written.
    const refuse = (message: string, opts: { hint?: string; validIds?: boolean } = {}): never => {
      if (options.json) {
        console.log(JSON.stringify({
          ok: false,
          error: message,
          ...(opts.hint ? { hint: opts.hint } : {}),
          ...(opts.validIds ? { validRuleIds: knownRules } : {}),
        }, null, 2));
      } else {
        console.error(`${xmark} ${message}`);
        if (opts.hint) console.error(`  ${dim(opts.hint)}`);
        if (opts.validIds) console.error(`  ${dim("Valid rule ids:")} ${knownRules.map((id) => cyan(id)).join(dim(", "))}`);
      }
      process.exit(1);
    };
    try {
      const all = options.all ?? false;
      const dryRun = options.dryRun ?? false;
      const acceptRegistryMatches = options.acceptRegistryMatches ?? false;
      const registryOverride = options.registry as string | undefined;
      const hasRulesOption = options.rules !== undefined;
      const rawRules = hasRulesOption ? String(options.rules).split(",").map((id: string) => id.trim()) : [];
      const selectedRules = [...new Set(rawRules)];

      if (hasRulesOption && rawRules.some((id: string) => !id)) {
        refuse("--rules requires a non-empty comma-separated list of rule ids");
      }
      // An empty positional is never a rule id or a repo: resolve("") is the cwd, so `pj migrate "" repo`
      // would otherwise validate one directory and migrate another.
      if (ruleId === "" || repo === "") {
        // With --rules or --all the first positional is the repo, not a rule id.
        const emptyIsRule = ruleId === "" && !hasRulesOption && !all;
        refuse(`empty ${emptyIsRule ? "rule id" : "repo path"} argument`, {
          hint: emptyIsRule ? "give a rule id (or use --rules / --all)" : "give a repo path, or omit it to use the current directory",
          validIds: emptyIsRule,
        });
      }
      if (ruleId && repo && knownRules.includes(repo) && knownRules.includes(ruleId)) {
        refuse(`unexpected positional: ${repo}; did you mean --rules ${ruleId},${repo}?`);
      }
      if (hasRulesOption && (all || repo || (ruleId && knownRules.includes(ruleId)))) {
        refuse("--rules accepts only one optional repo path and cannot be combined with --all or a positional rule id",
          { hint: "a directory named like a rule id is given as ./<name>" });
      }
      if (all && ruleId && repo) {
        refuse(`unexpected positional: ${repo}; --all accepts only one optional repo path`);
      }
      const unknownRules = selectedRules.filter((id: string) => !knownRules.includes(id));
      if (unknownRules.length) {
        refuse(`Unknown parity rule id(s): ${unknownRules.join(", ")}`, { validIds: true });
      }
      // Any positional read as a rule-id must be a KNOWN rule id, before any
      // picker or audit runs (PJAN-114). `pj migrate <typo>` with no repo used
      // to fall through to the picker branch with the typo as targetRepo and
      // audit a directory named after it. It runs before the target check, so a
      // typo is reported as the typo even when the repo is also wrong.
      if (!hasRulesOption && !all && ruleId && !knownRules.includes(ruleId)) {
        refuse(`Unknown parity rule: ${ruleId}`, { validIds: true });
      }

      // With --rules or --all the one positional is the repo; otherwise the first positional is the rule
      // id and the second is the repo (default cwd). The repo must already exist: migrate never creates one.
      const target = selectedRules.length || all ? ruleId : repo;
      const targetPath = resolve(target ?? process.cwd());
      if (!existsSync(targetPath) || !statSync(targetPath).isDirectory()) {
        const suggest = all && target && knownRules.includes(target) ? `; did you mean --rules ${target}?` : "";
        refuse(`Target repo must be an existing directory: ${targetPath}${suggest}`);
      }

      if (selectedRules.length) {
        const report = await runMigrationForRules(selectedRules, target, dryRun, acceptRegistryMatches, registryOverride);
        printMigrationReport(report, options.json);
        process.exit(report.ok ? 0 : 1);
      }

      if (all) {
        // When --all is used, any positional argument is the repo path, not a rule-id.
        let actualRepo = repo;
        if (ruleId && !actualRepo) {
          actualRepo = ruleId;
        }
        const report = await runMigration(undefined, actualRepo, dryRun, true, acceptRegistryMatches, registryOverride);
        printMigrationReport(report, options.json);
        process.exit(report.ok ? 0 : 1);
      }

      // Explicit rule-id + repo.
      if (ruleId && repo) {
        const report = await runMigration(ruleId, repo, dryRun, false, acceptRegistryMatches, registryOverride);
        printMigrationReport(report, options.json);
        process.exit(report.ok ? 0 : 1);
      }

      // Single (validated) rule-id applies to cwd.
      if (ruleId) {
        const report = await runMigration(ruleId, undefined, dryRun, false, acceptRegistryMatches, registryOverride);
        printMigrationReport(report, options.json);
        process.exit(report.ok ? 0 : 1);
      }

      // Non-interactive JSON mode cannot show the TUI.
      if (options.json) {
        refuse("JSON output requires a rule-id, --rules or --all", { validIds: true });
      }

      // Non-TTY environments cannot show the TUI.
      if (!process.stdin.isTTY) {
        refuse("Provide a rule-id, use --rules or --all, or run in an interactive terminal", { validIds: true });
      }

      // No positional reaches here (a rule id ran above, and a repo needs one), so the picker audits cwd.
      const targetRepo = undefined;
      const audit = await runAudit(targetRepo);
      const ruleIds = await promptForRuleIds(audit.rules);
      if (!ruleIds.length) {
        console.log(`  ${cyan(glyph.info)} ${dim("No rules selected; nothing to migrate.")}`);
        process.exit(0);
      }
      const report = await runMigrationForRules(ruleIds, targetRepo, dryRun, acceptRegistryMatches, registryOverride);
      printMigrationReport(report, false);
      process.exit(report.ok ? 0 : 1);
    } catch (err) {
      if (options.json) refuse(`migrate failed: ${err instanceof Error ? err.message : String(err)}`);
      console.error(`${xmark} migrate failed:`, err);
      process.exit(1);
    }
  });

// ============================================================================
// DESCRIBE COMMAND (Project description)
// ============================================================================

program
  .command("describe")
  .argument("[repo]", "Path to the repo to describe (default: cwd)")
  .description("Describe the current project (for AI context)")
  .option("--registry <location>", `Registry service URL or fixture path (default: ${projectRegistryPath()})`)
  .option("--json", "Output machine-parseable JSON")
  .option("-i, --interactive", "Tick off fixable findings and apply them")
  .action(async (repo: string | undefined, options) => {
    try {
      const description = await describeProject({ repoArg: repo, registryPath: options.registry });

      if (options.json) {
        if (options.interactive) {
          console.error(`${xmark} --interactive cannot be combined with --json`);
          process.exit(1);
        }
        console.log(JSON.stringify(description, null, 2));
        return;
      }

      console.log(formatProjectDescription(description));
      if (!options.interactive) return;

      // PJAN-82: the TTY refusal is a precondition of the MODE, so it is
      // checked before anything about this repo's content. It used to sit after
      // the "nothing fixable" early return, which meant `--interactive` piped
      // into anything exited 0 whenever the repo happened to be clean — the
      // guard only fired on repos that had work to do.
      // Follows `migrate`'s established precedent: refuse rather than guess.
      if (!process.stdin.isTTY) {
        console.error(`${xmark} --interactive needs a TTY; use \`pjangler migrate --all\` non-interactively`);
        process.exit(1);
      }

      // Interactive mode expands the collapsed "migrate --all" step back into
      // per-rule choices: the read-only report wants one line, but a checklist
      // is only worth showing if each finding can be ticked on its own.
      const fixable = description.subsystems
        .flatMap((subsystem) => subsystem.rules)
        .filter((rule) => (rule.status === "fail" || rule.status === "warn") && rule.fixable);

      if (!fixable.length) {
        console.log(`  ${green(glyph.pass)} ${dim("Nothing fixable to apply.")}`);
        return;
      }

      const result = await runChecklist({
        items: fixable.map((rule) => ({ id: rule.id, title: rule.id, detail: rule.summary })),
        title: "Select parity migrations to apply",
      });
      if (result.outcome === "cancel" || !result.selected.length) {
        console.log(`  ${dim("Nothing applied.")}`);
        return;
      }

      const report = await runMigrationForRules(result.selected, description.repo, false, false, options.registry as string | undefined);
      printMigrationReport(report, false);
      if (!report.ok) process.exit(1);
    } catch (err) {
      console.error(`${xmark} describe failed:`, err instanceof Error ? err.message : err);
      process.exit(1);
    }
  });

// ============================================================================
// SKILLS COMMAND (Skillex CLI passthrough: the skillex on PATH)
// ============================================================================

// passThroughOptions needs positional options on the parent, so pjangler's own
// program options (-V/--version, -h/--help) are recognized only BEFORE the
// subcommand: `pj skills --version` is skillex's version, not pjangler's.
// Enabled here, after every other command exists, so no earlier command
// inherits the setting.
registerGraveyardCli(program);

program.enablePositionalOptions();
registerSkillsCli(program, exitAfterFlush);
registerCrankCli(program);
registerDailyUpdateCli(program);

try {
  await program.parseAsync();
} catch (error) {
  // Help and version are SUCCESSES that Commander reports by throwing, and it
  // has already written the text. Checked first, before either JSON branch:
  // below them, `--help --json` printed the usage block and then a failure
  // envelope onto the same stdout and exited 2 -- two documents where the
  // contract promises one, and a failure code for a request that worked.
  if (error instanceof CommanderError
      && (error.code === "commander.helpDisplayed" || error.code === "commander.version")) {
    process.exitCode = error.exitCode;
  } else if (isNotebookJsonInvocation(commandArgs)) {
    const envelope = notebookParserFailureEnvelope(commandArgs);
    process.stdout.write(renderNotebookJson(envelope));
    process.exitCode = notebookEnvelopeExitCode(envelope);
  } else if (error instanceof CommanderError) {
    process.exitCode = error.exitCode;
  } else {
    throw error;
  }
}
