import "./helpers/hermetic-suite.mjs";
// project.no-lifecycle-status (PJAN-251): the planned/active/archived project status is retired.
//
// What it holds:
//   1. a manifest without `status` passes; with one (any value, any type) it is a fixable fail.
//   2. migrate removes ONLY the top-level key: ticket_provider.state, notebook and agent states survive,
//      key order is kept, and the rule then passes.
//   3. a second migrate is a noop and leaves the file byte-identical.
//   4. --dry-run reports the change and writes nothing.
//   5. a missing or unparseable manifest is skipped, never rewritten (sot.project-json owns it).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "dist", "index.js");
assert.ok(existsSync(cli), "dist/index.js is missing; run `npm run build` first");

const work = hermeticScratch("pjan-251-");
after(() => rmSync(work, { recursive: true, force: true }));
process.env.GIT_CEILING_DIRECTORIES = work;

const RULE = "project.no-lifecycle-status";

let n = 0;
function repo(manifest) {
  const dir = join(work, `repo-${++n}`);
  mkdirSync(dir, { recursive: true });
  assert.equal(spawnSync("git", ["init", "-q", dir], { encoding: "utf8", env: hermeticEnv({ GIT_CEILING_DIRECTORIES: work }) }).status, 0);
  if (manifest !== undefined) writeFileSync(join(dir, ".project.json"), typeof manifest === "string" ? manifest : `${JSON.stringify(manifest, null, 2)}\n`);
  return dir;
}

function pj(args) {
  const home = join(work, "home");
  mkdirSync(home, { recursive: true });
  const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
    cwd: work,
    env: hermeticEnv({ HOME: home, GIT_CEILING_DIRECTORIES: work, NO_COLOR: "1" }),
    encoding: "utf8",
  });
  assert.equal(result.error, undefined);
  try { return JSON.parse(result.stdout); }
  catch { return assert.fail(`pj ${args.join(" ")} printed no JSON (exit ${result.status}):\n${result.stdout}\n${result.stderr}`); }
}

const audit = (dir) => {
  const body = pj(["audit", dir, "--rules", RULE]);
  assert.equal(body.rules.length, 1, JSON.stringify(body));
  return body.rules[0];
};
const migrate = (dir, ...flags) => {
  const body = pj(["migrate", RULE, dir, ...flags]);
  const result = body.results.find((r) => r.id === RULE);
  assert.ok(result, JSON.stringify(body));
  return result;
};

const legacy = {
  project_name: "Legacy",
  project_id: "legacy",
  status: "planned",
  repo_path: "/somewhere",
  ticket_provider: { type: "plane", workspace: "33god", identifier: "LEG", board_id: "b-1", state: "planned" },
  notebook: { binding: { state: "planned" } },
  agents: { pm: { role: "pm", provisioning_state: "planned" } },
};

test("no status passes; a legacy status of any value is a fixable fail", () => {
  const { status: _drop, ...clean } = legacy;
  assert.equal(audit(repo(clean)).status, "pass");
  for (const value of ["planned", "active", "archived", 7, null]) {
    const finding = audit(repo({ ...legacy, status: value }));
    assert.equal(finding.status, "fail", String(value));
    assert.equal(finding.fixable, true, String(value));
  }
});

test("migrate removes only the top-level status, keeps order, then passes", () => {
  const dir = repo(legacy);
  const result = migrate(dir);
  assert.equal(result.status, "applied");
  assert.deepEqual(result.changedFiles, [join(dir, ".project.json")]);
  const text = readFileSync(join(dir, ".project.json"), "utf8");
  const after = JSON.parse(text);
  assert.equal(Object.hasOwn(after, "status"), false);
  assert.deepEqual(Object.keys(after), ["project_name", "project_id", "repo_path", "ticket_provider", "notebook", "agents"]);
  assert.equal(after.ticket_provider.state, "planned", "ticket_provider.state is a different lifecycle");
  assert.equal(after.notebook.binding.state, "planned");
  assert.equal(after.agents.pm.provisioning_state, "planned");
  assert.ok(text.endsWith("}\n"));
  assert.equal(audit(dir).status, "pass");
});

test("a second migrate is a noop and byte-identical", () => {
  const dir = repo(legacy);
  migrate(dir);
  const before = readFileSync(join(dir, ".project.json"));
  const second = migrate(dir);
  assert.equal(second.status, "noop");
  assert.deepEqual(readFileSync(join(dir, ".project.json")), before);
});

test("dry run reports the change and writes nothing", () => {
  const dir = repo(legacy);
  const before = readFileSync(join(dir, ".project.json"));
  const result = migrate(dir, "--dry-run");
  assert.equal(result.status, "applied");
  assert.deepEqual(readFileSync(join(dir, ".project.json")), before);
  assert.equal(audit(dir).status, "fail");
});

test("the retired registry status command is rejected without contacting a registry", () => {
  const result = spawnSync(process.execPath, [cli, "migrate-project-status", "--registry", "http://127.0.0.1:9", "--apply"], {
    cwd: work,
    env: hermeticEnv({ HOME: work, GIT_CEILING_DIRECTORIES: work, NO_COLOR: "1" }),
    encoding: "utf8",
  });
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unknown command.*migrate-project-status/i);
});

test("a missing or unparseable manifest is skipped and never rewritten", () => {
  assert.equal(audit(repo()).status, "skip");
  const dir = repo("{ not json");
  assert.equal(audit(dir).status, "skip");
  assert.equal(migrate(dir).status, "skipped");
  assert.equal(readFileSync(join(dir, ".project.json"), "utf8"), "{ not json");
});
