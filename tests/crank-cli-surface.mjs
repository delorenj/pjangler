import "./helpers/hermetic-suite.mjs";
// The `pj crank` commands an operator types, run through the built CLI against a fake Candybar
// (in-process HTTP) and a fake `crank` command: the ledger views and the arguments they pass on,
// live and dead sessions, the log, detach and reap, a fire, attach by hand, and every refusal.
// Never the live Candybar, Redis, ledger or panes.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";
import { freePort } from "./pjan-182-crank-regressions-helpers.mjs";

const pj = join(resolve(import.meta.dirname, ".."), "dist", "index.js");
assert.ok(existsSync(pj), "dist/index.js missing: run `mise run build` first");

const workspace = hermeticScratch("crank-cli");
const bin = join(workspace, "bin");
const state = join(workspace, "state");
const config = join(workspace, "config");
const alpha = join(workspace, "alpha");
const outside = join(workspace, "outside");
for (const dir of [bin, join(state, "log"), config, alpha, outside]) mkdirSync(dir, { recursive: true });
writeFileSync(join(alpha, ".project.json"), JSON.stringify({ project_id: "alpha", project_name: "Alpha", crank: { enabled: true, interval: "10m" } }));
const registry = join(workspace, "registry.yaml");
writeFileSync(registry, `schema_version: 1\nprojects:\n  alpha:\n    name: Alpha\n    slug: alpha\n    repo_path: ${alpha}\n    source_artifacts: []\n    ticket_provider: {}\n    agents: {}\n`);
for (const tool of ["env", "sh", "cat", "git"]) {
  symlinkSync(spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8", env: hermeticEnv() }).stdout.trim(), join(bin, tool));
}
const script = (name, body) => {
  const path = join(bin, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};
const calls = join(workspace, "crank-calls");
const crank = script("fake-crank", `echo "$*" >> ${calls}\necho "ledger: $*"\n[ "$1" = flags ] && exit 3\nexit 0`);
const engine = script("fake-engine", `cat > ${join(workspace, "brief.json")}\necho poked\nexit \${ENGINE_EXIT:-0}`);
const ledgerCalls = () => readFileSync(calls, "utf8").trim().split("\n");

// --- a fake Candybar holding one live crank (this process) and one whose agent is gone ---------
const stat = readFileSync(`/proc/${process.pid}/stat`, "utf8");
const started = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
const env = (name, pid, pidStart, interval) => ({
  CRANK_BINDING: name, CRANK_CLI: "codex", CRANK_SESSION_ID: `sid-${name}`, CRANK_PID: String(pid), CRANK_PID_START: pidStart,
  CRANK_ZELLIJ_SESSION: "Nowhere", CRANK_PANE_ID: "7", CRANK_PROJECT_ROOT: alpha, CRANK_PROJECT: "alpha", CRANK_INTERVAL: interval,
});
let rows;
const reset = () => {
  rows = [
    { id: "live", env: env("crank-codex-live", process.pid, started, "10m"), runs: [{ trigger: "schedule", result: "success", startedAt: new Date(Date.now() - 90_000).toISOString() }] },
    { id: "dead", env: env("crank-codex-dead", process.pid, "1", ""), runs: [] },
    { id: "alien", env: {}, runs: [] },
  ].map((row) => ({ ...row, name: row.env.CRANK_BINDING ?? "not-a-crank", tags: ["crank", "crank-session"], schedule: "*/10 * * * *", timezone: "UTC", enabled: true, archived: false }));
};
reset();
let failArchive = false;
const agents = [];
const server = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const send = (status, json) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    const path = new URL(request.url, "http://x").pathname;
    if (path === "/candybars" && request.method === "GET") return send(200, rows.map(({ env: _e, runs: _r, ...row }) => row));
    if (path === "/candybars" && request.method === "POST") {
      const made = JSON.parse(body);
      rows.push({ ...made, id: `made-${rows.length}`, env: made.runner?.env ?? {}, runs: [], archived: false });
      return send(201, rows.at(-1));
    }
    const [, , id, verb] = path.split("/");
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) return send(404, { detail: "no such candybar" });
    if (verb === "runner") return send(200, { runner: { kind: "exec", env: row.env } });
    if (verb === "invocations") return row.id === "dead" ? send(500, { detail: "history broke" }) : send(200, { invocations: row.runs });
    if (verb === "archived") {
      if (failArchive) return send(503, { detail: "busy" });
      row.archived = true;
      return send(200, {});
    }
    if (request.method === "PATCH") return send(200, Object.assign(row, JSON.parse(body)));
    return send(404, { detail: path });
  });
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));

const base = hermeticEnv({
  PATH: bin, HOME: workspace, XDG_CONFIG_HOME: config, CRANK_STATE_DIR: state, GIT_CEILING_DIRECTORIES: workspace, NO_COLOR: "1",
  ZCRANK_REDIS_HOST: "127.0.0.1", ZCRANK_REDIS_PORT: String(await freePort()),
  CANDYBAR_API_URL: `http://127.0.0.1:${server.address().port}`, PJ_PROJECT_REGISTRY: registry,
  CRANK_BIN: crank, CRANK_ENGINE: engine,
});
// Async: the fake Candybar answers from this process, so a spawnSync would deadlock.
const run = (args, opts = {}) => new Promise((done, reject) => {
  const child = spawn(process.execPath, [pj, "crank", ...args], { cwd: opts.cwd ?? alpha, env: { ...base, ...(opts.env ?? {}) }, timeout: 30_000 });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  child.on("error", reject);
  child.on("close", (status) => done({ status, stdout, stderr }));
  child.stdin.end(opts.input ?? "");
});
const refuses = async (args, pattern, opts) => {
  const out = await run(args, opts);
  assert.equal(out.status, 1, `${args.join(" ")} should be refused: ${out.stdout}${out.stderr}`);
  assert.match(out.stderr, pattern);
};

try {
  console.log("ledger views: this project by default, --all for every one, flags and exit code passed through");
  {
    const out = await run(["history"]);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout.trim(), "ledger: history --project alpha --limit 30");
    await run(["history", "--all", "--json", "--limit", "5", "--skipped"]);
    await run(["goals"]);
    await run(["periods", "--all"], { cwd: outside });
    await run(["stats", "--days", "3"]);
    assert.deepEqual(ledgerCalls().slice(1), [
      "history --limit 5 --json --all", "goals --project alpha --limit 30", "periods --limit 30", "stats --project alpha --days 3",
    ]);
    assert.equal((await run(["flags"])).status, 3, "the ledger's own exit code is pj's");
    await refuses(["history"], /the crank command is not installed at .*missing/, { env: { CRANK_BIN: join(bin, "missing") } });
    await refuses(["goals"], /project/i, { cwd: outside });
  }

  console.log("sessions and status: a live crank, and one whose agent is gone, say so");
  {
    const out = await run(["sessions"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /crank-codex-live .*every 10m · last success (1m|2m|9\ds) ago/);
    assert.match(out.stdout, /crank-codex-dead .*every \? · last never fired/);
    assert.match(out.stdout, /agent process is gone/);
    const json = JSON.parse((await run(["list", "--all", "--json"], { cwd: outside })).stdout);
    assert.deepEqual(json.map((view) => [view.name, view.alive]), [["crank-codex-dead", false], ["crank-codex-live", true]]);
    assert.match((await run(["status"])).stdout, /ON \(\.project\.json\)[\s\S]*crank-codex-live/);
    await refuses(["sessions"], /project/i, { cwd: outside });
  }

  console.log("log: newest last, torn lines skipped, --tail checked");
  {
    assert.match((await run(["log"])).stdout, /no crank fires logged yet/);
    writeFileSync(join(state, "log", "crank-codex-live.jsonl"), [
      JSON.stringify({ ts: "2026-01-01T00:00:00Z", state: "waiting", action: "poke" }),
      "{torn",
      JSON.stringify({ ts: "2026-01-01T00:05:00Z", state: "working", action: "left alone", detail: "first\nlast line" }),
    ].join("\n") + "\n");
    const out = await run(["log", "--all"]);
    assert.match(out.stdout, /waiting +poke\n[\s\S]*working +left alone · last line/);
    assert.equal((await run(["log", "--tail", "1"])).stdout.trim().split("\n").length, 1);
    await refuses(["log", "--tail", "zero"], /--tail needs a positive integer, got "zero"/);
    await refuses(["log"], /project/i, { cwd: outside });
  }

  console.log("fire: the engine gets the project's policy; its failure is the exit code; exit 10 ends the crank");
  {
    const out = await run(["fire", "crank-codex-live"]);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(JSON.parse(out.stdout).outcome, "fired");
    const brief = JSON.parse(readFileSync(join(workspace, "brief.json"), "utf8"));
    assert.deepEqual([brief.project, brief.interval, brief.goal], ["alpha", "10m", ""]);
    assert.equal((await run(["fire", "crank-codex-live"], { env: { ENGINE_EXIT: "4" } })).status, 4);
    await refuses(["fire", "crank-codex-live"], /failed to start/, { env: { CRANK_ENGINE: join(bin, "missing") } });
    await refuses(["fire", "nobody"], /no live crank binding named nobody/);
    const closed = await run(["fire", "crank-codex-live"], { env: { ENGINE_EXIT: "10" } });
    assert.equal(JSON.parse(closed.stdout).reason, "pane_closed");
    assert.equal(rows[0].archived, true);
    reset();
  }

  console.log("interval re-clocks live cranks; detach ends one by name or session; reap ends the dead");
  {
    const moved = await run(["interval", "20m"]);
    assert.equal(moved.status, 0, moved.stderr);
    assert.match(moved.stdout, /interval 20m/);
    assert.ok(ledgerCalls().some((line) => line.startsWith("period open --interval 20m")));
    await refuses(["detach", "crank-codex-live", "--reason", "bored"], /unknown reason "bored"/);
    await refuses(["detach", "nobody"], /no live crank named nobody/);
    await refuses(["detach"], /name a binding, or --session-id/);
    assert.match((await run(["detach", "--session-id", "nope"])).stdout, /no live crank matched/);
    failArchive = true;
    assert.match((await run(["detach", "crank-codex-live"])).stdout, /crank-codex-live: Candybar archive failed: HTTP 503/);
    failArchive = false;
    assert.match((await run(["detach", "--session-id", "sid-crank-codex-live"])).stdout, /ended crank-codex-live \(explicit\)/);
    reset();
    assert.match((await run(["reap"])).stdout, /ended crank-codex-dead \(orphan_reaped\)/);
    assert.equal(rows[0].archived, false, "a live agent keeps its crank");
    assert.match((await run(["reap"])).stdout, /no dangling cranks/);
    assert.deepEqual(JSON.parse((await run(["reap", "--json"])).stdout), []);
    await refuses(["reap"], /crank reap failed/, { env: { CANDYBAR_API_URL: `http://127.0.0.1:${await freePort()}` } });
    assert.match((await run(["disable"])).stdout, /OFF {2}alpha\n[\s\S]*ended crank-codex-live \(disabled\)/);
    assert.ok(ledgerCalls().some((line) => line.startsWith("period close")));
    reset();
    const off = JSON.parse((await run(["fire", "crank-codex-live"])).stdout);
    assert.equal(off.reason, "disabled", "a fire that finds crank off ends itself");
    reset();
  }

  console.log("attach by hand: binds a proven agent once, and names what is missing instead of guessing");
  {
    // Stand-in agents: a process whose environment says which zellij pane it lives in.
    const agent = (zellij) => {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e6)"], { cwd: alpha, env: { ...base, ...zellij }, stdio: "ignore" });
      agents.push(child);
      return ["--cli", "codex", "--session-id", "s1", "--pid", String(child.pid)];
    };
    const inPane = agent({ ZELLIJ_PANE_ID: "9", ZELLIJ_SESSION_NAME: "Workspace" });
    await refuses(["attach"], /not running inside an agent session/);
    await refuses(["attach", ...inPane], /crank is off for alpha/);
    await refuses(["attach", "--cli", "codex", "--session-id", "s1", "--force"], /agent process not found/);
    await refuses(["attach", "--force", ...agent({})], /not running in a zellij pane/);
    await refuses(["attach", "--force", ...agent({ ZELLIJ_PANE_ID: "9", ZELLIJ_SESSION_NAME: "Nowhere" })], /agent is in zellij session "Nowhere"/);
    const made = await run(["attach", "--force", ...inPane]);
    assert.equal(made.status, 0, made.stderr);
    assert.match(made.stdout, /crank-codex-s1-\d+ attached/);
    assert.match(made.stdout, /ended crank-codex-dead \(orphan_reaped\)/);
    assert.match((await run(["attach", "--force", ...inPane])).stdout, /already/);
    reset();
  }

  console.log("config: every verb, on the project and on the install default");
  {
    assert.equal(JSON.parse((await run(["config", "--json"])).stdout).block.enabled, false);
    assert.match((await run(["config"])).stdout, /crank · alpha/);
    assert.equal((await run(["config", "get", "goal"])).stdout.trim(), "");
    assert.equal((await run(["config", "set", "goal", "Ship the board"])).status, 0);
    assert.match((await run(["config", "show"])).stdout, /goal +Ship the board \(\.project\.json\)/);
    assert.equal((await run(["config", "set", "enabled", "true"])).status, 0);
    await refuses(["config", "set"], /config set needs a key/);
    await refuses(["config", "set", "goal"], /config set needs a value/);
    await refuses(["config", "paint", "goal"], /unknown config action "paint"/);
    assert.equal((await run(["config", "set", "goal", "Keep the suite green", "--global"])).status, 0);
    assert.equal((await run(["config", "get", "goal", "--global"])).stdout.trim(), "Keep the suite green");
    assert.match((await run(["config", "--global"])).stdout, /Keep the suite green/);
    assert.equal((await run(["config", "get", "prompt", "--global", "--json"])).stdout.trim(), "null");
    assert.match((await run(["config", "unset", "goal", "--global"])).stdout, /goal = null/);
    await refuses(["config", "set", "--global"], /config set needs a key/);
    await refuses(["config", "set", "goal", "--global"], /config set needs a value/);
    await refuses(["config", "paint", "goal", "--global"], /unknown config action "paint"/);
    await refuses(["config", "get", "rules", "--global"], /unknown global key "rules"/);
    assert.equal((await run(["interval", "2h", "--global"])).status, 0);
    await refuses(["interval", "default", "--global"], /cannot inherit/);
    assert.match((await run(["enable", "--global", "--interval", "3h"])).stdout, /ON {2}by default/);
    assert.match((await run(["disable", "--global"])).stdout, /OFF by default/);
  }

  console.log("tui and panes: no terminal and no zellij are refusals, not crashes");
  {
    await refuses(["tui"], /needs an interactive terminal/);
    await refuses(["panes"], /zellij/);
    const json = await run(["panes", "--json"], { env: { ZELLIJ_SESSION_NAME: "Nowhere" } });
    assert.equal(json.status, 1);
    assert.equal(JSON.parse(json.stdout).zellijReadable, false);
    assert.match(json.stderr, /from \$ZELLIJ_SESSION_NAME/);
  }
} finally {
  for (const agent of agents) agent.kill("SIGKILL");
  server.close();
}
console.log("\ncrank CLI surface: all green");
