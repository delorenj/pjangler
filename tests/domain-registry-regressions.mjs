import { SUITE_GRANTS } from "./helpers/hermetic-suite.mjs";
// Registered domains (2026-12-18). A repo is a registered PROJECT (a bound PM) or a
// registered DOMAIN (a bound portable specialist); a domain's `.project.json` says
// `"kind": "domain"` and carries a `domain` block with its DECLARED edges to projects.
//
// Everything here runs against a real registry service on a disposable Postgres
// database and the real built CLI (dist/index.js):
//   - the service serves `projects` (kind=project only) and a new `domains` map, and
//     derives each project's `domains` list from the domains' edges at load time
//   - nothing derived is ever written back (a PUT that echoes `domains` changes no manifest,
//     and `domains` never lands in the settings table)
//   - pj domain list/show/link/unlink/init, `pj list --kind`, `pj info`, `pj doctor`, `pj reindex`
//   - parity (`pj audit`/`pj migrate`) never asks a domain for a board, agents or ticket_provider
// Skips cleanly when Postgres is unavailable; PJANGLER_REQUIRE_DISPOSABLE_POSTGRES=1 turns a skip into a failure.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { bundleSrc } from "./helpers/bundle-src.mjs";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "dist", "index.js");
const requirePg = process.env.PJANGLER_REQUIRE_DISPOSABLE_POSTGRES === "1";

const { default: pg } = await import("pg");
const host = process.env.PGHOST || "/var/run/postgresql";
const database = `domains_${process.pid}_${Date.now()}`;
const admin = new pg.Client({ host, database: process.env.PJ_TEST_ADMIN_DATABASE ?? "postgres" });
try { await admin.connect(); } catch (error) {
  if (requirePg) assert.fail(`disposable_postgres_required reason=${error?.code ?? error?.message}`);
  console.log(`SKIP domain registry: postgres unavailable (${error?.code ?? error?.message})`);
  process.exit(0);
}

const scratch = realpathSync(mkdtempSync("/tmp/domains-"));
const home = join(scratch, "home");
mkdirSync(join(home, ".agents", "workforce", "bluey"), { recursive: true });
let child;
let db;
try {
  await admin.query(`CREATE DATABASE "${database}"`);
  db = new pg.Client({ host, database }); await db.connect();
  const entry = join(scratch, "service.mjs");
  bundleSrc({ entryPoints: [join(root, "src/project-registry-service.ts")], outfile: entry });
  symlinkSync(join(root, "node_modules"), join(scratch, "node_modules"), "dir");
  const env = hermeticEnv({ PGHOST: host, PGDATABASE: database, PJ_REGISTRY_PORT: "0" }, { pass: SUITE_GRANTS });
  let output = "";
  child = spawn(process.execPath, [entry], { env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  let url;
  for (let i = 0; i < 100 && !url; i++) {
    url = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (!url) { if (child.exitCode !== null) throw new Error(output); await delay(50); }
  }
  assert.ok(url, output);

  const request = async (path = "/v1/registry", method = "GET", data) => {
    const response = await fetch(`${url}${path}`, { method, ...(data === undefined ? {} : { body: JSON.stringify(data), headers: { "content-type": "application/json" } }) });
    return { status: response.status, data: await response.json() };
  };
  const ok = async (path, method, data) => {
    const result = await request(path, method, data);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data;
  };
  const repo = (name) => { const dir = join(scratch, name); mkdirSync(dir, { recursive: true }); return dir; };
  const manifest = (name, data) => {
    const dir = repo(name);
    const path = join(dir, ".project.json");
    writeFileSync(path, `${JSON.stringify({ repo_path: dir, ...data }, null, 2)}\n`);
    return path;
  };
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const pj = (args, { cwd = scratch, json = true } = {}) => {
    const result = spawnSync(process.execPath, [cli, ...args, ...(json ? ["--json"] : [])], {
      cwd, encoding: "utf8", timeout: 60000,
      env: hermeticEnv({ PJ_PROJECT_REGISTRY: url, HOME: home, NO_COLOR: "1" }),
    });
    let body;
    try { body = JSON.parse(result.stdout); } catch { body = undefined; }
    return { status: result.status, body, stdout: result.stdout, stderr: result.stderr };
  };

  // ---- the registry service ------------------------------------------------------------------------------
  const alpha = manifest("alpha", { project_id: "alpha", project_name: "Alpha", project_description: "a project", ticket_provider: { type: "none", state: "skipped" }, agents: {} });
  const beta = manifest("beta", { project_id: "beta", project_name: "Beta", project_description: "another", ticket_provider: { type: "none", state: "skipped" }, agents: {} });
  const domainBlock = (extra = {}) => ({ specialist: "bluey", about: "3D art and Blender work.", aliases: ["blender", "3d model"], projects: ["alpha", "ghost"], ...extra });
  const blueyDir = repo("bluey");
  const bluey = join(blueyDir, ".project.json");
  writeFileSync(bluey, `${JSON.stringify({ project_id: "bluey", project_name: "3D Art", project_description: "3d art domain", repo_path: blueyDir, kind: "domain", domain: domainBlock() }, null, 2)}\n`);
  for (const path of [alpha, beta, bluey]) await ok("/v1/index", "POST", { manifest_path: path });

  let registry = await ok();
  assert.deepEqual(Object.keys(registry.projects).sort(), ["alpha", "beta"], "projects holds kind=project only");
  assert.deepEqual(Object.keys(registry.domains), ["bluey"], "domains holds the domain");
  const served = registry.domains.bluey;
  assert.equal(served.kind, "domain");
  assert.equal(served.project_id, "bluey"); assert.equal(served.slug, "bluey");
  assert.equal(served.name, "3D Art"); assert.equal(served.repo_path, blueyDir);
  assert.deepEqual(served.domain, domainBlock(), "the domain block is served normalized");
  assert.deepEqual(served.ticket_provider, { type: "none", state: "skipped" }, "a domain needs no ticket_provider");
  assert.deepEqual(served.agents, {}, "a domain needs no agents");
  assert.deepEqual(registry.projects.alpha.domains, ["bluey"], "the project side is derived from the domain's edges");
  assert.deepEqual(registry.projects.beta.domains, [], "a project no domain names has an empty list");
  assert.equal(registry.projects.alpha.kind, undefined, "a project record is not retagged");
  assert.equal(registry.__registry_status.bluey.status, "ok");
  assert.equal(registry.__registry_baseline.bluey, undefined, "a domain is not a savable project baseline");
  assert.equal("domains" in registry.__registry_baseline.alpha, false, "the stored projection carries nothing derived");
  assert.equal((await db.query("SELECT snapshot FROM pjangler_index.projects WHERE project_id='alpha'")).rows[0].snapshot.domains, undefined, "nothing derived is stored");
  console.log("PASS service serves projects and domains apart, and derives each project's domains");

  // A second domain: edges are many-to-many and the derived list is sorted.
  const arty = manifest("arty", { project_id: "arty", project_name: "Arty", project_description: "x", kind: "domain", domain: { specialist: null, about: "art", aliases: [], projects: ["alpha", "beta"] } });
  registry = await ok("/v1/index", "POST", { manifest_path: arty });
  assert.deepEqual(registry.projects.alpha.domains, ["arty", "bluey"]);
  assert.deepEqual(registry.projects.beta.domains, ["arty"]);
  assert.equal(registry.domains.arty.domain.specialist, null);
  await ok("/v1/remove", "POST", { project_id: "arty" });
  assert.deepEqual((await ok()).projects.alpha.domains, ["bluey"]);
  console.log("PASS edges are many-to-many and the derived list is sorted and live");

  // ---- validation ---------------------------------------------------------------------------------------
  for (const [label, data, code] of [
    ["unknown kind", { project_id: "weird", kind: "service" }, 422],
    ["domain without a domain block", { project_id: "nodomain", kind: "domain" }, 422],
    ["domain.about missing", { project_id: "noabout", kind: "domain", domain: { specialist: null, projects: [] } }, 422],
    ["domain.projects not ids", { project_id: "badedge", kind: "domain", domain: { about: "x", projects: ["Not Valid!"] } }, 422],
    ["domain.aliases not strings", { project_id: "badalias", kind: "domain", domain: { about: "x", aliases: [1] } }, 422],
    ["domain.specialist not an id", { project_id: "badspec", kind: "domain", domain: { about: "x", specialist: "Not Valid!" } }, 422],
    ["a project taking a domain's id", { project_id: "bluey", project_name: "Impostor" }, 409],
  ]) {
    const result = await request("/v1/index", "POST", { manifest_path: manifest(`invalid-${label.replace(/\W+/g, "-")}`, data) });
    assert.equal(result.status, code, `${label}: ${JSON.stringify(result.data)}`);
  }
  console.log("PASS invalid kinds, domain blocks and cross-kind id collisions are refused");

  // ---- the round trip never writes anything derived --------------------------------------------------------
  const alphaBefore = readFileSync(alpha, "utf8");
  const blueyBefore = readFileSync(bluey, "utf8");
  registry = await ok();
  await ok("/v1/registry", "PUT", registry);
  assert.equal(readFileSync(alpha, "utf8"), alphaBefore, "echoing the registry back writes no project manifest");
  assert.equal(readFileSync(bluey, "utf8"), blueyBefore, "...and no domain manifest");
  registry = await ok();
  registry.projects.alpha.description = "edited through the snapshot";
  await ok("/v1/registry", "PUT", registry);
  assert.equal(read(alpha).project_description, "edited through the snapshot");
  assert.equal("domains" in read(alpha), false, "a derived domains list is never written into a project manifest");
  assert.deepEqual((await db.query("SELECT key FROM pjangler_index.settings WHERE key='domains'")).rows, [], "the domains map is never saved as a setting");
  const newcomer = manifest("newcomer", { project_id: "newcomer", project_name: "Newcomer" });
  const withNewcomer = await ok();
  withNewcomer.projects.newcomer = { project_id: "newcomer", slug: "newcomer", name: "Newcomer", description: "", repo_path: join(scratch, "newcomer"), source_artifacts: [], template: { commonproject: { enabled: true, primary_language: "typescript" } }, ticket_provider: { type: "none", state: "skipped" }, agents: {}, domains: ["bluey"], created_at: "", updated_at: "" };
  await ok("/v1/registry", "PUT", withNewcomer);
  assert.equal("domains" in read(newcomer), false, "registering a project through a snapshot does not write its derived domains either");
  await ok("/v1/remove", "POST", { project_id: "newcomer" });
  const snapshotImpostor = await ok();
  snapshotImpostor.projects.bluey = { ...snapshotImpostor.projects.alpha, project_id: "bluey", slug: "bluey" };
  assert.equal((await request("/v1/registry", "PUT", snapshotImpostor)).status, 409, "a snapshot cannot take a domain's id");
  assert.equal(readFileSync(bluey, "utf8"), blueyBefore);
  console.log("PASS nothing derived is ever written back");

  // ---- pj domain / pj list / pj info / pj doctor / pj reindex ----------------------------------------------
  const list = pj(["domain", "list"]);
  assert.equal(list.status, 0, list.stderr + list.stdout);
  assert.equal(list.body.count, 1);
  assert.equal(list.body.domains[0].slug, "bluey");
  const human = pj(["domain", "list"], { json: false });
  assert.match(human.stdout, /Domains/); assert.match(human.stdout, /bluey/);

  const show = pj(["domain", "show", "bluey"]);
  assert.equal(show.status, 0, show.stderr + show.stdout);
  assert.equal(show.body.specialist.id, "bluey");
  assert.equal(show.body.specialist.exists, true, "the portable specialist directory exists under the suite's HOME");
  assert.deepEqual(show.body.edges.declared, ["alpha", "ghost"]);
  assert.deepEqual(show.body.edges.resolved.map((edge) => edge.project_id), ["alpha"]);
  assert.deepEqual(show.body.edges.dangling, ["ghost"]);
  assert.deepEqual(show.body.reverse, ["alpha"]);
  const showText = pj(["domain", "show", "bluey"], { json: false }).stdout;
  assert.match(showText, /specialist\s+bluey/); assert.match(showText, /ghost \(dangling\)/); assert.match(showText, /reverse\s+alpha/);
  assert.equal(pj(["domain", "show", "alpha"]).status, 1, "a project id is not a domain");
  assert.equal(pj(["domain", "show", "alpha"]).body.code, "unknown_domain");

  // pj list: today's shape by default; --kind adds the domains map.
  const plain = pj(["list"]);
  assert.equal(plain.status, 0);
  assert.equal("domains" in plain.body, false, "pj list --json keeps today's top-level shape");
  assert.deepEqual(Object.keys(plain.body.projects).sort(), ["alpha", "beta"]);
  assert.deepEqual(plain.body.projects.alpha.domains, ["bluey"]);
  assert.deepEqual(Object.keys(pj(["list", "--kind", "domain"]).body.domains), ["bluey"]);
  assert.equal("projects" in pj(["list", "--kind", "domain"]).body, false);
  const all = pj(["list", "--kind", "all"]);
  assert.deepEqual(Object.keys(all.body.projects).sort(), ["alpha", "beta"]);
  assert.deepEqual(Object.keys(all.body.domains), ["bluey"]);
  assert.equal(pj(["list", "--kind", "nonsense"]).status, 1);
  assert.match(pj(["list", "--kind", "domain"], { json: false }).stdout, /bluey/);

  // pj info, inside a domain repo and by id.
  const domainInfo = pj(["info"], { cwd: blueyDir });
  assert.equal(domainInfo.status, 0, domainInfo.stderr + domainInfo.stdout);
  assert.equal(domainInfo.body.kind, "domain");
  assert.equal(domainInfo.body.registry.status, "indexed");
  assert.deepEqual(domainInfo.body.domain.projects, ["alpha", "ghost"]);
  assert.deepEqual(domainInfo.body.domain.dangling, ["ghost"]);
  assert.equal(domainInfo.body.domain.specialist, "bluey");
  assert.equal(pj(["info", "bluey"]).body.kind, "domain");
  const projectInfo = pj(["info", "alpha"]);
  assert.equal(projectInfo.body.kind, "project");
  assert.deepEqual(projectInfo.body.domains, ["bluey"]);
  assert.match(pj(["info"], { cwd: blueyDir, json: false }).stdout, /specialist\s+bluey/);

  // pj doctor: a dangling edge is a warning, never fatal; a domain is never asked for a board.
  const doctor = pj(["doctor", "--all"]);
  assert.equal(doctor.status, 0, doctor.stderr + doctor.stdout);
  assert.deepEqual(doctor.body.checkedDomains, ["bluey"]);
  assert.ok(doctor.body.issues.some((issue) => issue.slug === "bluey" && issue.level === "warn" && /ghost/.test(issue.message)), JSON.stringify(doctor.body.issues));
  assert.equal(doctor.body.issues.some((issue) => issue.slug === "bluey" && issue.level === "error"), false);
  assert.equal(doctor.body.issues.some((issue) => issue.slug === "bluey" && /ticket|agent|board/i.test(issue.message)), false, "no board/agents demands on a domain");
  const domainDoctor = pj(["doctor"], { cwd: blueyDir });
  assert.equal(domainDoctor.status, 0, domainDoctor.stderr + domainDoctor.stdout);
  assert.deepEqual(domainDoctor.body.checkedDomains, ["bluey"]);
  assert.deepEqual(domainDoctor.body.checkedProjects, []);
  assert.deepEqual(pj(["doctor", "alpha"]).body.checkedDomains, [], "checking one project checks no domain");

  // pj reindex handles a domain manifest, by cwd and by id.
  writeFileSync(bluey, `${JSON.stringify({ ...read(bluey), project_description: "edited by hand" }, null, 2)}\n`);
  assert.equal(pj(["reindex"], { cwd: blueyDir }).status, 0);
  assert.equal((await ok()).domains.bluey.description, "edited by hand");
  assert.equal(pj(["reindex", "bluey"]).status, 0);
  assert.equal(pj(["reindex", "--all"]).status, 0);

  // ---- link / unlink ---------------------------------------------------------------------------------------
  const dry = pj(["domain", "link", "bluey", "beta"]);
  assert.equal(dry.status, 0, dry.stderr + dry.stdout);
  assert.equal(dry.body.apply, false); assert.equal(dry.body.changed, true);
  assert.deepEqual(dry.body.changes, ["beta"]);
  assert.deepEqual(read(bluey).domain.projects, ["alpha", "ghost"], "a dry run writes nothing");
  const dryText = pj(["domain", "link", "bluey", "beta"], { json: false }).stdout;
  assert.match(dryText, /Would link/); assert.match(dryText, /dry run/);
  const linked = pj(["domain", "link", "bluey", "beta", "alpha", "--apply"]);
  assert.equal(linked.status, 0, linked.stderr + linked.stdout);
  assert.deepEqual(linked.body.changes, ["beta"]); assert.deepEqual(linked.body.unchanged, ["alpha"]);
  assert.deepEqual(read(bluey).domain.projects, ["alpha", "ghost", "beta"]);
  assert.equal(read(bluey).kind, "domain");
  assert.equal(read(bluey).domain.specialist, "bluey", "an edge edit leaves the rest of the manifest alone");
  assert.deepEqual((await ok()).projects.beta.domains, ["bluey"], "the registry saw the edit without a second step");
  const again = pj(["domain", "link", "bluey", "beta", "--apply"]);
  assert.equal(again.body.changed, false, "linking an existing edge is a no-op");
  const unknown = pj(["domain", "link", "bluey", "nowhere", "--apply"]);
  assert.equal(unknown.status, 1); assert.equal(unknown.body.code, "unknown_project");
  assert.deepEqual(read(bluey).domain.projects, ["alpha", "ghost", "beta"]);
  const asADomain = pj(["domain", "link", "bluey", "bluey", "--apply"]);
  assert.equal(asADomain.body.code, "unknown_project", "a domain links to projects only");
  const dangling = pj(["domain", "link", "bluey", "later", "--allow-dangling", "--apply"]);
  assert.equal(dangling.status, 0, dangling.stderr + dangling.stdout);
  assert.ok(dangling.body.warnings.some((warning) => /later/.test(warning)));
  assert.equal(pj(["domain", "link", "nosuch", "alpha"]).body.code, "unknown_domain");
  const unlinked = pj(["domain", "unlink", "bluey", "ghost", "later", "beta", "never-linked", "--apply"]);
  assert.equal(unlinked.status, 0, unlinked.stderr + unlinked.stdout);
  assert.deepEqual(unlinked.body.changes, ["ghost", "later", "beta"]); assert.deepEqual(unlinked.body.unchanged, ["never-linked"]);
  assert.deepEqual(read(bluey).domain.projects, ["alpha"]);
  assert.match(pj(["domain", "unlink", "bluey", "alpha"], { json: false }).stdout, /Would unlink/);
  assert.match(pj(["domain", "unlink", "bluey", "nowhere"], { json: false }).stdout, /Nothing to do/);
  registry = await ok();
  assert.deepEqual(registry.projects.beta.domains, []);
  assert.deepEqual(registry.projects.alpha.domains, ["bluey"]);
  console.log("PASS pj domain link/unlink edit the manifest atomically and the registry follows");

  // ---- init ------------------------------------------------------------------------------------------------
  const fresh = repo("tolt-art");
  const initArgs = ["domain", "init", fresh, "--id", "tolt-art", "--name", "Tolt Art", "--specialist", "none", "--about", "Art for Tolt.", "--alias", "tolt", "--alias", "sprites", "--project", "alpha"];
  const planned = pj(initArgs);
  assert.equal(planned.status, 0, planned.stderr + planned.stdout);
  assert.equal(planned.body.action, "create"); assert.equal(planned.body.apply, false);
  assert.equal(existsSync(join(fresh, ".project.json")), false, "a dry run writes nothing");
  const plannedText = pj(initArgs, { json: false }).stdout;
  assert.match(plannedText, /Would create domain/); assert.match(plannedText, /dry run/);
  const created = pj([...initArgs, "--apply"]);
  assert.equal(created.status, 0, created.stderr + created.stdout);
  assert.equal(created.body.indexed, true);
  const written = read(join(fresh, ".project.json"));
  assert.deepEqual(written, {
    project_id: "tolt-art", project_name: "Tolt Art", project_description: "Art for Tolt.", repo_path: fresh, kind: "domain",
    domain: { specialist: null, about: "Art for Tolt.", aliases: ["tolt", "sprites"], projects: ["alpha"] },
  }, "a minimal manifest: no board, no agents, no scaffold");
  registry = await ok();
  assert.equal(registry.domains["tolt-art"].domain.specialist, null);
  assert.deepEqual(registry.projects.alpha.domains, ["bluey", "tolt-art"]);
  assert.equal(pj([...initArgs, "--apply"]).body.action, "noop", "init is idempotent");
  assert.match(pj([...initArgs, "--apply"], { json: false }).stdout, /Already a domain/);
  const merged = pj(["domain", "init", fresh, "--alias", "pixel art", "--project", "beta", "--specialist", "bluey", "--apply"]);
  assert.equal(merged.status, 0, merged.stderr + merged.stdout);
  assert.equal(merged.body.action, "update");
  assert.deepEqual(read(join(fresh, ".project.json")).domain, { specialist: "bluey", about: "Art for Tolt.", aliases: ["tolt", "sprites", "pixel art"], projects: ["alpha", "beta"] });
  assert.match(pj(["domain", "init", fresh, "--alias", "extra", "--apply"], { json: false }).stdout, /Updated domain.*tolt-art/);
  // Refusals.
  assert.equal(pj(["domain", "init", alpha.replace("/.project.json", ""), "--id", "x1", "--name", "X", "--specialist", "none", "--about", "x"]).body.code, "not_a_domain", "init never converts a project manifest");
  assert.equal(pj(["domain", "init", repo("collide"), "--id", "alpha", "--name", "X", "--specialist", "none", "--about", "x"]).body.code, "identity_collision", "a domain cannot take a project's id");
  assert.equal(pj(["domain", "init", repo("collide2"), "--id", "bluey", "--name", "X", "--specialist", "none", "--about", "x"]).body.code, "identity_collision", "...or another domain's");
  assert.equal(pj(["domain", "init", repo("dangler"), "--id", "dangler", "--name", "X", "--specialist", "none", "--about", "x", "--project", "nowhere"]).body.code, "unknown_project");
  assert.equal(pj(["domain", "init", repo("nospec"), "--id", "nospec", "--name", "X", "--about", "x"]).body.code, "missing_option");
  assert.equal(pj(["domain", "init", join(scratch, "does-not-exist"), "--id", "nodir", "--name", "X", "--specialist", "none", "--about", "x"]).body.code, "invalid_dir");
  console.log("PASS pj domain init writes a minimal domain manifest and refuses what it must");

  // ---- parity never asks a domain for a project's things ---------------------------------------------------
  const audit = pj(["audit", blueyDir]);
  assert.equal(audit.status, 0, audit.stderr + audit.stdout.slice(0, 2000));
  assert.equal(audit.body.ok, true);
  const rule = (id) => audit.body.rules.find((finding) => finding.id === id);
  assert.equal(rule("sot.project-json").status, "pass", JSON.stringify(rule("sot.project-json")));
  assert.ok(audit.body.rules.length > 1);
  assert.deepEqual([...new Set(audit.body.rules.filter((finding) => finding.id !== "sot.project-json").map((finding) => finding.status))], ["skip"], "every other rule is skipped for a domain");
  // The manifest itself is still held to the domain contract.
  const brokenDir = repo("broken-domain");
  writeFileSync(join(brokenDir, ".project.json"), `${JSON.stringify({ project_id: "broken-domain", kind: "domain", domain: { about: 3 } })}\n`);
  const broken = pj(["audit", brokenDir]);
  assert.equal(broken.status, 1);
  const brokenFinding = broken.body.rules.find((finding) => finding.id === "sot.project-json");
  assert.equal(brokenFinding.status, "fail");
  assert.match(brokenFinding.details.join("\n"), /missing key: project_name/);
  assert.match(brokenFinding.details.join("\n"), /domain\.about must be a string/);
  assert.equal(brokenFinding.fixable, false);
  assert.doesNotMatch(brokenFinding.details.join("\n"), /ticket_provider|agents/, "a domain is never asked for ticket_provider or agents");
  const migrate = pj(["migrate", "--all", blueyDir]);
  assert.equal(migrate.status, 0, migrate.stderr + migrate.stdout.slice(0, 2000));
  assert.equal(readFileSync(bluey, "utf8").includes("ticket_provider"), false, "migrate never writes a board binding into a domain");
  const initRefused = pj(["init", "--target-dir", blueyDir, "--dry-run", "--no-tui"]);
  assert.notEqual(initRefused.status, 0);
  assert.match(initRefused.stdout + initRefused.stderr, /registered domain/);
  console.log("PASS parity and init treat a domain as a domain");

  // ---- the projection stays rebuildable ---------------------------------------------------------------------
  await db.query("DELETE FROM pjangler_index.projects");
  const rebuilt = await ok("/v1/rebuild", "POST", { manifest_paths: [alpha, beta, bluey, join(fresh, ".project.json")] });
  assert.deepEqual(Object.keys(rebuilt.domains).sort(), ["bluey", "tolt-art"]);
  assert.deepEqual(rebuilt.projects.alpha.domains, ["bluey", "tolt-art"]);
  console.log("PASS the index is a rebuildable projection of the manifests");
} finally {
  if (child && child.exitCode === null) { child.kill("SIGTERM"); await new Promise((resolve) => child.once("exit", resolve)); }
  if (db) await db.end().catch(() => {});
  await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`).catch(() => {});
  await admin.end().catch(() => {});
  rmSync(scratch, { recursive: true, force: true });
}
