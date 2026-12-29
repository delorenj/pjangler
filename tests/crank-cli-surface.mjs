import "./helpers/hermetic-suite.mjs";
// The `pj crank` commands an operator types, run through the built CLI against a stand-in `crank`
// command: what pj passes on (arguments, stdin, exit code), what it writes itself (the project's
// crank block, the install's crank.toml), which live panes it offers for a crank, and every refusal.
// Never the live crank, Candybar, Redis, ledger or panes.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fakeCrank } from "./helpers/fake-crank.mjs";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";
import { runOnPty } from "./helpers/pty-run.mjs";
import { freePort } from "./pjan-182-crank-regressions-helpers.mjs";

const root = resolve(import.meta.dirname, "..");
const pj = join(root, "dist", "index.js");
assert.ok(existsSync(pj), "dist/index.js missing: run `mise run build` first");

const workspace = hermeticScratch("crank-cli");
const bin = join(workspace, "bin");
const alpha = join(workspace, "alpha");
const sub = join(alpha, "sub");
const outside = join(workspace, "outside");
const claudeSessions = join(workspace, "claude-sessions");
for (const dir of [bin, sub, outside, claudeSessions]) mkdirSync(dir, { recursive: true });
writeFileSync(join(alpha, ".project.json"), JSON.stringify({ project_id: "alpha", project_name: "Alpha", crank: { enabled: true, interval: "10m" } }));
const registry = join(workspace, "registry.yaml");
writeFileSync(registry, `schema_version: 1\nprojects:\n  alpha:\n    name: Alpha\n    slug: alpha\n    repo_path: ${alpha}\n    source_artifacts: []\n    ticket_provider: {}\n    agents: {}\n`);
for (const tool of ["env", "sh", "cat", "git", "timeout"]) {
  symlinkSync(spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8", env: hermeticEnv() }).stdout.trim(), join(bin, tool));
}
const crank = fakeCrank(workspace);
const sent = () => crank.calls().map((call) => call.args.join(" "));
const agents = [];

const base = hermeticEnv({
  PATH: bin, HOME: workspace, XDG_CONFIG_HOME: join(workspace, "config"), GIT_CEILING_DIRECTORIES: workspace, NO_COLOR: "1",
  ZCRANK_REDIS_HOST: "127.0.0.1", ZCRANK_REDIS_PORT: String(await freePort()), PJ_PROJECT_REGISTRY: registry,
  PJ_CLAUDE_SESSIONS_DIR: claudeSessions, CRANK_BIN: crank.path,
});
const run = (args, opts = {}) => spawnSync(process.execPath, [pj, "crank", ...args], {
  cwd: opts.cwd ?? alpha, env: { ...base, ...(opts.env ?? {}) }, input: opts.input ?? "", encoding: "utf8", timeout: 30_000,
});
const refuses = async (args, pattern, opts) => {
  const out = run(args, opts);
  assert.equal(out.status, 1, `${args.join(" ")} should be refused: ${out.stdout}${out.stderr}`);
  assert.match(out.stderr, pattern);
};
const noCrank = { env: { CRANK_BIN: join(bin, "missing") } };

try {
  console.log("passed on to crank: this project by default, --all for every one, crank's output and exit code are pj's");
  {
    const here = `--root ${alpha}`;
    for (const [args, expected, cwd] of [
      [["history"], "history --project alpha --limit 30"],
      [["history", "--all", "--json", "--limit", "5", "--skipped"], "history --limit 5 --json --all"],
      [["goals"], "goals --project alpha --limit 30"],
      [["periods", "--all"], "periods --limit 30", outside],
      [["stats", "--days", "3"], "stats --project alpha --days 3"],
      [["sessions"], `sessions ${here}`],
      [["sessions"], `sessions ${here}`, sub],
      [["list", "--all", "--json"], "sessions --json", outside],
      [["log"], `log ${here} --tail 20`],
      [["log", "--all", "--tail", "3"], "log --tail 3", outside],
      [["reap"], "reap"],
      [["reap", "--json"], "reap --json"],
      [["fire", "crank-codex-live"], "fire crank-codex-live"],
      [["attach"], "attach"],
      [["attach", "--cli", "codex", "--session-id", "s 1", "--pid", "7", "--force"], "attach --cli codex --session-id s 1 --pid 7 --force"],
      [["detach", "crank-codex-live"], "detach crank-codex-live --reason explicit"],
      [["detach", "--session-id", "s1", "--reason", "superseded"], "detach --reason superseded --session-id s1"],
    ]) {
      const out = run(args, { cwd });
      assert.equal(out.status, 0, out.stderr);
      assert.deepEqual(sent(), [expected]);
      if (!expected.includes("--json")) assert.equal(out.stdout.trim(), `crank: ${expected}`);
    }
    crank.answer({ flags: { code: 3 }, fire: { code: 4, stdout: "{}\n" } });
    assert.equal(run(["flags"]).status, 3);
    assert.equal(run(["fire", "x"]).status, 4);
    crank.answer({});
    for (const command of [["history"], ["sessions"], ["log"], ["enable"], ["disable"], ["interval", "5m"]]) await refuses(command, /project/i, { cwd: outside });
    await refuses(["history"], /the crank command is not installed at .*missing \(it ships with delorenj\/crank\)/, noCrank);
    crank.calls();
  }

  console.log("session hooks: the payload and the hook's environment reach crank, and nothing ever fails the session");
  {
    const input = JSON.stringify({ session_id: "abc", cwd: outside, hook_event_name: "SessionStart" });
    assert.equal(run(["attach", "--hook"], { cwd: outside, input }).status, 0);
    assert.equal(run(["detach", "--hook"], { cwd: outside, input }).status, 0);
    assert.deepEqual(crank.calls(), [{ args: ["attach", "--hook"], input }, { args: ["detach", "--hook"], input }]);
    crank.answer({ attach: { code: 1, stderr: "boom" } });
    assert.equal(run(["attach", "--hook"], { input }).status, 0, "crank's failure is not the session's");
    crank.answer({});
    const missing = run(["attach", "--hook"], { input, ...noCrank });
    assert.equal(missing.status, 0);
    assert.match(missing.stderr, /not installed/);
    crank.calls();
  }

  console.log("status: the policy, then crank's sessions; an unreadable Candybar is 'unknown', never 'none'");
  {
    crank.answer({ sessions: { stdout: "  · crank-codex-live\n" } });
    assert.match(run(["status"]).stdout, /ON \(\.project\.json\)[\s\S]*crank-codex-live/);
    crank.answer({ sessions: { stdout: "[]" } });
    const json = JSON.parse(run(["status", "--json"]).stdout);
    assert.deepEqual([json.project.slug, json.policy.interval, json.sessions, json.sessionsError], ["alpha", "10m", [], undefined]);
    crank.answer({ sessions: { code: 1, stderr: "✗ Candybar list failed\n" } });
    assert.match(run(["status"]).stdout, /sessions unknown: Candybar unreadable \(Candybar list failed\)/);
    const down = JSON.parse(run(["status", "--json"]).stdout);
    assert.deepEqual([down.sessions, down.sessionsError], [null, "Candybar list failed"]);
    crank.answer({ policy: { code: 1 } });
    await refuses(["status"], /crank policy exited 1/);
    crank.answer({ sessions: { stdout: "not json" } });
    await refuses(["status", "--json"], /crank status failed: .*not json/); // never printed as "no sessions"
    crank.answer({});
    await refuses(["status"], /not installed/, noCrank);
    crank.calls();
  }

  console.log("interval and disable: written first, recorded, then the live cranks follow");
  {
    const who = `--root ${alpha}`;
    const out = run(["interval", "20m"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /interval 20m \(\.project\.json\)/);
    assert.deepEqual(sent().slice(1), [`period open --interval 20m ${who} --project alpha`, `reclock ${who}`]);
    crank.answer({ reclock: { code: 1, stderr: "✗ Candybar is down\n" }, period: { code: 1 } });
    const late = run(["interval", "25m"]);
    assert.equal(late.status, 0, "the interval is set; a crank that cannot be reached follows at its next attach");
    assert.match(late.stderr, /Candybar is down/);
    crank.answer({});
    run(["interval", "20m"]);
    crank.calls();
    assert.match(run(["disable"]).stdout, /OFF {2}alpha\n[\s\S]*crank: detach/);
    assert.deepEqual(sent().slice(1), [`period close ${who} --project alpha`, `detach ${who} --reason disabled`]);
  }

  console.log("enable: this project's live agents go to crank in one batch; without any, the agent pj runs in is tried");
  {
    crank.answer({ attach: { code: 1, stderr: "✗ not running inside an agent session\n" } });
    symlinkSync(process.execPath, join(bin, "claude")); // argv[0] is what makes a process an agent
    const pane = JSON.parse(readFileSync(join(root, "tests", "data", "pjan-201-live-list-panes.json"), "utf8")).find((row) => !row.is_plugin);
    const ids = [901, 902, 903];
    writeFileSync(join(bin, "zellij"), `#!/bin/sh\ncat ${join(workspace, "panes.json")}\n`);
    chmodSync(join(bin, "zellij"), 0o755);
    writeFileSync(join(workspace, "panes.json"), "[]");
    const session = `crank-cli-${process.pid}`;
    assert.equal(run(["config", "set", "zellij_session", session, "--global"]).status, 0);
    assert.match(run(["enable"]).stdout, /ON {2}alpha every 20m[\s\S]*no live agent sessions in this project yet/);
    assert.equal(sent().at(-1), `attach --only-root ${alpha} --json`);
    crank.answer({ attach: { stdout: JSON.stringify({ status: "attached", name: "crank-claude-me-1" }) } });
    assert.match(run(["enable", "--interval", "15m"]).stdout, /every 15m[\s\S]*crank crank-claude-me-1/);
    crank.calls();
    run(["enable", "--no-attach"]);
    assert.ok(!sent().some((line) => line.startsWith("attach")));

    writeFileSync(join(workspace, "panes.json"), JSON.stringify(ids.map((id) => ({ ...pane, id, exited: false }))));
    const started = [sub, alpha, outside].map((cwd, i) => {
      const child = spawn(join(bin, "claude"), ["-e", "setInterval(() => {}, 1e6)"], { cwd, stdio: "ignore", env: hermeticEnv({ ZELLIJ_PANE_ID: String(ids[i]), ZELLIJ_SESSION_NAME: session }) });
      agents.push(child);
      return child.pid;
    });
    const born = readFileSync(`/proc/${started[0]}/stat`, "latin1").split(")").pop().trim().split(/\s+/)[19];
    writeFileSync(join(claudeSessions, `${started[0]}.json`), JSON.stringify({ pid: started[0], kind: "interactive", sessionId: "sid-1", procStart: born, status: "idle" }));
    crank.answer({ attach: { stdout: JSON.stringify({ attached: ["crank-claude-sid1-1"], skipped: ["terminal_9: already ended"] }) } });
    const out = run(["enable"]);
    assert.equal(out.status, 0, out.stderr);
    const batch = crank.calls().at(-1);
    assert.equal(batch.args.join(" "), `attach --batch --root ${alpha} --project alpha --json`);
    assert.deepEqual(JSON.parse(batch.input).map(({ cli, sessionId, pid, cwd }) => ({ cli, sessionId, pid, cwd })), [{ cli: "claude", sessionId: "sid-1", pid: started[0], cwd: sub }], "only this project's panes, from any folder in it");
    assert.match(out.stdout, /crank crank-claude-sid1-1/);
    assert.match(out.stdout, /not attached: terminal_902 \(claude: session id unknown until its next start\)/);
    assert.match(out.stdout, /not attached: terminal_9: already ended/);
    crank.answer({ attach: { code: 1, stderr: "✗ Candybar list failed\n" } });
    await refuses(["enable"], /Candybar list failed/);
    crank.answer({ sessions: { hang: true } });
    assert.match(run(["status"], { env: { CRANK_DEADLINE_MS: "1500" } }).stdout, /sessions unknown: .*crank sessions was stopped: no answer in time/);
    crank.answer({});
    assert.equal(run(["config", "unset", "zellij_session", "--global"]).status, 0);
    run(["config", "set", "interval", "20m"]);
    run(["disable"]);
    rmSync(join(bin, "zellij"));
    crank.calls();
  }

  console.log("config: every verb, on the project and on the install default");
  {
    assert.equal(JSON.parse((run(["config", "--json"])).stdout).block.enabled, false);
    assert.match((run(["config"])).stdout, /crank · alpha/);
    assert.equal((run(["config", "get", "goal"])).stdout.trim(), "");
    assert.equal((run(["config", "set", "goal", "Ship the board"])).status, 0);
    assert.match((run(["config", "show"])).stdout, /goal +Ship the board \(\.project\.json\)/);
    assert.equal((run(["config", "set", "enabled", "true"])).status, 0);
    assert.ok(sent().includes(`period open --interval 20m --root ${alpha} --project alpha`), "a change of on/off or interval is recorded");
    await refuses(["config", "set"], /config set needs a key/);
    await refuses(["config", "set", "goal"], /config set needs a value/);
    await refuses(["config", "paint", "goal"], /unknown config action "paint"/);
    assert.equal((run(["config", "set", "goal", "Keep the suite green", "--global"])).status, 0);
    assert.equal((run(["config", "get", "goal", "--global"])).stdout.trim(), "Keep the suite green");
    assert.match((run(["config", "--global"])).stdout, /Keep the suite green/);
    assert.equal((run(["config", "get", "prompt", "--global", "--json"])).stdout.trim(), "null");
    assert.match((run(["config", "unset", "goal", "--global"])).stdout, /goal = null/);
    await refuses(["config", "set", "--global"], /config set needs a key/);
    await refuses(["config", "set", "goal", "--global"], /config set needs a value/);
    await refuses(["config", "paint", "goal", "--global"], /unknown config action "paint"/);
    await refuses(["config", "get", "rules", "--global"], /unknown global key "rules"/);
    assert.equal((run(["interval", "2h", "--global"])).status, 0);
    await refuses(["interval", "default", "--global"], /cannot inherit/);
    assert.match((run(["enable", "--global", "--interval", "3h"])).stdout, /ON {2}by default/);
    assert.match((run(["disable", "--global"])).stdout, /OFF by default/);
  }

  console.log("tui and panes: no terminal and no zellij are refusals, not crashes");
  {
    await refuses(["tui"], /needs an interactive terminal/);
    await refuses(["panes"], /zellij/);
    const json = run(["panes", "--json"], { env: { ZELLIJ_SESSION_NAME: "Nowhere" } });
    assert.equal(json.status, 1);
    assert.equal(JSON.parse(json.stdout).zellijReadable, false);
    assert.match(json.stderr, /from \$ZELLIJ_SESSION_NAME/);
  }

  console.log("on a real terminal: enable asks for the interval, and the dashboard shows its cranks and takes keys");
  {
    const block = () => JSON.parse(readFileSync(join(alpha, ".project.json"), "utf8")).crank;
    const onTerminal = (args, steps, cwd = alpha) => {
      const out = runOnPty({ argv: [process.execPath, pj, "crank", ...args], cwd, env: { ...base, TERM: "xterm-256color" }, steps });
      assert.equal(out.timedOut, false, `${out.reason}\n${out.output}`);
      return out;
    };
    const enable = (...steps) => {
      const out = onTerminal(["enable", "--no-attach"], steps);
      assert.equal(out.status, 0, out.output);
      return out.output;
    };
    run(["config", "set", "interval", "20m"]);
    run(["disable"]);
    assert.match(enable({ wait: "abort", send: "q" }), /aborted[\s\S]*crank left as it was for alpha/);
    assert.deepEqual([block().enabled, block().interval], [false, "20m"], "aborting writes nothing");
    assert.match(enable({ wait: "abort", send: "2" }, { wait: "\\(.\\) 15m 2 .*\\( \\) 20m", send: "\r" }), /ON {2}alpha every 15m \(\.project\.json\)/);
    assert.deepEqual([block().enabled, block().interval], [true, "15m"]);
    run(["config", "unset", "interval"]);
    assert.match(enable({ wait: "abort", send: "\r" }), /ON {2}alpha every 3h \(global crank\.toml\)/);
    assert.equal(block().interval, undefined, "confirming the inherited interval keeps inheriting it");

    // Every session line and log row the dashboard shows, then each of its keys. The ages tick, so
    // a note seen twice means the screen has redrawn since and is reading keys again.
    const now = Date.now(), MIN = 60_000, HOUR = 60 * MIN;
    const live = (cli, paneId, last, next, more = {}) => ({
      name: `crank-${cli}-${paneId}`, cli, sessionId: `${cli}-session`, paneId: String(paneId), interval: "15m", alive: true,
      lastRuns: last ? [{ result: "success", startedAt: new Date(now - last).toISOString() }] : [], ...(next ? { nextFireMs: now + next } : {}), ...more,
    });
    crank.answer({
      sessions: { stdout: JSON.stringify([
        live("claude", 1, 20_000, 50_000),
        live("codex", 2, 10 * MIN, 5.5 * MIN, { lastClass: "waiting", officerLast: { ts: new Date(now - 3 * HOUR).toISOString(), class: "poke", exit: 0 } }),
        live("kimi", 3, 50 * HOUR, 2.5 * HOUR),
        live("opencode", 4, 0, 0, { alive: false, interval: "" }),
      ]) },
      log: { stdout: JSON.stringify([{ ts: "2026-12-29T18:18:11Z", binding: "crank-codex-2", state: "officer", action: "poke" }]) },
      reclock: { stdout: '["crank-claude-1"]' }, detach: { stdout: '[{"name":"crank-claude-1","archived":true}]' },
    });
    const twice = (note) => `(?:${note}[\\s\\S]*){2}`;
    const dashboard = onTerminal(["tui"], [
      { wait: "toggle project", send: "2" },
      { wait: twice("interval 15m . 1 live crank"), send: "r" },
      { wait: twice("interval 3h \\(global default\\) . 1 live crank"), send: "t" },
      { wait: twice("crank OFF . 1 crank\\(s\\) ended"), send: " " },
      { wait: twice("crank ON . 0 session\\(s\\) attached"), send: "q" },
    ]);
    assert.equal(dashboard.status, 0, dashboard.output);
    for (const shown of [
      /pj crank . alpha/, /ON {2}set in \.project\.json/, /claude claude-s pane terminal_1 . every 15m/, /last success 2\ds ago . next in \d+s/,
      /last success 10m ago . next in 5m\d\ds . saw waiting . crank agent poke 3h ago/, /last success 2d ago . next in 2h\d+m/,
      /terminal_4 . every \?/, /last never . next \?/, /18:18:11 codex-2 officer +poke/,
    ]) assert.match(dashboard.output, shown);
    assert.deepEqual([block().enabled, block().interval], [true, undefined], "the keys wrote the project's block");
    crank.answer({ sessions: { code: 1, stderr: "✗ Candybar list failed\n" }, reclock: { code: 1, stderr: "✗ Candybar is down\n" } });
    const broken = onTerminal(["tui"], [{ wait: "Candybar unreadable: Candybar list failed", send: "r" }, { wait: "Candybar is down", send: "q" }]);
    assert.equal(broken.status, 0, "an unreadable Candybar is said on the dashboard, not a crash");
    crank.answer({});
    const nowhere = onTerminal(["tui"], [{ wait: "project" }], outside);
    assert.equal(nowhere.status, 1, nowhere.output);
  }
} finally {
  for (const agent of agents) agent.kill("SIGKILL");
}
console.log("\ncrank CLI surface: all green");
