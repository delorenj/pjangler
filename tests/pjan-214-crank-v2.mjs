import "./helpers/hermetic-suite.mjs";
// PJAN-214: crank v2. A crank is one live interactive agent session (cli + session id + pid
// and its start time), clocked by its own Candybar; the project's `.project.json` `crank` block
// over the install's crank.toml decides whether and how often. The tab model is gone.
//
// Pinned here:
//   - the interval grammar and the next-fire reader (crank's tests hold the same cases)
//   - the project block and crank.toml pj writes, key by key
//   - the built CLI: enable/interval/config/status/disable against a real temp project, a
//     throwaway redis-server (the legacy tab switch it retires) and a crank that cannot reach Candybar
// Policy resolution, bindings and fires are crank's (delorenj/crank); tests/crank-cli-surface.mjs
// holds what pj passes on to it. Never 6379: the live Redis.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";
import { fakeCrank } from "./helpers/fake-crank.mjs";
import { bundleSrcCli } from "./helpers/bundle-src.mjs";
import { startThrowawayRedis } from "./pjan-182-crank-regressions-helpers.mjs";

const root = resolve(import.meta.dirname, "..");
const pj = join(root, "dist", "index.js");
assert.ok(existsSync(pj), "dist/index.js missing: run `mise run build` first");

const workspace = hermeticScratch("pjan-214");
symlinkSync(join(root, "node_modules"), join(workspace, "node_modules"), "dir");
writeFileSync(
  join(workspace, "entry.ts"),
  [
    `export * from ${JSON.stringify(join(root, "src/crank/policy.ts"))};`,
    `export { nextFire } from ${JSON.stringify(join(root, "src/crank/schedule.ts"))};`,
    `export { createCrankController } from ${JSON.stringify(join(root, "src/crank/controller.ts"))};`,
  ].join("\n"),
);
const kitOut = join(workspace, "kit.mjs");
const built = bundleSrcCli(join(workspace, "entry.ts"), { outfile: kitOut });
if (built.status !== 0) {
  console.error(`failed to bundle the crank v2 kit:\n${built.stderr}`);
  process.exit(1);
}
const kit = await import(kitOut);
const { normaliseInterval, coerceValue, updateProjectBlock, readProjectBlock, nextFire, createCrankController } = kit;
const crank = fakeCrank(workspace);

const project = (name, extra = {}) => {
  const dir = join(workspace, "repos", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".project.json"), JSON.stringify({ project_id: name, project_name: `${name[0].toUpperCase()}${name.slice(1)} Project`, ...extra }, null, 4) + "\n");
  return dir;
};

console.log("interval grammar: <N>m (1-59), <N>h (1-23), 1d; spelled-out units normalise; the rest is absent");
{
  assert.equal(normaliseInterval("5m"), "5m");
  assert.equal(normaliseInterval(" 15 min "), "15m");
  assert.equal(normaliseInterval("2hr"), "2h");
  assert.equal(normaliseInterval("1day"), "1d");
  for (const bad of ["0m", "60m", "24h", "2d", "5s", "", "fast", 5, null, undefined]) assert.equal(normaliseInterval(bad), undefined, String(bad));
}

console.log("next fire: reads the crons crank writes, wrapping at the hour and the day; anything else is not guessed at");
{
  const at = (day, h, m, s = 0) => new Date(2026, 10, day, h, m, s).getTime();
  const now = at(18, 12, 59, 30);
  for (const [cron, due] of [
    ["3-59/7 * * * *", at(18, 13, 3)],
    ["33 10 * * *", at(19, 10, 33)],
    ["50 0-23/6 * * *", at(18, 18, 50)],
    ["*/5 * 1 * *", undefined],
  ]) assert.equal(nextFire(cron, now), due, cron);
}

console.log("config values: typed per key, with the reason when refused");
{
  assert.equal(coerceValue("enabled", "on"), true);
  assert.equal(coerceValue("enabled_by_default", "0"), false);
  assert.equal(coerceValue("interval", "30 min"), "30m");
  assert.equal(coerceValue("drift_streak", "4"), 4);
  assert.deepEqual(coerceValue("rules", "a; b\nc"), ["a", "b", "c"]);
  assert.deepEqual(coerceValue("rules", '["x","y"]'), ["x", "y"]);
  assert.throws(() => coerceValue("enabled", "maybe"), /expected true\/false/);
  assert.throws(() => coerceValue("interval", "90m"), /not an interval/);
  assert.throws(() => coerceValue("drift_streak", "1"), /2-50/);
  assert.throws(() => coerceValue("rules", "[1]"), /array of strings/);
}

console.log(".project.json edits: keep every other key, the file's indent and the block's unknown keys; an empty block is removed");
{
  const dir = project("keeper", { ticket_provider: { type: "plane" }, crank: { triggers: ["later"] } });
  updateProjectBlock(dir, (b) => ({ ...b, enabled: true, interval: "15m" }));
  const text = readFileSync(join(dir, ".project.json"), "utf8");
  assert.match(text, /^\{\n {4}"project_id"/, "4-space indent kept");
  const manifest = JSON.parse(text);
  assert.deepEqual(manifest.ticket_provider, { type: "plane" });
  assert.deepEqual(manifest.crank, { triggers: ["later"], enabled: true, interval: "15m" });
  updateProjectBlock(dir, () => ({}));
  assert.equal(readProjectBlock(dir), undefined);
  assert.ok(!("crank" in JSON.parse(readFileSync(join(dir, ".project.json"), "utf8"))));
  writeFileSync(join(dir, ".project.json"), JSON.stringify({ crank: "on" }));
  assert.throws(() => readProjectBlock(dir), /"crank" must be an object/);
}

console.log("controller: toggle and interval go through the project block, then attach / detach / re-clock");
{
  const dir = project("ctl");
  const calls = [];
  process.env.CRANK_BIN = crank.path;
  process.env.XDG_CONFIG_HOME = join(workspace, "no-config");
  crank.answer({ period: { code: 1 } });
  const controller = createCrankController({
    project: { root: dir, slug: "ctl" },
    sessions: async () => [],
    attach: async (p) => { calls.push(["attach", p.slug]); return { attached: ["crank-claude-a-1"], skipped: ["pane 9: not an agent"] }; },
    detach: async (r) => { calls.push(["detach", r]); return [{ name: "crank-claude-a-1", reason: "disabled", archived: true }]; },
    reclock: async (r) => { calls.push(["reclock", r]); return ["crank-claude-a-1"]; },
    log: async () => [],
  });
  assert.match(await controller.toggle(), /crank ON · 1 session\(s\) attached, 1 wait/);
  assert.equal(readProjectBlock(dir).enabled, true);
  assert.match(await controller.setInterval("1h"), /interval 1h · 1 live crank\(s\) re-clocked/);
  assert.equal(readProjectBlock(dir).interval, "1h");
  assert.match(await controller.setInterval(undefined), /interval 5m \(global default\)/);
  assert.equal(readProjectBlock(dir).interval, undefined);
  assert.match(await controller.toggle(), /crank OFF · 1 crank\(s\) ended/);
  assert.equal(readProjectBlock(dir).enabled, false);
  assert.deepEqual(calls.map((c) => c[0]), ["attach", "reclock", "reclock", "detach"]);
  const who = `--root ${dir} --project ctl`;
  assert.deepEqual(crank.calls().map((call) => call.args.join(" ")).filter((line) => line.startsWith("period")),
    [`period open --interval 5m ${who}`, `period open --interval 1h ${who}`, `period open --interval 5m ${who}`, `period close ${who}`],
    "every change is recorded, and a failing ledger never stops one");
  // The controller's own defaults: everything through the crank command, sessions apart from the log.
  const plain = createCrankController({ project: { root: dir, slug: "ctl" } });
  assert.match(await plain.setInterval("2h"), /interval 2h · 0 live/);
  await controller.toggle();
  assert.match(await plain.toggle(), /crank OFF · 0 crank/);
  const ok = await plain.read();
  assert.deepEqual([ok.sessionsReadable, ok.sessions, ok.log, ok.policy.globalInterval], [true, [], [], "5m"]);
  crank.answer({ sessions: { code: 1, stderr: "✗ candybar down\n" }, log: { code: 1 } });
  const view = await plain.read();
  crank.answer({});
  assert.equal(view.sessionsReadable, false);
  assert.equal(view.sessionsError, "candybar down");
  assert.deepEqual(view.log, []);
}

// ---------------------------------------------------------------------------
// The built CLI, end to end
// ---------------------------------------------------------------------------

const rs = await startThrowawayRedis();
let failed;
try {
  const which = (name) => spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8", env: hermeticEnv() }).stdout.trim();
  const bin = join(workspace, "bin");
  mkdirSync(bin, { recursive: true });
  for (const tool of ["env", "timeout", "redis-cli", "cat", "git"]) symlinkSync(which(tool), join(bin, tool));
  const alpha = project("alpha");
  const registry = join(workspace, "registry.yaml");
  writeFileSync(registry, `schema_version: 1\nprojects:\n  alpha:\n    name: Alpha Project\n    slug: alpha\n    repo_path: ${alpha}\n    source_artifacts: []\n    ticket_provider: {}\n    agents: {}\n`);
  const config = join(workspace, "config");
  const env = hermeticEnv({
    PATH: bin,
    HOME: workspace,
    XDG_CONFIG_HOME: config,
    GIT_CEILING_DIRECTORIES: workspace,
    NO_COLOR: "1",
    ZCRANK_REDIS_HOST: "127.0.0.1",
    ZCRANK_REDIS_PORT: String(rs.port),
    CRANK_BIN: crank.path,
    PJ_PROJECT_REGISTRY: registry,
  });
  const run = (args, opts = {}) => spawnSync(process.execPath, [pj, "crank", ...args], { cwd: opts.cwd ?? alpha, encoding: "utf8", timeout: 30_000, env: { ...env, ...(opts.env ?? {}) }, input: opts.input ?? "" });

  const down = { code: 1, stderr: "✗ Candybar is not reachable\n" };
  crank.answer({ sessions: down, detach: down, reclock: down });

  console.log("cli: status outside any crank config is OFF from the built-in default, and an unreachable Candybar is 'unknown', not 'none'");
  {
    const out = run(["status"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /crank · alpha {2}OFF \(built-in default\)/);
    assert.match(out.stdout, /interval {2}5m \(built-in default\)/);
    assert.match(out.stdout, /sessions unknown: Candybar unreadable/);
    assert.doesNotMatch(out.stdout, /no live crank sessions/);
    const json = JSON.parse(run(["status", "--json"]).stdout);
    assert.equal(json.sessions, null);
    assert.ok(json.sessionsError);
    assert.equal(json.policy.enabled, false);
  }

  console.log("cli: --global config writes crank.toml under XDG_CONFIG_HOME and the project inherits it");
  {
    assert.equal(run(["config", "set", "default_interval", "1h", "--global"]).status, 0);
    assert.equal(run(["enable", "--global"]).status, 0);
    const toml = readFileSync(join(config, "33god", "crank.toml"), "utf8");
    assert.match(toml, /default_interval = "1h"/);
    assert.match(toml, /enabled_by_default = true/);
    const json = JSON.parse(run(["status", "--json"]).stdout);
    assert.deepEqual([json.policy.enabled, json.policy.enabledSource, json.policy.interval, json.policy.intervalSource], [true, "global", "1h", "global"]);
    const bad = run(["config", "set", "default_interval", "90m", "--global"]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /not an interval/);
    assert.equal(run(["disable", "--global"]).status, 0);
    assert.match(readFileSync(join(config, "33god", "crank.toml"), "utf8"), /enabled_by_default = false/);
  }

  console.log("cli: enable --interval writes the block, turns the legacy tab switch off, and never prompts without a TTY");
  {
    rs.cli("HSET", "zcrank:tab:Alpha Project", "enabled", "1");
    const out = run(["enable", "--interval", "15m", "--no-attach"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /ON {2}alpha every 15m \(\.project\.json\)/);
    assert.match(out.stdout, /legacy tab switch zcrank:tab:Alpha Project turned off/);
    assert.equal(rs.cli("HGET", "zcrank:tab:Alpha Project", "enabled"), "0");
    assert.deepEqual(readProjectBlock(alpha), { enabled: true, interval: "15m" });
  }

  console.log("cli: config set/get/unset edit the project block; unknown keys are refused by name");
  {
    assert.equal(run(["config", "set", "prompt", "Finish PJAN-214, then stop"]).status, 0);
    assert.equal(run(["config", "set", "rules", "never force push; ask before deleting data"]).status, 0);
    assert.equal(run(["config", "get", "prompt"]).stdout.trim(), "Finish PJAN-214, then stop");
    assert.deepEqual(readProjectBlock(alpha).rules, ["never force push", "ask before deleting data"]);
    const status = run(["status"]).stdout;
    assert.match(status, /prompt {4}Finish PJAN-214, then stop \(\.project\.json\)/);
    assert.match(status, /rule {6}never force push/);
    assert.equal(run(["config", "unset", "rules"]).status, 0);
    assert.equal(readProjectBlock(alpha).rules, undefined);
    const unknown = run(["config", "set", "tab", "Alpha"]);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /unknown project key "tab"/);
  }

  console.log("cli: interval default drops the override and follows the global default");
  {
    const out = run(["interval", "default"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /interval 1h \(global crank\.toml\)/);
    assert.equal(readProjectBlock(alpha).interval, undefined);
  }

  console.log("cli: disable writes OFF first, so a Candybar that is down cannot leave the project ON");
  {
    const out = run(["disable"]);
    assert.equal(readProjectBlock(alpha).enabled, false, "the policy is OFF whatever Candybar said");
    assert.match(out.stdout, /OFF {2}alpha/);
    assert.equal(out.status, 1, "the unreachable Candybar is reported, not swallowed");
    assert.match(out.stderr, /Candybar is not reachable/);
  }
} catch (error) {
  failed = error;
} finally {
  await rs.stop();
}
if (failed) throw failed;
console.log("\nPJAN-214 crank v2: all green");
