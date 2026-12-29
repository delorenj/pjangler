import "./helpers/hermetic-suite.mjs";
// fleet.krebs-scope: every repo with a linked Plane board gets a Krebs scope.
//
// The rule is an orchestrator. Krebs decides who is eligible (`krebs coverage
// --repo <path> --json`); Flume hires (`flume hire pm --yes --skip-telegram`).
// Both are FAKES here, on KREBS_BIN / FLUME_BIN: no test reaches the real krebs,
// the real flume, ~/.hermes or Plane. (The hermetic harness pins
// PJ_SKIP_KREBS_SCOPE=1 for every other suite; this one unsets it.)
//
// What it holds:
//   1. audit: covered passes, exempt skips with Krebs's reason, uncovered is a
//      fixable warn, krebs missing or failing is a NON-fixable warn.
//   2. a project that binds no board never asks Krebs; legacy status never gates it.
//   3. migrate hires exactly once and applies only when Krebs then says covered,
//      whatever Flume's exit code (its closing machine-wide audit can be red).
//   4. a hire that does not produce coverage is blocked, with Flume's output.
//   5. --dry-run never runs flume. Exempt boards never hire.
//   6. pj init runs the same fix as an optional phase: a failing hire does not
//      fail init, a dry run or PJ_SKIP_KREBS_SCOPE=1 runs nothing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import YAML from "yaml";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";
import { createBmadInstallerFixture, createSkillPackFixture, createSkillexMiseFixture } from "./helpers/pack-fixture.mjs";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "dist", "index.js");
assert.ok(existsSync(cli), "dist/index.js is missing; run `npm run build` first");

const work = hermeticScratch("krebs-scope-");
after(() => rmSync(work, { recursive: true, force: true }));
process.env.GIT_CEILING_DIRECTORIES = work;

const BOARD = "11111111-2222-3333-4444-555555555555";

/**
 * A scratch dir with a fake krebs and a fake flume.
 *
 * krebs answers from state.json: `before` until the flume fake has "hired"
 * (the marker file), then `after`. flume logs its argv and cwd, prints a
 * machine-audit complaint like the real one, and acts per `flume`:
 *   hire       writes the PM into the repo, marks the hire, exits 0
 *   hire-red   same, but exits 1 (the machine-wide audit at the end)
 *   nothing    prints an error, exits 2, hires nobody
 */
function fakes(name, { before, after: afterAnswer, flume = "hire" }) {
  const dir = join(work, name);
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(dir, "state.json"), JSON.stringify({ before, after: afterAnswer, flume }));
  const krebs = join(bin, "krebs");
  writeFileSync(krebs, `#!${process.execPath}
const fs = require("node:fs");
const dir = ${JSON.stringify(dir)};
fs.appendFileSync(dir + "/krebs.log", JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
const state = JSON.parse(fs.readFileSync(dir + "/state.json", "utf8"));
const answer = fs.existsSync(dir + "/hired") ? state.after : state.before;
if (answer.crash) { process.stderr.write("krebs: registry exploded\\n"); process.exit(1); }
if (answer.garbage) { process.stdout.write("not json"); process.exit(0); }
process.stdout.write(JSON.stringify({ ok: true, entries: [answer] }));
`);
  const flumeBin = join(bin, "flume");
  writeFileSync(flumeBin, `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const dir = ${JSON.stringify(dir)};
fs.appendFileSync(dir + "/flume.log", JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
const mode = JSON.parse(fs.readFileSync(dir + "/state.json", "utf8")).flume;
if (mode === "nothing") {
  process.stdout.write("hire: template render failed\\n");
  process.stderr.write("Error: copier exited 1\\n");
  process.exit(2);
}
fs.mkdirSync(path.join(process.cwd(), "agents/hermes/pm"), { recursive: true });
fs.writeFileSync(path.join(process.cwd(), "agents/hermes/pm/role.yaml"), 'repo: "fixture"\\nrole: "pm"\\nagent_id: "fixture-pm"\\ndisplay_name: "Fixture PM"\\nprofile: "fixture-pm"\\n');
const manifestPath = path.join(process.cwd(), ".project.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.agents = { ...(manifest.agents ?? {}), "fixture-pm": { role: "pm", role_dir: "agents/hermes/pm", provisioning_state: "provisioned" } };
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\\n");
fs.writeFileSync(dir + "/hired", "");
process.stdout.write("hermes.bloodbank-toolsets: 14 issues\\n");
process.exit(mode === "hire-red" ? 1 : 0);
`);
  chmodSync(krebs, 0o755);
  chmodSync(flumeBin, 0o755);
  const log = (which) => {
    const file = join(dir, `${which}.log`);
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  };
  return {
    dir,
    bin,
    env: { PJ_SKIP_KREBS_SCOPE: undefined, KREBS_BIN: krebs, FLUME_BIN: flumeBin },
    krebsCalls: () => log("krebs"),
    flumeCalls: () => log("flume"),
  };
}

const UNCOVERED = { board: "FIX", status: "uncovered", agent: null, agents: [], reason: "no agents-registry row names board FIX" };
const COVERED = { board: "FIX", status: "covered", agent: "fixture-pm", agents: ["fixture-pm"], reason: "owned by fixture-pm" };

const linked = { type: "plane", workspace: "33god", identifier: "FIX", board_id: BOARD, state: "linked" };

function repoWith(name, manifest = {}) {
  const repo = join(work, name, "repo");
  mkdirSync(repo, { recursive: true });
  assert.equal(spawnSync("git", ["init", "-q", repo], { encoding: "utf8", env: hermeticEnv({ GIT_CEILING_DIRECTORIES: work }) }).status, 0);
  writeFileSync(join(repo, ".project.json"), `${JSON.stringify({ project_id: name, name, status: "active", ticket_provider: linked, ...manifest }, null, 2)}\n`);
  return repo;
}

function pj(name, env, args) {
  const dir = join(work, name);
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  const result = spawnSync(process.execPath, [cli, ...args, "--json", "--registry", join(dir, "registry.yaml")], {
    cwd: dir,
    env: hermeticEnv({ HOME: home, GIT_CEILING_DIRECTORIES: work, PATH: [join(dir, "bin"), "/usr/bin", "/bin"].join(":"), ...env }),
    encoding: "utf8",
  });
  assert.equal(result.error, undefined);
  let body;
  try { body = JSON.parse(result.stdout); }
  catch { assert.fail(`pj ${args.join(" ")} printed no JSON (exit ${result.status}):\n${result.stdout}\n${result.stderr}`); }
  return { body, result };
}

function audit(name, f) {
  const repo = join(work, name, "repo");
  const { body } = pj(name, f.env, ["audit", repo, "--rules", "fleet.krebs-scope"]);
  assert.equal(body.rules.length, 1, JSON.stringify(body));
  return body.rules[0];
}

const migrate = (name, f, ...extra) => pj(name, f.env, ["migrate", "fleet.krebs-scope", join(work, name, "repo"), ...extra]);

test("audit: a covered board passes and names the agent; Krebs is asked about this repo", () => {
  const repo = repoWith("covered");
  const f = fakes("covered", { before: COVERED, after: COVERED });
  const finding = audit("covered", f);
  assert.equal(finding.status, "pass", JSON.stringify(finding));
  assert.match(finding.summary, /board FIX has a Krebs scope \(fixture-pm\)/);
  assert.equal(finding.fixable, false);
  assert.deepEqual(f.krebsCalls().map((call) => call.argv), [["coverage", "--repo", realpathSync(repo), "--json"]]);
  assert.deepEqual(f.flumeCalls(), [], "an audit never hires");
});

test("audit: an exempt board is a skip carrying Krebs's reason, never fixable", () => {
  repoWith("exempt");
  const f = fakes("exempt", { before: { board: "TIKT", status: "exempt", reason: "board TIKT is out of scope (owner keeps its own lanes)" }, after: COVERED });
  const finding = audit("exempt", f);
  assert.equal(finding.status, "skip");
  assert.match(finding.summary, /exempt from Krebs: board TIKT is out of scope/);
  assert.equal(finding.fixable, false);
});

test("audit: an uncovered board is a fixable warn naming the board", () => {
  repoWith("uncovered");
  const f = fakes("uncovered", { before: UNCOVERED, after: COVERED });
  const finding = audit("uncovered", f);
  assert.equal(finding.status, "warn");
  assert.equal(finding.fixable, true);
  assert.equal(finding.summary, "no Krebs scope owns board FIX");
  assert.ok(finding.details.some((line) => /pj migrate fleet\.krebs-scope/.test(line)), JSON.stringify(finding.details));
});

test("audit: krebs missing, crashing or answering garbage is a NON-fixable warn", () => {
  repoWith("missing");
  const emptyBin = join(work, "missing", "bin");
  mkdirSync(emptyBin, { recursive: true });
  const none = audit("missing", { env: { PJ_SKIP_KREBS_SCOPE: undefined } });
  assert.equal(none.status, "warn", JSON.stringify(none));
  assert.equal(none.fixable, false);
  assert.match(none.summary, /could not tell whether a Krebs scope owns the board: krebs not found on PATH/);

  for (const [name, answer, pattern] of [
    ["crash", { crash: true }, /krebs coverage printed no JSON \(exit 1\)/],
    ["garbage", { garbage: true }, /krebs coverage printed no JSON \(exit 0\)/],
  ]) {
    repoWith(name);
    const finding = audit(name, fakes(name, { before: answer, after: answer }));
    assert.equal(finding.status, "warn", name);
    assert.equal(finding.fixable, false, name);
    assert.match(finding.summary, pattern, name);
  }
});

test("a project that binds no board never asks Krebs", () => {
  const cases = [
    ["noboard", { ticket_provider: { type: "plane", workspace: "33god", state: "planned" } }, /no board is linked/],
    ["noprovider", { ticket_provider: undefined }, /no board is linked/],
  ];
  for (const [name, manifest, summary] of cases) {
    const repo = repoWith(name, manifest);
    const f = fakes(name, { before: UNCOVERED, after: COVERED });
    const finding = audit(name, f);
    assert.equal(finding.status, "skip", name);
    assert.match(finding.summary, summary, name);
    assert.deepEqual(f.krebsCalls(), [], `${name}: krebs must not run`);
    const migrated = migrate(name, f);
    assert.equal(migrated.body.results[0].status, "skipped", name);
    assert.deepEqual(f.flumeCalls(), [], `${name}: flume must not run`);
    assert.equal(existsSync(join(repo, "agents")), false, name);
  }
});

test("PJAN-251: a legacy lifecycle status never exempts a linked board", () => {
  for (const status of [undefined, "planned", "active", "archived", "retired"]) {
    const name = `legacy-${status ?? "absent"}`;
    repoWith(name, { status });
    const f = fakes(name, { before: UNCOVERED, after: COVERED });
    assert.equal(audit(name, f).status, "warn", name);
    assert.equal(f.krebsCalls().length, 1, `${name}: krebs is asked`);
  }
});

test("migrate hires exactly once, then confirms coverage with Krebs", () => {
  const repo = repoWith("hire");
  const f = fakes("hire", { before: UNCOVERED, after: COVERED });
  const { body } = migrate("hire", f);
  const [result] = body.results;
  assert.equal(result.status, "applied", JSON.stringify(body));
  assert.match(result.summary, /hired fixture-pm: board FIX now has a Krebs scope/);
  assert.deepEqual(f.flumeCalls(), [{ argv: ["hire", "pm", "--yes", "--skip-telegram"], cwd: realpathSync(repo) }], "one hire, in the repo, telegram deferred");
  assert.ok(f.krebsCalls().length >= 2, "asked before and after the hire");
  const changed = result.changedFiles.map((file) => file.slice(realpathSync(repo).length + 1)).sort();
  assert.deepEqual(changed, [".project.json", "agents", "agents/hermes", "agents/hermes/pm", "agents/hermes/pm/role.yaml"]);
  assert.equal(body.ok, true);
  // And the repo now audits clean.
  assert.equal(audit("hire", f).status, "pass");
});

test("Flume's exit code is ignored when Krebs confirms the scope (its machine-wide audit can be red)", () => {
  repoWith("red");
  const f = fakes("red", { before: UNCOVERED, after: COVERED, flume: "hire-red" });
  const { body } = migrate("red", f);
  assert.equal(body.results[0].status, "applied", JSON.stringify(body));
  assert.match(body.results[0].details.join("\n"), /exit 1; confirmed by krebs coverage/);
  assert.equal(f.flumeCalls().length, 1);
});

test("a hire that does not produce coverage is blocked, with Flume's output", () => {
  const repo = repoWith("failed");
  const f = fakes("failed", { before: UNCOVERED, after: UNCOVERED, flume: "nothing" });
  const { body } = migrate("failed", f);
  const [result] = body.results;
  assert.equal(result.status, "blocked", JSON.stringify(body));
  assert.match(result.summary, /flume hire pm --yes --skip-telegram exited 2 and krebs coverage still does not show a scope/);
  const text = result.details.join("\n");
  assert.match(text, /hire: template render failed/);
  assert.match(text, /Error: copier exited 1/);
  assert.match(text, /krebs coverage: no agents-registry row names board FIX/);
  assert.equal(body.ok, false);
  assert.equal(f.flumeCalls().length, 1, "a failed hire is not retried");
  assert.equal(existsSync(join(repo, "agents")), false);

  // Flume that exits 0 without producing a row is just as blocked: success is the row.
  repoWith("liar");
  const liar = fakes("liar", { before: UNCOVERED, after: UNCOVERED, flume: "hire" });
  const lied = migrate("liar", liar).body.results[0];
  assert.notEqual(lied.status, "applied", JSON.stringify(lied));
  assert.match(lied.summary, /exited 0 and krebs coverage still does not show a scope/);
});

test("flume missing is blocked and says so", () => {
  repoWith("noflume");
  const f = fakes("noflume", { before: UNCOVERED, after: UNCOVERED });
  const { body } = migrate("noflume", { ...f, env: { ...f.env, FLUME_BIN: join(f.dir, "no-such-flume") } });
  assert.equal(body.results[0].status, "blocked");
  assert.match(body.results[0].summary, /not found on PATH \(set FLUME_BIN\)/);
});

test("--dry-run plans and never runs flume; an already-covered or exempt board never hires", () => {
  const repo = repoWith("dry");
  const f = fakes("dry", { before: UNCOVERED, after: COVERED });
  const { body } = migrate("dry", f, "--dry-run");
  assert.equal(body.dryRun, true);
  assert.equal(body.results[0].status, "applied");
  assert.match(body.results[0].summary, /would run `.*flume hire pm --yes --skip-telegram`/);
  assert.deepEqual(f.flumeCalls(), []);
  assert.equal(existsSync(join(repo, "agents")), false);

  for (const [name, answer, status] of [
    ["already", COVERED, "noop"],
    ["exempt-migrate", { board: "TIKT", status: "exempt", reason: "board TIKT is out of scope" }, "skipped"],
  ]) {
    repoWith(name);
    const g = fakes(name, { before: answer, after: answer });
    assert.equal(migrate(name, g).body.results[0].status, status, name);
    assert.deepEqual(g.flumeCalls(), [], `${name}: nothing to hire`);
  }
});

test("PJ_SKIP_KREBS_SCOPE=1 turns the rule off: no krebs, no flume", () => {
  repoWith("optout");
  const f = fakes("optout", { before: UNCOVERED, after: COVERED });
  const env = { ...f.env, PJ_SKIP_KREBS_SCOPE: "1" };
  assert.equal(audit("optout", { ...f, env }).status, "skip");
  assert.equal(migrate("optout", { ...f, env }).body.results[0].status, "skipped");
  assert.deepEqual([f.krebsCalls(), f.flumeCalls()], [[], []]);
});

// ---- pj init: the optional phase ----

const skillRegistry = join(work, "skill-registry");
createSkillPackFixture(skillRegistry);
const skillMise = createSkillexMiseFixture(work);
const bmadInstaller = createBmadInstallerFixture(skillRegistry);
const initHome = join(work, "init-home");
mkdirSync(join(initHome, ".cache", "pjangler"), { recursive: true });
writeFileSync(join(initHome, ".cache", "pjangler", "bmad-dist-tags.json"), JSON.stringify({ fetchedAt: Date.now(), distTags: { latest: "6.11.1-next.1", next: "6.11.1-next.1" } }));

const adapters = join(work, "adapters");
mkdirSync(adapters, { recursive: true });
writeFileSync(join(adapters, "plane.sh"), `#!/bin/sh
set -eu
[ "\${1:-}" = create_board ] || { echo "unexpected op: \${1:-}" >&2; exit 2; }
printf '{"board_id":"${BOARD}","identifier":"FIX","board_url":"https://plane.invalid/b"}\\n'
`);
chmodSync(join(adapters, "plane.sh"), 0o755);

/** A brand-new target: `pj init` renders the scaffold itself, which is the "create" mode the phase belongs to. */
function initTarget(name) {
  const dir = join(work, name, "target");
  const registry = join(work, `${name}-registry.yaml`);
  if (!existsSync(registry)) writeFileSync(registry, "schema_version: 1\nprojects: {}\n");
  return { dir, registry };
}

function init(name, f, { env = {}, extra = ["--apply"] } = {}) {
  const { dir, registry } = initTarget(name);
  const result = spawnSync(process.execPath, [cli, "init", name, "--target-dir", dir, "--registry", registry, ...extra, "-y", "--no-tui", "--json"], {
    cwd: work,
    encoding: "utf8",
    timeout: 600_000,
    maxBuffer: 32 * 1024 * 1024,
    env: hermeticEnv({
      HOME: initHome,
      XDG_STATE_HOME: join(work, "state"),
      XDG_CACHE_HOME: join(initHome, ".cache"),
      XDG_CONFIG_HOME: join(initHome, ".config"),
      HERMES_FLEET_ENV: join(initHome, ".hermes", "fleet.env"),
      GIT_CEILING_DIRECTORIES: work,
      PATH: `${f.bin}:${skillMise}:${process.env.PATH}`,
      SKILLEX_REGISTRY_ROOT: skillRegistry,
      PJ_SKILLS_REGISTRY_ROOT: skillRegistry,
      PJ_BMAD_INSTALLER: bmadInstaller,
      PJ_TICKET_PROVIDER_ADAPTERS: adapters,
      PLANE_API_KEY: "stub-plane-key-never-logged",
      ...f.env,
      ...env,
    }),
  });
  let body;
  try { body = JSON.parse(result.stdout); }
  catch { assert.fail(`pj init printed no JSON (exit ${result.status}):\n${result.stdout}\n${result.stderr}`); }
  return { body, result, dir, registry };
}

test("pj init gives the new project a Krebs scope, and persists the PM the hire wrote", () => {
  const f = fakes("init-ok", { before: UNCOVERED, after: COVERED });
  const { result, dir, registry } = init("init-ok", f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.deepEqual(f.flumeCalls(), [{ argv: ["hire", "pm", "--yes", "--skip-telegram"], cwd: realpathSync(dir) }], "exactly one hire, inside the new repo");
  assert.ok(existsSync(join(dir, "agents/hermes/pm/role.yaml")));
  const record = YAML.parse(readFileSync(registry, "utf8")).projects["init-ok"];
  assert.equal(record.ticket_provider.state, "linked");
  // PJAN-173: keyed by the agent id the hire wrote, never by the bare role.
  const pms = Object.entries(record.agents ?? {}).filter(([, agent]) => agent.role === "pm");
  assert.equal(pms.length, 1, `the registry record carries the hired PM: ${JSON.stringify(record.agents)}`);
  assert.notEqual(pms[0][0], "pm", "the PM is keyed by its agent id, not its role");
});

test("pj init: a hire that fails is an advisory, never an init failure or a rollback", () => {
  const f = fakes("init-fail", { before: UNCOVERED, after: UNCOVERED, flume: "nothing" });
  const { result, dir, registry } = init("init-fail", f);
  assert.equal(result.status, 0, `a failed hire must not fail init:\n${result.stdout}${result.stderr}`);
  assert.equal(f.flumeCalls().length, 1);
  assert.ok(existsSync(join(dir, ".project.json")), "the project is not rolled back");
  assert.equal(YAML.parse(readFileSync(registry, "utf8")).projects["init-fail"].ticket_provider.state, "linked");
  assert.match(result.stdout, /fleet\.krebs-scope/, "the advisory is reported");
});

test("Agent Session init enrols by default, the skip switch turns it off, and a failure is advisory", () => {
  for (const [name, skipped] of [["enroll-skip", true], ["enroll-fail", false]]) {
    const f = fakes(name, { before: UNCOVERED, after: COVERED });
    const marker = join(f.dir, "px-called");
    const px = join(f.dir, "fake-px");
    writeFileSync(px, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'called'); process.exit(1);\n`);
    chmodSync(px, 0o755);
    const result = init(name, f, { env: { PJ_SKIP_AGENT_ENROLLMENT: skipped ? "1" : undefined, PJ_SKIP_KREBS_SCOPE: "1", PX_BIN: px } });
    assert.equal(result.result.status, 0, result.result.stdout + result.result.stderr);
    assert.equal(existsSync(marker), !skipped);
    assert.match(result.result.stdout, skipped ? /Agent Session enrollment disabled by PJ_SKIP_AGENT_ENROLLMENT/ : /board\.agent-session-enrollment/);
  }
});

test("Agent Session init warns when px has no Agent Session identity for the workspace", () => {
  const f = fakes("enroll-na", { before: UNCOVERED, after: COVERED });
  const px = join(f.dir, "fake-px");
  writeFileSync(px, `#!${process.execPath}\nconsole.log(JSON.stringify({ok:true,applicable:false,reason:'no Agent Session identity for workspace other'}));\n`);
  chmodSync(px, 0o755);
  const result = init("enroll-na", f, { env: { PJ_SKIP_AGENT_ENROLLMENT: undefined, PJ_SKIP_KREBS_SCOPE: "1", PX_BIN: px } });
  assert.equal(result.result.status, 0, result.result.stdout + result.result.stderr);
  assert.match(result.result.stdout, /board\.agent-session-enrollment: Agent Session not enrolled on FIX: no Agent Session identity for workspace other/);
});

test("Agent Session init reconciles a newly linked board and a rerun, but not a dry run", () => {
  const f = fakes("enroll-success", { before: UNCOVERED, after: COVERED });
  const log = join(f.dir, "px.log"), px = join(f.dir, "fake-px");
  writeFileSync(px, `#!${process.execPath}\nconst fs=require('node:fs'); const log=${JSON.stringify(log)}; const manifest=JSON.parse(fs.readFileSync('.project.json','utf8')); fs.appendFileSync(log, JSON.stringify({argv:process.argv.slice(2),binding:manifest.ticket_provider})+'\\n'); console.log(JSON.stringify({ok:true,applied:true,user:{id:'agent'},boards:[{identifier:'FIX',project_id:${JSON.stringify(BOARD)},role:15,action:fs.readFileSync(log,'utf8').trim().split('\\n').length<=2?'created':'unchanged'}],verified:{boards:[{identifier:'FIX',project_id:${JSON.stringify(BOARD)}}]}}));\n`);
  chmodSync(px, 0o755);
  const env = { PJ_SKIP_AGENT_ENROLLMENT: undefined, PJ_SKIP_KREBS_SCOPE: "1", PX_BIN: px };
  const first = init("enroll-success", f, { env });
  assert.equal(first.result.status, 0, first.result.stdout + first.result.stderr);
  const calls = () => readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(calls()[0].argv, ["identity", "enroll", "--agent-session", "--workspace", "33god", "--board", BOARD, "--apply", "--json"]);
  assert.deepEqual(calls()[1].argv, ["identity", "ensure-owner", "--workspace", "33god", "--board", BOARD, "--apply", "--json"]);
  assert.equal(calls()[0].binding.board_id, BOARD);
  assert.equal(calls()[0].binding.state, "linked");
  const second = init("enroll-success", f, { env });
  assert.equal(second.result.status, 0, second.result.stdout + second.result.stderr);
  assert.equal(calls().length, 4);
  assert.match(second.result.stdout, /Agent Session membership unchanged/);
  assert.match(second.result.stdout, /Operator membership unchanged/);
  const dry = init("enroll-success", f, { env, extra: ["--dry-run"] });
  assert.equal(dry.result.status, 0, dry.result.stdout + dry.result.stderr);
  assert.equal(calls().length, 4, "dry run does not call px");
});

test("pj init: PJ_SKIP_KREBS_SCOPE=1, a dry run and an exempt board run no hire", () => {
  const skip = fakes("init-skip", { before: UNCOVERED, after: COVERED });
  const skipped = init("init-skip", skip, { env: { PJ_SKIP_KREBS_SCOPE: "1" } });
  assert.equal(skipped.result.status, 0, `${skipped.result.stdout}${skipped.result.stderr}`);
  assert.deepEqual([skip.flumeCalls(), skip.krebsCalls()], [[], []]);

  const dry = fakes("init-dry", { before: UNCOVERED, after: COVERED });
  const preview = init("init-dry", dry, { extra: ["--dry-run"] });
  assert.equal(preview.result.status, 0, `${preview.result.stdout}${preview.result.stderr}`);
  assert.deepEqual(dry.flumeCalls(), [], "an init preview hires nobody");

  const exempt = fakes("init-exempt", { before: { board: "TIKT", status: "exempt", reason: "out of scope" }, after: COVERED });
  const run = init("init-exempt", exempt);
  assert.equal(run.result.status, 0, `${run.result.stdout}${run.result.stderr}`);
  assert.deepEqual(exempt.flumeCalls(), [], "Krebs said exempt, so nothing is hired");
});
