// `pj crank` — the control surface for crank v2 (PJAN-214): one crank per live interactive agent
// session, clocked by its own Candybar, enabled by the project's `.project.json` `crank` block
// (or the install default in $XDG_CONFIG_HOME/33god/crank.toml).
//
//   policy    enable | disable | interval | config | status       (pj writes, crank resolves)
//   sessions  sessions | attach | detach | reap | log | fire       (passed on to crank)
//   ledger    history | goals | flags | periods | stats            (passed on to crank)
//   views     tui | panes
//
// Session bindings, fires and the ledger belong to delorenj/crank: ./command is the door to it.
//
// The tab-keyed Redis switches (zcrank:tab:*) of PJAN-174/182 are retired: `enable` turns the
// project's legacy tab switch off so the old beat never double-drives a session. Their readers
// (./index) stay for the prompt segment and the legacy beat until those move over too.

import type { Command } from "commander";
import { resolveProject, BoardError } from "../project/boardQuery";
import { loadProjectRegistry, projectRegistryPath } from "../project/index";
import { bold, cyan, dim, green, red, yellow, glyph } from "../utils/style";
import { isInteractive, loadScreen, TuiUnavailableError } from "../tui/load";
import { formatPaneTable, inventoryPanes } from "./panes";
import {
  buildCrankContext,
  disableCrank,
  liveTabsWithOwners,
  projectAgentsFor,
  projectIdentity,
  projectNameFor,
  redis,
  storedTabKeys,
  storedTabRoots,
  type CrankContext,
  type CrankStore,
  type ProjectNames,
} from "./index";
import { CrankPolicyError, LEDGER_VIEWS, forwardCrank, recordPeriod, runCrank, type LedgerView } from "./command";
import {
  CRANK_INTERVAL_CHOICES,
  DEFAULT_GOAL_NOTE,
  GLOBAL_KEYS,
  PROJECT_KEYS,
  coerceValue,
  globalConfigPath,
  loadPolicy,
  readGlobalConfig,
  readProjectBlock,
  updateProjectBlock,
  writeGlobalConfig,
  type EffectiveCrankPolicy,
} from "./policy";
import { attachLiveProjectSessions, projectAt, type ProjectRef } from "./sessions";

type CrankScreens = typeof import("./tui");
const loadCrankScreens = () => loadScreen<CrankScreens>("./crank/tui.js", import.meta.url);

const xmark = `${red(glyph.fail)}`;

// ---------------------------------------------------------------------------
// Legacy tab resolution (kept: dist/prompt-refresh.js imports these two)
// ---------------------------------------------------------------------------

/** Everything needed to resolve a project onto a tab, or null off-project. Shared with dist/prompt-refresh.js. */
export function currentProjectNames(): { slug: string; names: ProjectNames; identity?: string } {
  const handle = resolveProject(process.cwd());
  let record: { name?: string; agents?: Record<string, { role?: string }> } | undefined;
  try {
    const registry = loadProjectRegistry(projectRegistryPath());
    record = registry.projects[handle.slug] as typeof record;
  } catch {
    // registry unavailable — the manifest is still a truthful answer
  }
  return {
    slug: handle.slug,
    names: {
      name: projectNameFor(handle, record?.name),
      agents: projectAgentsFor(handle, record?.agents),
    },
    // PJAN-201: where the project lives (its main worktree), independent of any tab name.
    identity: projectIdentity(handle.root),
  };
}

/** Resolve a project onto a tab against live tabs (with pane owners) and stored keys + roots. */
export function contextFor(
  project: { names: ProjectNames; identity?: string },
  store: CrankStore,
  opts: { memoMs?: number } = {},
): CrankContext {
  const keys = storedTabKeys(store);
  const roots = storedTabRoots(store, keys);
  return buildCrankContext(project.names, liveTabsWithOwners({ claimed: Object.values(roots), memoMs: opts.memoMs }), keys, { identity: project.identity, roots });
}

/** Turn this project's legacy zcrank:tab switch OFF so the old beat stops driving its tab. Best effort. */
function retireLegacyTab(): string | undefined {
  try {
    const store = redis();
    if (!store.ping()) return undefined;
    const ctx = contextFor(currentProjectNames(), store);
    const verdict = store.resolve({ keys: [ctx.resolution.tab] });
    if (!(verdict.on && verdict.decidedBy === "tab")) return undefined;
    disableCrank(store, ctx.resolution.tab, new Date(), ctx.identity);
    return ctx.resolution.tab;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function fail(error: unknown, what: string): never {
  if (error instanceof BoardError || error instanceof TuiUnavailableError || error instanceof CrankPolicyError) {
    console.error(`${xmark} ${error.message}`);
  } else {
    console.error(`${xmark} ${what} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  process.exit(1);
}

function sourceNote(source: string): string {
  return source === "project" ? ".project.json" : source === "global" ? "global crank.toml" : "built-in default";
}

function printPolicy(slug: string, policy: EffectiveCrankPolicy): void {
  console.log(`  ${bold("crank")} ${dim(glyph.dot)} ${cyan(slug)}  ${policy.enabled ? green("ON") : dim("OFF")} ${dim(`(${sourceNote(policy.enabledSource)})`)}`);
  console.log(`  ${dim("interval ")} ${policy.interval} ${dim(`(${sourceNote(policy.intervalSource)})`)}`);
  if (policy.prompt) console.log(`  ${dim("prompt   ")} ${policy.prompt} ${dim(`(${sourceNote(policy.promptSource ?? "default")})`)}`);
  console.log(`  ${dim("goal     ")} ${policy.goal ? `${policy.goal} ${dim(`(${sourceNote(policy.goalSource ?? "default")})`)}` : dim(DEFAULT_GOAL_NOTE)}`);
  for (const rule of policy.rules) console.log(`  ${dim("rule     ")} ${rule}`);
  console.log(`  ${dim(`zellij session ${policy.zellijSession} · globals ${policy.globalPath}`)}`);
}

/** Let crank answer: its output is pj's output, its exit code is pj's exit code. */
function forward(what: string, args: () => string[]): void {
  try {
    const code = forwardCrank(args());
    if (code) process.exit(code);
  } catch (error) {
    fail(error, `crank ${what}`);
  }
}

/** attach and detach. A session hook never fails, not even when crank is missing. */
function forwardOrHook(what: "attach" | "detach", options: Record<string, string | boolean>, binding?: string): void {
  if (!options.hook) return forward(what, () => [what, ...(binding ? [binding] : []), ...given(options)]);
  try {
    forwardCrank([what, "--hook"]);
  } catch (error) {
    console.error(`${xmark} ${(error as Error).message}`);
  }
}

/** `--root <this project>`, or nothing for every project. */
const scope = (all?: boolean): string[] => (all ? [] : ["--root", projectAt(process.cwd()).root]);

/** The flags crank takes under the same name, as they were given. */
function given(options: Record<string, string | boolean | undefined>): string[] {
  return Object.entries(options).flatMap(([name, value]) => {
    const flag = `--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    return value === true ? [flag] : typeof value === "string" ? [flag, value] : [];
  });
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export function registerCrankCli(program: Command): void {
  const crankCmd = program
    .command("crank")
    .description("Crank: one Candybar-clocked crank per live interactive agent session, driven by the project's crank block");

  crankCmd
    .command("status")
    .description("This project's crank policy (with where each value comes from) and its live crank sessions")
    .option("--json", "Emit JSON")
    .action(async (options: { json?: boolean }) => {
      try {
        const project = projectAt(process.cwd());
        const policy = await loadPolicy(project.root);
        // A Candybar that cannot be read is "sessions unknown", never "no sessions".
        const { stdout, failure } = await runCrank(["sessions", "--root", project.root, ...given({ json: options.json })]);
        if (options.json) {
          console.log(JSON.stringify({ project, policy, sessions: failure ? null : JSON.parse(stdout), ...(failure ? { sessionsError: failure } : {}) }, null, 2));
          return;
        }
        printPolicy(project.slug, policy);
        console.log("");
        console.log(failure ? `  ${yellow(glyph.warn)} sessions unknown: Candybar unreadable (${failure})` : stdout.trimEnd());
      } catch (error) {
        fail(error, "crank status");
      }
    });

  crankCmd
    .command("enable")
    .description("Turn crank ON for this project (writes .project.json crank.enabled) and attach its live agent sessions; --global sets the install default")
    .option("--interval <interval>", `How often each session is cranked: ${CRANK_INTERVAL_CHOICES.join("|")} or any <N>m/<N>h/1d (asked in a terminal when omitted)`)
    .option("--global", "Set enabled_by_default in the global crank.toml instead")
    .option("--no-attach", "Only write the policy; sessions attach at their next start")
    .action(async (options: { interval?: string; global?: boolean; attach?: boolean }) => {
      await runEnable(options);
    });

  crankCmd
    .command("disable")
    .description("Turn crank OFF for this project and end its live cranks; --global clears the install default")
    .option("--global", "Set enabled_by_default = false in the global crank.toml instead")
    .action(async (options: { global?: boolean }) => {
      await runDisable(options);
    });

  crankCmd
    .command("interval <interval>")
    .description("Set this project's crank interval (<N>m, <N>h, 1d), or 'default' to follow the global default; --global sets that default")
    .option("--global", "Set default_interval in the global crank.toml")
    .action(async (value: string, options: { global?: boolean }) => {
      try {
        if (options.global) {
          if (value === "default") throw new CrankPolicyError("the global default cannot inherit; give an interval");
          const config = readGlobalConfig();
          config.default_interval = coerceValue("default_interval", value) as string;
          writeGlobalConfig(config);
          console.log(`  ${dim("global default interval")} ${bold(config.default_interval)} ${dim(globalConfigPath())}`);
          return;
        }
        const project = projectAt(process.cwd());
        const interval = value === "default" ? undefined : (coerceValue("interval", value) as string);
        updateProjectBlock(project.root, (block) => {
          if (interval) block.interval = interval;
          else delete block.interval;
          return block;
        });
        const policy = await loadPolicy(project.root);
        await recordPeriod(project, policy);
        console.log(`  ${cyan(project.slug)} ${dim("interval")} ${bold(policy.interval)} ${dim(`(${sourceNote(policy.intervalSource)})`)}`);
        forwardCrank(["reclock", "--root", project.root]); // a live crank it cannot reach is reported, not fatal
      } catch (error) {
        fail(error, "crank interval");
      }
    });

  crankCmd
    .command("config [action] [key] [value]")
    .description(`Read or edit the crank block: config | config get <key> | config set <key> <value> | config unset <key>. Project keys: ${PROJECT_KEYS.join(", ")}; --global keys: ${GLOBAL_KEYS.join(", ")}`)
    .option("--global", "Edit the install-wide crank.toml instead of .project.json")
    .option("--json", "Emit JSON")
    .action(async (action: string | undefined, key: string | undefined, value: string | undefined, options: { global?: boolean; json?: boolean }) => {
      await runConfig(action, key, value, options);
    });

  crankCmd
    .command("sessions")
    .alias("list")
    .description("Live crank sessions (one per agent session): this project's, or --all")
    .option("--all", "Every project")
    .option("--json", "Emit JSON")
    .action((options: { all?: boolean; json?: boolean }) => forward("sessions", () => ["sessions", ...scope(options.all), ...given({ json: options.json })]));

  crankCmd
    .command("attach")
    .description("Bind a crank to an agent session. --hook reads a SessionStart payload (hook-hub); otherwise the agent session this command was started from")
    .option("--hook", "Hook mode: payload on stdin, BB_HOOK_* env; never fails the hook")
    .option("--cli <cli>", "Agent CLI (claude, codex, opencode, kimi, …)")
    .option("--session-id <id>", "Native session id")
    .option("--pid <pid>", "Agent process id")
    .option("--force", "Attach even when the project's crank is off")
    .action((options: Record<string, string | boolean>) => forwardOrHook("attach", options));

  crankCmd
    .command("detach [binding]")
    .description("End a crank: by binding name, --session-id, or (--hook) the SessionEnd payload's session")
    .option("--hook", "Hook mode: SessionEnd payload on stdin, BB_HOOK_* env; never fails the hook")
    .option("--session-id <id>", "End every crank of this native session")
    .option("--reason <reason>", "explicit|session_end|superseded|disabled|pane_closed|orphan_reaped", "explicit")
    .action((binding: string | undefined, options: Record<string, string | boolean>) => forwardOrHook("detach", options, binding));

  crankCmd
    .command("reap")
    .description("End every crank whose agent process is gone, announcing each as bloodbank.crank.binding.ended reason=orphan_reaped")
    .option("--json", "Emit JSON")
    .action((options: { json?: boolean }) => forward("reap", () => ["reap", ...given(options)]));

  crankCmd
    .command("fire <binding>")
    .description("One crank fire: verify the session is alive, then run the engine. Candybar runs `crank fire` itself; rows made before that still come through here")
    .action((binding: string) => forward("fire", () => ["fire", binding]));

  crankCmd
    .command("log")
    .description("This project's crank engine log: what each fire saw and did (newest last)")
    .option("--tail <n>", "Show only the last N rows", "20")
    .option("--all", "Every project")
    .action((options: { tail: string; all?: boolean }) => forward("log", () => ["log", ...scope(options.all), "--tail", options.tail]));

  const views: Record<LedgerView, string> = {
    history: "What crank did: each crank-agent turn, what the agent had been doing, and what was said",
    goals: "What each session was cranked towards (your prompt, then the project goal) and whether it got there",
    flags: "Red flags: sessions that drifted from their goal, and nudges that are not landing",
    periods: "When crank was on, and at what interval",
    stats: "Fires, crank-agent turns, messages sent and tokens, per project",
  };
  for (const view of LEDGER_VIEWS) {
    const command = crankCmd.command(view).description(`${views[view]} (this project, or --all)`).option("--all", "Every project").option("--json", "Emit JSON");
    if (view === "stats") command.option("--days <n>", "How many days back", "14");
    else command.option("--limit <n>", "How many rows", "30");
    if (view === "history") command.option("--skipped", "Include fires that needed no crank agent");
    command.action((options: { all?: boolean; json?: boolean; days?: string; limit?: string; skipped?: boolean }) => {
      forward(view, () => [
        view,
        ...(options.all ? [] : ["--project", projectAt(process.cwd()).slug]),
        ...given({ days: options.days, limit: options.limit, json: options.json, all: options.skipped }),
      ]);
    });
  }

  crankCmd
    .command("tui")
    .description("Full-screen crank dashboard: project toggle, interval, live sessions with last/next fire, log")
    .action(async () => {
      await runTui();
    });

  crankCmd
    .command("panes")
    .description("Read-only inventory of the live agent panes in this zellij session: pane -> pid -> agent CLI -> session id/status (from /proc, not tab names)")
    .option("--json", "Emit the inventory as JSON")
    .option("--all", "Also list terminal panes that run no agent")
    .action((options: { json?: boolean; all?: boolean }) => {
      runPanes(options);
    });
}

// ---------------------------------------------------------------------------
// enable / disable
// ---------------------------------------------------------------------------

async function pickInterval(project: ProjectRef, policy: EffectiveCrankPolicy): Promise<string | null | undefined> {
  if (!isInteractive()) return undefined;
  const screens = await loadCrankScreens();
  return screens.pickInterval({
    slug: project.slug,
    effective: policy.interval,
    inherited: policy.intervalSource !== "project",
    global: policy.globalInterval,
  });
}

async function runEnable(options: { interval?: string; global?: boolean; attach?: boolean }): Promise<void> {
  try {
    if (options.global) {
      const config = readGlobalConfig();
      config.enabled_by_default = true;
      if (options.interval) config.default_interval = coerceValue("default_interval", options.interval) as string;
      writeGlobalConfig(config);
      console.log(`  ${green("ON")}  ${dim("by default for every project without its own crank.enabled")} ${dim(globalConfigPath())}`);
      return;
    }
    const project = projectAt(process.cwd());
    let interval = options.interval ? (coerceValue("interval", options.interval) as string) : undefined;
    if (!interval) {
      const before = await loadPolicy(project.root);
      const picked = await pickInterval(project, before);
      if (picked === null) {
        console.log(`  ${yellow(glyph.warn)} aborted ${dim(glyph.dot)} crank left as it was for ${cyan(project.slug)}`);
        return;
      }
      // Confirming the inherited value keeps inheriting; only a real choice becomes an override.
      if (picked && !(before.intervalSource !== "project" && picked === before.interval)) interval = picked;
    }
    updateProjectBlock(project.root, (block) => ({ ...block, enabled: true, ...(interval ? { interval } : {}) }));
    const policy = await loadPolicy(project.root);
    console.log(`  ${green("ON")}  ${cyan(project.slug)} ${dim(`every ${policy.interval} (${sourceNote(policy.intervalSource)})`)}`);
    await recordPeriod(project, policy);
    const legacy = retireLegacyTab();
    if (legacy) console.log(`  ${dim(`legacy tab switch zcrank:tab:${legacy} turned off (sessions are cranked one by one now)`)}`);
    if (options.attach === false) return;
    const { attached, skipped } = await attachLiveProjectSessions(project, policy.zellijSession);
    if (!attached.length) {
      // The agent this runs in, if zellij could not list it. Only when it runs in THIS project (PJAN-216).
      const { stdout, failure } = await runCrank(["attach", "--only-root", project.root, "--json"]);
      if (!failure) attached.push((JSON.parse(stdout) as { name: string }).name);
    }
    for (const name of attached) console.log(`  ${dim("crank")} ${bold(name)}`);
    for (const note of skipped) console.log(`  ${dim(`not attached: ${note}`)}`);
    if (!attached.length && !skipped.length) console.log(`  ${dim("no live agent sessions in this project yet; each one gets a crank when it starts")}`);
  } catch (error) {
    fail(error, "crank enable");
  }
}

async function runDisable(options: { global?: boolean }): Promise<void> {
  try {
    if (options.global) {
      const config = readGlobalConfig();
      config.enabled_by_default = false;
      writeGlobalConfig(config);
      console.log(`  ${dim("OFF")} ${dim("by default (projects with crank.enabled = true keep it)")} ${dim(globalConfigPath())}`);
      return;
    }
    const project = projectAt(process.cwd());
    updateProjectBlock(project.root, (block) => ({ ...block, enabled: false }));
    await recordPeriod(project, await loadPolicy(project.root));
    console.log(`  ${dim("OFF")}  ${cyan(project.slug)}`);
    retireLegacyTab();
    // Policy first: if Candybar cannot be reached now, every live crank still ends itself on
    // its next fire (it sees the policy OFF and detaches with reason "disabled").
    forward("disable", () => ["detach", "--root", project.root, "--reason", "disabled"]);
  } catch (error) {
    fail(error, "crank disable");
  }
}

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------

async function runConfig(action: string | undefined, key: string | undefined, value: string | undefined, options: { global?: boolean; json?: boolean }): Promise<void> {
  try {
    const verb = action ?? "show";
    const keys: readonly string[] = options.global ? GLOBAL_KEYS : PROJECT_KEYS;
    if (key !== undefined && !keys.includes(key)) throw new CrankPolicyError(`unknown ${options.global ? "global" : "project"} key "${key}" (one of ${keys.join(", ")})`);
    if (options.global) {
      const config = readGlobalConfig();
      if (verb === "show" || verb === "get") {
        const out = key ? config[key] : config;
        console.log(options.json || typeof out === "object" ? JSON.stringify(out ?? null, null, 2) : String(out ?? ""));
        if (!key && !options.json) console.error(dim(`  ${globalConfigPath()}`));
        return;
      }
      if (!key) throw new CrankPolicyError(`config ${verb} needs a key`);
      if (verb === "set") {
        if (value === undefined) throw new CrankPolicyError("config set needs a value");
        config[key] = coerceValue(key, value);
      } else if (verb === "unset") delete config[key];
      else throw new CrankPolicyError(`unknown config action "${verb}" (get|set|unset)`);
      writeGlobalConfig(config);
      console.log(`  ${dim("global")} ${key} = ${JSON.stringify(config[key] ?? null)}`);
      return;
    }
    const project = projectAt(process.cwd());
    if (verb === "show" || verb === "get") {
      if (key) {
        const out = readProjectBlock(project.root)?.[key];
        console.log(options.json || typeof out === "object" ? JSON.stringify(out ?? null, null, 2) : String(out ?? ""));
        return;
      }
      const policy = await loadPolicy(project.root);
      if (options.json) console.log(JSON.stringify({ block: readProjectBlock(project.root) ?? null, effective: policy }, null, 2));
      else printPolicy(project.slug, policy);
      return;
    }
    if (!key) throw new CrankPolicyError(`config ${verb} needs a key`);
    const next = updateProjectBlock(project.root, (block) => {
      if (verb === "set") {
        if (value === undefined) throw new CrankPolicyError("config set needs a value");
        block[key] = coerceValue(key, value);
      } else if (verb === "unset") delete block[key];
      else throw new CrankPolicyError(`unknown config action "${verb}" (get|set|unset)`);
      return block;
    });
    if (key === "enabled" || key === "interval") await recordPeriod(project, await loadPolicy(project.root));
    console.log(`  ${cyan(project.slug)} crank.${key} = ${JSON.stringify(next?.[key] ?? null)}`);
  } catch (error) {
    fail(error, "crank config");
  }
}

// ---------------------------------------------------------------------------
// panes / tui
// ---------------------------------------------------------------------------

/**
 * PJAN-202: print the pane inventory. Touches no Redis and no zellij action but list-panes.
 *
 * `--json` is an ENVELOPE, not a bare array: `zellijReadable: false` means "unknown" (panes is
 * then empty and means nothing), `zellijReadable: true` with `panes: []` means "none". The exit
 * code says the same: 1 when zellij is unreadable or the session does not exist, in both modes.
 */
function runPanes(options: { json?: boolean; all?: boolean }): void {
  try {
    const inventory = inventoryPanes({ all: options.all === true });
    const sessionNote =
      inventory.sessionSource === "default"
        ? `not inside zellij ($ZELLIJ_SESSION_NAME is unset): using the default session "${inventory.session}"`
        : inventory.sessionSource === "ZELLIJ_SESSION_NAME"
          ? `session "${inventory.session}" (from $ZELLIJ_SESSION_NAME)`
          : `session "${inventory.session}"`;
    if (options.json) {
      console.log(JSON.stringify(inventory, null, 2));
    }
    if (!inventory.zellijReadable) {
      console.error(`${xmark} ${inventory.error ?? "zellij is unreadable"} — ${sessionNote}`);
      process.exit(1);
    }
    if (options.json) {
      if (inventory.unmappedPaneIds.length) console.error(`  ${dim(`${inventory.unmappedPaneIds.length} pane id(s) with agent processes are not listed by zellij: ${inventory.unmappedPaneIds.join(", ")}`)}`);
      return;
    }
    if (inventory.sessionSource === "default") console.error(`  ${yellow(glyph.warn)} ${dim(sessionNote)}`);
    if (inventory.unmappedPaneIds.length) {
      console.error(`  ${dim(`ignored ${inventory.unmappedPaneIds.length} pane id(s) with agent processes that zellij does not list (a closed pane, a pane that closed during the scan, or a stale daemon environment): ${inventory.unmappedPaneIds.join(", ")}`)}`);
    }
    if (!inventory.panes.length) {
      console.log(`  ${dim(`no live agent panes in session ${inventory.session}`)}`);
      return;
    }
    console.log(formatPaneTable(inventory));
  } catch (error) {
    fail(error, "crank panes");
  }
}

async function runTui(): Promise<void> {
  try {
    if (!isInteractive()) {
      console.error(`${xmark} pj crank tui needs an interactive terminal (stdin and stdout must be a TTY)`);
      process.exit(1);
    }
    const project = projectAt(process.cwd());
    const { createCrankController } = await import("./controller");
    const controller = createCrankController({ project });
    const screens = await loadCrankScreens();
    await screens.runCrankDashboard(controller);
  } catch (error) {
    fail(error, "crank tui");
  }
}
