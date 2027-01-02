import "./helpers/hermetic-suite.mjs";
// PJAN-263: `pj rebind` moves a project to another Plane board, and every copy
// of the binding with it.
//
// Plane and the registry service are stub PROCESSES (the CLI runs under
// spawnSync, which blocks this event loop); px, mise and the board adapter are
// stub commands that log their arguments. Nothing here touches a real board,
// registry or identity.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "dist", "index.js");
const STAMP = "2026-01-01T00:00:00.000Z";
const children = [];
let failures = 0;

async function check(label, body) {
  try {
    await body();
    console.log(`  ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.log(`  FAIL ${label}: ${error?.message ?? error}`);
  }
}

const scratch = hermeticScratch("pj-rebind-");
const home = join(scratch, "home");
const pxLog = join(scratch, "px.jsonl");
const pxFail = join(scratch, "px-fail");
const miseLog = join(scratch, "mise.log");
const binDir = join(scratch, "bin");
const adapters = join(scratch, "adapters");
for (const dir of [home, binDir, adapters, join(home, ".hermes"), join(home, "code", "33GOD", "candystore")]) mkdirSync(dir, { recursive: true });

const id = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OLD = id(1), NEW = id(2), ARCHIVED = id(3), OTHER = id(4), LAB = id(5), ELSEWHERE = id(6), SHARED = id(7), SVC_OLD = id(8), SVC_NEW = id(9), FRESH = id(10), LEAVE = id(11);

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

const script = (name, source) => { const path = join(scratch, name); writeFileSync(path, source); return path; };
const command = (dir, name, source) => { const path = join(dir, name); writeFileSync(path, source); chmodSync(path, 0o755); return path; };

async function startStub(path, args = []) {
  const child = spawn(process.execPath, [path, ...args], { stdio: ["ignore", "pipe", "inherit"], env: hermeticEnv() });
  children.push(child);
  const port = await new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`${path} never reported a port`)), 10_000);
    child.stdout.once("data", (chunk) => { clearTimeout(timer); done(String(chunk).trim()); });
    child.once("error", fail);
  });
  return `http://127.0.0.1:${port}`;
}

const planeBase = await startStub(script("plane-stub.mjs", `import { createServer } from "node:http";
const boards = {
  "33god": [
    { id: "${OLD}", identifier: "ACME", name: "Acme" },
    { id: "${NEW}", identifier: "ACMN", name: "Acme Next" },
    { id: "${ARCHIVED}", identifier: "ARCH", name: "Retired", archived_at: "2025-01-01T00:00:00Z" },
    { id: "${OTHER}", identifier: "OTHR", name: "Somebody Else" },
    { id: "${ELSEWHERE}", identifier: "ELSE", name: "Elsewhere" },
    { id: "${SHARED}", identifier: "SHAR", name: "Shared" },
    { id: "${SVC_OLD}", identifier: "SVCO", name: "Service Old" },
    { id: "${SVC_NEW}", identifier: "SVCN", name: "Service New" },
    { id: "${FRESH}", identifier: "FRSH", name: "Fresh" },
    { id: "${LEAVE}", identifier: "LEAV", name: "Leaver" },
  ],
  lab: [{ id: "${LAB}", identifier: "ACME", name: "Acme Lab" }],
};
let created = 0;
let requests = 0;
createServer((request, response) => {
  const send = (status, body) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(body)); };
  if (request.url === "/__state") return send(200, { boards, created, requests });
  requests += 1;
  const list = /^\\/api\\/v1\\/workspaces\\/([^/]+)\\/projects\\//.exec(request.url ?? "");
  const workspace = list && boards[list[1]];
  if (!workspace) return send(404, {});
  if (request.method === "GET") return send(200, { results: workspace, next_page_results: false });
  if (request.method !== "POST") return send(405, {});
  let raw = "";
  request.on("data", (chunk) => { raw += chunk; });
  request.on("end", () => {
    created += 1;
    const board = { id: "bbbbbbbb-0000-4000-8000-" + String(created).padStart(12, "0"), ...JSON.parse(raw) };
    workspace.push(board);
    send(201, board);
  });
}).listen(0, "127.0.0.1", function () { console.log(this.address().port); });
`));

const registryStub = script("registry-stub.mjs", `import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
let record = null;
const log = { indexed: 0, puts: 0 };
function index(path) {
  const m = JSON.parse(readFileSync(path, "utf8"));
  record = { ...m, slug: m.project_id, name: m.project_name, description: "", repo_path: dirname(path), source_artifacts: [],
    template: { commonproject: { enabled: true, primary_language: "python" } }, agents: {}, created_at: "${STAMP}", updated_at: "${STAMP}" };
}
index(process.argv[2]);
createServer((request, response) => {
  const send = (status, body) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(body)); };
  if (request.url === "/__state") return send(200, log);
  if (request.method === "GET" && request.url === "/v1/registry") return send(200, { schema_version: 1, projects: { [record.project_id]: record } });
  if (request.method === "POST" && request.url === "/v1/index") {
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => { log.indexed += 1; index(JSON.parse(raw).manifest_path); send(200, { ok: true }); });
    return;
  }
  if (request.method === "PUT") log.puts += 1;
  send(404, {});
}).listen(0, "127.0.0.1", function () { console.log(this.address().port); });
`);

// The board adapter's contract: create_board NAME KEY DESCRIPTION, JSON on the last line.
const creator = script("create-board.mjs", `const [, , , name, identifier] = process.argv;
const url = process.env.PLANE_BASE + "/api/v1/workspaces/" + process.env.PLANE_WORKSPACE + "/projects/";
if (name === "Cannot Create") { console.error("Plane said no"); process.exit(1); }
const board = await (await fetch(url, { method: "POST", body: JSON.stringify({ name, identifier }) })).json();
console.log(JSON.stringify({ board_id: board.id, identifier: board.identifier, created: true }));
`);
command(adapters, "plane.sh", `#!/bin/sh\nexec "${process.execPath}" "${creator}" "$@"\n`);

// px: logs argv, confirms what it was asked for, and refuses a mailbox named in px-fail.
command(binDir, "px", `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(pxLog)}, JSON.stringify(args) + "\\n");
const value = (flag) => args[args.indexOf(flag) + 1];
if (args[0] === "schema") { console.log(JSON.stringify({ ok: true, states: { created: ["Review"] } })); process.exit(0); }
if (args.includes("--email") && existsSync(${JSON.stringify(pxFail)})) { console.log(JSON.stringify({ ok: false, error: "no seat left" })); process.exit(1); }
const board = args.includes("--admin-board") ? value("--admin-board") : value("--board");
console.log(JSON.stringify({ ok: true, applied: true, user: { id: "u1" }, boards: [{ project_id: board, role: 20, action: "created" }], verified: { boards: [{ project_id: board }] } }));
`);
command(binDir, "mise", `#!/bin/sh\necho "$PWD :: $*" >> "${miseLog}"\n`);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const projects = {};
const dirs = {};
const plane = (boardId, identifier, extra = {}) => ({
  type: "plane", workspace: "33god", identifier, identifier_source: "provider", identifier_fetched_at: STAMP,
  board_id: boardId, board_confirmed_at: STAMP, state: "linked", ...extra,
});

function makeProject(slug, name, ticket_provider, { indexed = true } = {}) {
  const dir = join(scratch, "repos", slug);
  mkdirSync(join(dir, ".git"), { recursive: true });
  dirs[slug] = dir;
  writeFileSync(join(dir, ".project.json"), `${JSON.stringify({
    project_id: slug, project_name: name, project_description: "fixture", x_unknown: { keep: [1, 2, 3] }, ticket_provider, agents: {},
  }, null, 2)}\n`);
  if (indexed) {
    projects[slug] = {
      name, slug, repo_path: dir, description: "fixture", source_artifacts: [],
      template: { commonproject: { enabled: true, primary_language: "python" } },
      ticket_provider: { ...ticket_provider }, agents: {}, created_at: STAMP, updated_at: STAMP,
    };
  }
  return dir;
}

const acme = makeProject("acme", "Acme", plane(OLD, "ACME", { board_url: `https://plane.invalid/33god/projects/${OLD}/issues/`, x_provider: "keep" }));
makeProject("other", "Other", plane(OTHER, "OTHR"));
makeProject("trello", "Trello", { type: "trello", workspace: "", identifier: "TREL", identifier_source: "proposed", board_id: "abc123", board_confirmed_at: STAMP, state: "linked" });
const fresh = makeProject("fresh", "Fresh", { type: "plane", workspace: "33god", identifier: "FRSH", identifier_source: "proposed", board_id: "", state: "planned" });
makeProject("game", "Game", plane(SHARED, "SHAR", { scope_label: "repo:game", scope_default: true }));
makeProject("forge", "Forge", plane(SHARED, "SHAR", { scope_label: "repo:forge" }));
makeProject("joiner", "Joiner", plane(id(20), "JOIN"));
const service = makeProject("svc", "Service", plane(SVC_OLD, "SVCO"), { indexed: false });

writeFileSync(join(acme, "AGENTS.md"), [
  "# Acme", "", "Board:  Acme (ACME)", `Plane:  https://plane.invalid/33god/projects/${OLD}/issues/`,
  `History: board ${OLD} was the first one.`, "",
].join("\n"));

const roleDir = (repo, role) => join(repo, "agents", "hermes", role);
function makeRole(repo, role, text) {
  mkdirSync(join(roleDir(repo, role), ".scripts"), { recursive: true });
  writeFileSync(join(roleDir(repo, role), "role.yaml"), text);
}
makeRole(acme, "pm", [
  "# keep this comment",
  'agent_id: "acme-pm"',
  "company_identity:",
  '  email: "acme-pm@agents.example.test"',
  "  bindings:",
  "    plane:",
  '      credential_ref: "ref-acme-pm"',
  '      instance: "https://plane.invalid/33god"',
  "plane:",
  '  workspace: "33god"  # the workspace',
  '  identifier: "ACME"',
  `  project_id: "${OLD}"`,
  "ticket_provider:",
  '  type: "plane"',
  `  board_id: '${OLD}'`,
  `  project: "${OLD}"`,
  `  board_url: "https://plane.invalid/33god/projects/${OLD}/issues/"`,
  "other: [a, b]",
  "",
].join("\n"));
writeFileSync(join(roleDir(acme, "pm"), ".scripts", ".plane-project-id"), `${OLD}\n`);
const ELSEWHERE_ROLE = `agent_id: "acme-guest"\nplane:\n  identifier: "ELSE"\n  project_id: "${ELSEWHERE}"\n`;
makeRole(acme, "guest", ELSEWHERE_ROLE);
// Some role files give the board's key only; its id is in the scaffold's file.
makeRole(dirs.game, "pm", 'agent_id: "game-pm"\ncompany_identity:\n  email: "game-pm@agents.example.test"\n  bindings:\n    plane:\n      credential_ref: "ref-game-pm"\nplane:\n  workspace: "33god"\n  identifier: "SHAR"\n');
writeFileSync(join(roleDir(dirs.game, "pm"), ".scripts", ".plane-project-id"), `${SHARED}\n`);

const fleetPath = join(home, ".hermes", "agents-registry.yaml");
writeFileSync(fleetPath, [
  "# the fleet", "agents:",
  "  acme-pm:", "    repo: acme", `    project_path: ${acme}`, "    plane:", "      workspace: 33god", `      project_id: ${OLD}`, "      identifier: ACME", "      scope_label: repo:acme", "      role: keep-me",
  "  acme-guest:", "    repo: acme", `    project_path: ${acme}`, "    plane:", "      workspace: 33god", `      project_id: ${ELSEWHERE}`, "      identifier: ELSE",
  "  game-pm:", "    repo: game", `    project_path: ${dirs.game}`, "    plane:", "      workspace: 33god", `      project_id: ${SHARED}`, "      identifier: SHAR", "      scope_label: repo:game",
  "",
].join("\n"));

const registry = join(scratch, "registry.yaml");
writeFileSync(registry, YAML.stringify({ schema_version: 1, projects }, { lineWidth: 0 }));

function cli(args, { env = {}, cwd = scratch } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    env: hermeticEnv({
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_STATE_HOME: join(scratch, "state"),
      HERMES_FLEET_ENV: join(home, ".hermes", "fleet.env"),
      PLANE_BASE: planeBase,
      PLANE_API_KEY: "stub",
      PJ_TICKET_PROVIDER_ADAPTERS: adapters,
      PJ_SKIP_AGENT_ENROLLMENT: "",
      PATH: `${binDir}:${process.env.PATH}`,
      ...env,
    }),
    maxBuffer: 32 * 1024 * 1024,
  });
}

const read = (path) => readFileSync(path, "utf8");
const rebind = (args, options) => cli(["rebind", ...args, "--registry", registry, "--json"], options);
const doc = (run) => { try { return JSON.parse(run.stdout); } catch { throw new Error(`no JSON (exit ${run.status}): ${run.stdout}${run.stderr}`); } };
const planeState = async () => (await fetch(`${planeBase}/__state`)).json();
const manifestOf = (dir) => JSON.parse(read(join(dir, ".project.json")));
const rowOf = (slug) => YAML.parse(read(registry)).projects[slug];
const fleet = () => YAML.parse(read(fleetPath)).agents;
const pxCalls = () => (existsSync(pxLog) ? read(pxLog).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
const steps = (result) => Object.fromEntries(result.steps.map((step) => [step.step, step.status]));
const snapshot = () => [
  registry, fleetPath, join(acme, "AGENTS.md"), join(roleDir(acme, "pm"), "role.yaml"), join(roleDir(acme, "pm"), ".scripts", ".plane-project-id"),
  ...Object.values(dirs).map((dir) => join(dir, ".project.json")),
].map(read);

console.log("pj rebind (PJAN-263)");
try {
  await check("refusals: the right code, no write, no px call, no board created", async () => {
    const before = snapshot();
    const cases = [
      [["acme"], "board_not_found", /run|acme/, { cwd: acme }],
      [[], "bad_usage", /--create/],
      [["acme", NEW, "--create", "X", "XX"], "bad_usage", /not both/],
      [["acme", "--create", "Only Name"], "bad_usage", /its key/],
      [["acme", "--create", "Name", "TOO-LONG"], "invalid_key", /letters and digits/],
      [["nope", NEW], "unknown_project", /nope/],
      [["acme", id(99)], "board_not_found", /--workspace/],
      [["acme", LAB], "board_not_found", /33god/],
      [["acme", ARCHIVED], "board_archived", /Retired/],
      [["acme", OTHER], "identity_collision", /other already uses that board/],
      [["joiner", SHARED], "identity_collision", /scope_label/],
      [["trello", NEW], "provider_not_plane", /trello/],
      [["acme", "--create", "Acme Next", "ACNX"], "identity_collision", new RegExp(`pj rebind acme ${NEW}`)],
      [["acme", "--create", "Brand New", "OTHR"], "identity_collision", /already belongs/],
      [["acme", "--create", "Retired", "ARCH"], "board_archived", /archived/],
      [["acme", NEW], "provider_unreachable", /Plane/, { env: { PLANE_BASE: "http://127.0.0.1:1" } }],
      [[NEW], "unknown_project", /pass the project ID first/],
    ];
    for (const [args, code, text, options] of cases) {
      const run = rebind([...args, "--apply"], options);
      const result = doc(run);
      assert.equal(run.status, 1, `${args.join(" ")} must be refused`);
      assert.equal(result.code, code, `${args.join(" ")}: ${result.error}`);
      assert.match(result.error, text);
    }
    assert.deepEqual(snapshot(), before);
    assert.deepEqual(pxCalls(), []);
    assert.equal((await planeState()).created, 0);
  });

  await check("a dry run lists every step, writes nothing and calls neither px nor the adapter", async () => {
    const before = snapshot();
    const run = cli(["rebind", "acme", NEW, "--registry", registry]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /Would rebind/);
    assert.match(run.stdout, /dry run/);
    for (const step of ["board", "manifest", "registry", "board.schema", "board-members", "employees", "fleet-registry", "role.yaml", "AGENTS.md", "candystore"]) {
      assert.ok(run.stdout.includes(step), `plan lists ${step}`);
    }
    const create = doc(rebind(["acme", "--create", "Brand-New", "brnd"]));
    assert.equal(create.ok, true, create.error);
    assert.deepEqual(create.after, { workspace: "33god", boardId: "", identifier: "BRND", name: "Brand New" });
    assert.equal(steps(create).board, "planned");
    assert.deepEqual(snapshot(), before);
    assert.deepEqual(pxCalls(), []);
    assert.equal(existsSync(miseLog), false);
    assert.equal((await planeState()).created, 0);
  });

  await check("a PM px cannot enrol keeps its tickets where it can read them, and the run says so", () => {
    writeFileSync(pxFail, "");
    const run = rebind(["acme", NEW, "--apply"]);
    const result = doc(run);
    assert.equal(run.status, 1);
    assert.equal(result.code, "step_failed");
    assert.match(result.error, /no seat left.*re-run the same command/);
    assert.deepEqual(steps(result), {
      board: "already", manifest: "done", registry: "done", "board.schema": "done", "board-members": "done", employees: "failed",
      "fleet-registry": "blocked", "role.yaml": "done", "AGENTS.md": "done", candystore: "done",
    });
    assert.equal(fleet()["acme-pm"].plane.project_id, OLD);
  });

  await check("the manifest and the registry carry the new binding and keep everything else", () => {
    const manifest = manifestOf(acme);
    const provider = manifest.ticket_provider;
    assert.deepEqual(manifest.x_unknown, { keep: [1, 2, 3] });
    assert.equal(provider.board_id, NEW);
    assert.equal(provider.identifier, "ACMN");
    assert.equal(provider.workspace, "33god");
    assert.equal(provider.state, "linked");
    assert.equal(provider.identifier_source, "provider");
    assert.equal(provider.x_provider, "keep");
    assert.equal("board_url" in provider, false, "a link to the old board must not survive");
    const { at, ...from } = manifest.rebound_from;
    assert.ok(Date.parse(at));
    assert.deepEqual(from, { board_id: OLD, workspace: "33god", identifier: "ACME" });
    assert.equal(rowOf("acme").ticket_provider.board_id, NEW);
    assert.equal(rowOf("acme").ticket_provider.identifier, "ACMN");
    assert.equal(rowOf("other").ticket_provider.board_id, OTHER);
  });

  await check("role.yaml changes only its recorded board fields; a role on another board is left alone", () => {
    const text = read(join(roleDir(acme, "pm"), "role.yaml"));
    assert.match(text, /^# keep this comment$/m);
    assert.match(text, /workspace: "33god" {2}# the workspace/);
    const role = YAML.parse(text);
    assert.deepEqual(role.plane, { workspace: "33god", identifier: "ACMN", project_id: NEW });
    assert.equal(role.ticket_provider.board_id, NEW);
    assert.equal(role.ticket_provider.project, NEW);
    assert.ok(role.ticket_provider.board_url.includes(NEW));
    assert.equal(text.includes(OLD), false);
    assert.equal(read(join(roleDir(acme, "pm"), ".scripts", ".plane-project-id")), `${NEW}\n`);
    assert.equal(read(join(roleDir(acme, "guest"), "role.yaml")), ELSEWHERE_ROLE);
  });

  await check("AGENTS.md gets the new board line and link, and its prose stays", () => {
    const text = read(join(acme, "AGENTS.md"));
    assert.match(text, /^Board: {2}Acme Next \(ACMN\)$/m);
    assert.ok(text.includes(`Plane:  https://plane.invalid/33god/projects/${NEW}/issues/`));
    assert.ok(text.includes(`History: board ${OLD} was the first one.`));
  });

  await check("running it again finishes the move: the PM is enrolled, then the fleet routes to it", () => {
    rmSync(pxFail);
    writeFileSync(pxLog, "");
    const result = doc(rebind(["acme", NEW, "--apply"]));
    assert.equal(result.ok, true, result.error);
    assert.equal(result.resumed, true);
    assert.equal(result.before.boardId, OLD);
    const status = steps(result);
    for (const step of ["board", "manifest", "registry", "role.yaml", "AGENTS.md"]) assert.equal(status[step], "already", step);
    assert.equal(status.employees, "done");
    assert.equal(status["fleet-registry"], "done");
    assert.deepEqual(fleet()["acme-pm"].plane, { workspace: "33god", project_id: NEW, identifier: "ACMN", role: "keep-me" });
    assert.equal(fleet()["acme-guest"].plane.project_id, ELSEWHERE);
    assert.match(read(fleetPath), /^# the fleet$/m);
    assert.ok(result.warnings.some((line) => line.includes("acme-guest")));
    assert.deepEqual(pxCalls(), [
      ["schema", "import", "--json", "--board", NEW, "--workspace", "33god"],
      ["identity", "enroll", "--agent-session", "--workspace", "33god", "--board", NEW, "--apply", "--json"],
      ["identity", "ensure-owner", "--workspace", "33god", "--board", NEW, "--apply", "--json"],
      ["identity", "enroll", "--email", "acme-pm@agents.example.test", "--workspace", "33god", "--admin-board", NEW, "--key-ref", "ref-acme-pm", "--apply", "--json"],
    ]);
  });

  await check("--create makes the board once, adopts the default state on it alone, and a re-run reuses it", async () => {
    writeFileSync(pxLog, "");
    const first = doc(rebind(["acme", "--create", "Acme Lab Two", "ALAB", "--workspace", "lab", "--apply"]));
    assert.equal(first.ok, true, first.error);
    assert.equal(first.created, true);
    const made = (await planeState()).boards.lab.find((board) => board.identifier === "ALAB");
    assert.equal(first.after.boardId, made.id);
    assert.equal(manifestOf(acme).ticket_provider.workspace, "lab");
    assert.equal(manifestOf(acme).rebound_from.board_id, NEW);
    assert.equal(fleet()["acme-pm"].plane.workspace, "lab");
    assert.equal(YAML.parse(read(join(roleDir(acme, "pm"), "role.yaml"))).plane.workspace, "lab");
    assert.ok(first.warnings.some((line) => line.includes("bindings.plane.instance") && line.includes("lab")), "Flume's own line is named, not written");
    assert.ok(read(join(roleDir(acme, "pm"), "role.yaml")).includes('instance: "https://plane.invalid/33god"'));
    assert.ok(pxCalls()[0].includes("--adopt-default"));
    writeFileSync(pxLog, "");
    const again = doc(rebind(["acme", "--create", "Acme Lab Two", "alab", "--workspace", "lab", "--apply"]));
    assert.equal(again.ok, true, again.error);
    assert.equal(again.created, false);
    assert.equal(again.resumed, true);
    assert.equal(pxCalls()[0].includes("--adopt-default"), false);
    assert.equal((await planeState()).created, 1);
  });

  await check("a board that cannot be created leaves the project where it was", () => {
    const before = snapshot();
    const run = rebind(["acme", "--create", "Cannot Create", "NOPE", "--apply"]);
    const result = doc(run);
    assert.equal(run.status, 1);
    assert.equal(steps(result).board, "failed");
    assert.match(result.error, /Plane said no/);
    assert.ok(result.steps.slice(1).every((step) => step.status === "blocked"));
    assert.deepEqual(snapshot(), before);
  });

  await check("one argument is the board for the repo you stand in; a project without a board gets its first", () => {
    const result = doc(rebind([FRESH, "--apply"], { cwd: fresh }));
    assert.equal(result.ok, true, result.error);
    assert.equal(result.project, "fresh");
    assert.equal(manifestOf(fresh).ticket_provider.board_id, FRESH);
    assert.equal("rebound_from" in manifestOf(fresh), false);
    assert.equal(steps(result).employees, "skipped");
  });

  await check("leaving a shared board drops this project's label there, and only its own", () => {
    writeFileSync(pxLog, "");
    const result = doc(rebind(["game", LEAVE, "--apply"]));
    assert.equal(result.ok, true, result.error);
    assert.equal(steps(result).employees, "done", "a role that gives only the key is still this board's");
    assert.ok(pxCalls().some((call) => call.includes("game-pm@agents.example.test") && call.includes(LEAVE)));
    const role = YAML.parse(read(join(roleDir(dirs.game, "pm"), "role.yaml"))).plane;
    assert.deepEqual(role, { workspace: "33god", identifier: result.after.identifier }, "no id is added to a file that kept none");
    assert.equal(read(join(roleDir(dirs.game, "pm"), ".scripts", ".plane-project-id")), `${LEAVE}\n`);
    assert.equal("scope_label" in manifestOf(dirs.game).ticket_provider, false);
    assert.equal("scope_default" in rowOf("game").ticket_provider, false);
    assert.equal("scope_label" in fleet()["game-pm"].plane, false);
    assert.equal(manifestOf(dirs.forge).ticket_provider.scope_label, "repo:forge");
    assert.ok(result.warnings.some((line) => line.includes("scope_label")));
    const back = doc(rebind(["game", SHARED]));
    assert.equal(back.code, "identity_collision", "joining it again needs a label again");
  });

  await check("a registry service is re-indexed from the manifest, never overwritten", async () => {
    const base = await startStub(registryStub, [join(service, ".project.json")]);
    const result = doc(cli(["rebind", "svc", SVC_NEW, "--apply", "--registry", base, "--json"]));
    assert.equal(result.ok, true, result.error);
    assert.equal(steps(result).registry, "done");
    assert.deepEqual(await (await fetch(`${base}/__state`)).json(), { indexed: 1, puts: 0 });
  });

  await check("pj init refuses to relabel a board's workspace, and pj link names the way to move", () => {
    const before = snapshot();
    const init = cli(["init", "--workspace", "elsewhere", "--registry", registry, "--json"], { cwd: dirs.other });
    assert.equal(init.status, 1, init.stdout);
    assert.match(init.stdout + init.stderr, /pj rebind other <board-uuid> --workspace elsewhere/);
    const link = cli(["link", "other", ELSEWHERE, "--apply", "--registry", registry, "--json"]);
    assert.equal(link.status, 1, link.stdout);
    assert.match(link.stdout + link.stderr, new RegExp(`pj rebind other ${ELSEWHERE}`));
    assert.deepEqual(snapshot(), before);
  });
} finally {
  for (const child of children) child.kill();
  rmSync(scratch, { recursive: true, force: true });
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall rebind checks passed");
