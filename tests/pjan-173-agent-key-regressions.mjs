import { SUITE_GRANTS } from "./helpers/hermetic-suite.mjs";
// PJAN-173: `pj init --apply` wrote a role-keyed duplicate agent into
// .project.json. Two defects stacked:
//
//   1. refreshPlanFromCanonicalManifest projected the manifest's agents keyed by
//      ROLE (`pm`), not by agent id (`bloodbank-pm`). That projection is the
//      registry.upsert payload, and the service registry path
//      (ManifestIndex.applyRecord) copies `agents` verbatim into the manifest, so
//      a "pm" key landed beside or instead of "<id>-pm" and `pj audit` said
//      "agents.pm should map to agent_id ...".
//   2. projectManifestFromRegistryProject renamed EVERY agent key that did not
//      start with `<slug>-`. A project whose agent id is not slug-prefixed
//      (slug `bb`, agent `bloodbank-pm`) got a second key `bb-bloodbank-pm`
//      unioned beside the original, and the next refresh then threw "declares
//      more than one pm agent" after the manifest was already written.
//
// Keys are agent ids everywhere now; only the legacy ROLE-keyed form
// (key === normalized role) is renamed, to `<slug>-<role>`.
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";
import { createBmadInstallerFixture, createSkillPackFixture, createSkillexMiseFixture } from "./helpers/pack-fixture.mjs";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "dist", "index.js");
const bundle = join(root, "node_modules", ".cache", `pjan-173-${process.pid}.mjs`);
buildSync({
  stdin: {
    contents: [
      'export { refreshPlanFromCanonicalManifest } from "./src/recipes/ProjectRecipe";',
      'export { projectManifestFromRegistryProject, dropShadowedRoleKeys } from "./src/project/index";',
      'export { recordFromManifest, mergeChanges, applyRecord } from "./src/project/manifestIndex";',
    ].join("\n"),
    resolveDir: root,
  },
  outfile: bundle, bundle: true, packages: "external", platform: "node", format: "esm", logLevel: "warning",
});
let imported;
try { imported = await import(pathToFileURL(bundle).href); } finally { rmSync(bundle, { force: true }); }
const { refreshPlanFromCanonicalManifest, projectManifestFromRegistryProject, dropShadowedRoleKeys, recordFromManifest, mergeChanges, applyRecord } = imported;

function put(path, content) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); }
const agent = (role, extra = {}) => ({ role, role_dir: `agents/hermes/${role}`, provisioning_state: "provisioned", ...extra });
const ticket = { type: "none", workspace: "", identifier: "", board_id: "", state: "skipped" };

/** A repo whose .project.json declares `agents`, plus the plan refresh reads. */
function repoWith(agents, slug = "bb") {
  const base = realpathSync(mkdtempSync("/tmp/pjan-173-"));
  const repo = join(base, slug);
  const manifest = { project_id: slug, project_name: slug, project_description: "", repo_path: repo, ticket_provider: ticket, agents };
  put(join(repo, ".project.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const plan = { project: { slug, repo_path: repo, ticket_provider: ticket, agents: {} }, actions: [], manifest: undefined };
  plan.actions.push({ kind: "project.write-manifest", path: join(repo, ".project.json"), manifest: {} }, { kind: "registry.upsert", slug, project: plan.project });
  return { base, repo, plan, manifest, close: () => rmSync(base, { recursive: true, force: true }) };
}

function projectRecord(slug, repo, agents) {
  return {
    slug, project_id: slug, name: slug, description: "", repo_path: repo, status: "active", source_artifacts: [],
    template: { commonproject: { enabled: true, primary_language: "typescript" } },
    ticket_provider: ticket, agents, created_at: "", updated_at: "",
  };
}

test("refresh keys the projection by agent id: a slug-prefixed id", () => {
  const f = repoWith({ "bb-pm": agent("pm") });
  try {
    refreshPlanFromCanonicalManifest(f.plan);
    assert.deepEqual(Object.keys(f.plan.project.agents), ["bb-pm"]);
    assert.equal(f.plan.project.agents["bb-pm"].role, "pm");
    assert.equal(f.plan.project.agents["bb-pm"].role_dir, "agents/hermes/pm");
    assert.equal(f.plan.actions[1].project, f.plan.project, "the registry.upsert payload carries the same projection");
  } finally { f.close(); }
});

test("refresh keys the projection by agent id: an id that is not slug-prefixed (bb + bloodbank-pm)", () => {
  const f = repoWith({ "bloodbank-pm": agent("pm") });
  try {
    refreshPlanFromCanonicalManifest(f.plan);
    assert.deepEqual(Object.keys(f.plan.project.agents), ["bloodbank-pm"], "no role-keyed 'pm' entry");
    assert.equal(f.plan.project.agents["bloodbank-pm"].role, "pm");
    assert.equal("pm" in f.plan.project.agents, false);
  } finally { f.close(); }
});

test("refresh keeps two different roles as two agent-id keys", () => {
  const f = repoWith({ "bloodbank-pm": agent("pm"), "bloodbank-sm": agent("scrum-master", { provisioning_state: undefined }) });
  try {
    refreshPlanFromCanonicalManifest(f.plan);
    assert.deepEqual(Object.keys(f.plan.project.agents).sort(), ["bloodbank-pm", "bloodbank-sm"]);
    assert.equal(f.plan.project.agents["bloodbank-sm"].role, "scrum-master");
    assert.equal(f.plan.project.agents["bloodbank-sm"].provisioning_state, "provisioned", "a missing state still defaults to provisioned");
  } finally { f.close(); }
});

test("refresh still refuses two agents that share a role", () => {
  const f = repoWith({ "bloodbank-pm": agent("pm"), "other-pm": agent("pm") });
  try {
    assert.throws(() => refreshPlanFromCanonicalManifest(f.plan), /declares more than one pm agent/);
  } finally { f.close(); }
});

test("projectManifestFromRegistryProject keeps agent ids verbatim", () => {
  const cases = [
    ["bb", { "bloodbank-pm": agent("pm") }, ["bloodbank-pm"]],
    ["bb", { "bb-pm": agent("pm") }, ["bb-pm"]],
    ["greeninbetween", { "green-in-between-pm": agent("pm") }, ["green-in-between-pm"]],
    ["px", { "pilot-pm": agent("pm") }, ["pilot-pm"]],
    ["bb", { "bloodbank-pm": agent("pm"), "bloodbank-sm": agent("scrum-master") }, ["bloodbank-pm", "bloodbank-sm"]],
  ];
  for (const [slug, agents, expected] of cases) {
    const manifest = projectManifestFromRegistryProject(projectRecord(slug, `/tmp/${slug}`, agents));
    assert.deepEqual(Object.keys(manifest.agents), expected, `${slug} ${JSON.stringify(Object.keys(agents))}`);
  }
});

test("projectManifestFromRegistryProject renames only the legacy role-keyed form", () => {
  const manifest = projectManifestFromRegistryProject(projectRecord("bb", "/tmp/bb", { pm: agent("pm"), "scrum-master": agent("scrum-master"), "bloodbank-dev": agent("dev") }));
  assert.deepEqual(Object.keys(manifest.agents).sort(), ["bb-pm", "bb-scrum-master", "bloodbank-dev"]);
  assert.equal(manifest.agents["bb-pm"].role, "pm");
  // A key that merely equals a DIFFERENT role is an agent id, not the legacy form.
  const other = projectManifestFromRegistryProject(projectRecord("bb", "/tmp/bb", { pm: agent("qa") }));
  assert.deepEqual(Object.keys(other.agents), ["pm"]);
  // A missing, empty or unsafe role is never "legacy" and never makes the projection throw.
  const odd = projectManifestFromRegistryProject(projectRecord("bb", "/tmp/bb", { "bloodbank-x": agent(""), weird: agent("a/b"), nope: { role_dir: "x", provisioning_state: "provisioned" } }));
  assert.deepEqual(Object.keys(odd.agents).sort(), ["bloodbank-x", "nope", "weird"]);
});

test("a legacy role key beside the real agent id is dropped, never renamed into a duplicate", () => {
  const both = projectManifestFromRegistryProject(projectRecord("bb", "/tmp/bb", { pm: agent("pm"), "bloodbank-pm": agent("pm") }));
  assert.deepEqual(Object.keys(both.agents), ["bloodbank-pm"]);
  const collide = projectManifestFromRegistryProject(projectRecord("bb", "/tmp/bb", { pm: agent("pm"), "bb-pm": agent("pm") }));
  assert.deepEqual(Object.keys(collide.agents), ["bb-pm"]);
  // Only a role-keyed entry with a same-role sibling goes; a different role or a lone entry stays.
  assert.deepEqual(Object.keys(dropShadowedRoleKeys({ pm: agent("pm"), "bb-dev": agent("dev") })), ["pm", "bb-dev"]);
  assert.deepEqual(Object.keys(dropShadowedRoleKeys({ pm: agent("pm"), "bb-pm": agent("pm"), qa: agent("qa") })), ["bb-pm", "qa"]);
});

for (const [label, onDisk, inRegistry, expected] of [
  ["a manifest and registry that both hold the legacy `pm` key", { pm: agent("pm") }, { pm: agent("pm") }, ["bb-pm"]],
  ["the damaged state { pm, bloodbank-pm }", { pm: agent("pm"), "bloodbank-pm": agent("pm") }, { pm: agent("pm"), "bloodbank-pm": agent("pm") }, ["bloodbank-pm"]],
]) {
  test(`write-manifest union then refresh ends with one pm key for ${label}`, () => {
    const f = repoWith(onDisk);
    try {
      const projected = projectManifestFromRegistryProject(projectRecord("bb", f.repo, inRegistry));
      // Exactly what write-manifest persists: the on-disk agents unioned with the projection, shadowed role keys dropped.
      const merged = { ...f.manifest, agents: dropShadowedRoleKeys({ ...f.manifest.agents, ...projected.agents }) };
      put(join(f.repo, ".project.json"), `${JSON.stringify(merged, null, 2)}\n`);
      refreshPlanFromCanonicalManifest(f.plan);
      assert.deepEqual(Object.keys(f.plan.project.agents), expected);
    } finally { f.close(); }
  });
}

test("refresh keeps extra agent fields and rejects an unsafe agent key", () => {
  const f = repoWith({ "bloodbank-pm": agent("pm", { hermes_profile: "x" }) });
  try {
    refreshPlanFromCanonicalManifest(f.plan);
    assert.equal(f.plan.project.agents["bloodbank-pm"].hermes_profile, "x");
  } finally { f.close(); }
  const bad = repoWith({ "a/b": agent("pm") });
  try { assert.throws(() => refreshPlanFromCanonicalManifest(bad.plan)); } finally { bad.close(); }
});

test("the round trip is stable: registry projection -> manifest -> refresh never mints a second agent", () => {
  const f = repoWith({ "bloodbank-pm": agent("pm") });
  try {
    refreshPlanFromCanonicalManifest(f.plan);
    const projected = projectManifestFromRegistryProject(projectRecord("bb", f.repo, f.plan.project.agents));
    assert.deepEqual(Object.keys(projected.agents), ["bloodbank-pm"]);
    // Merge as write-manifest does ({...current.agents, ...value.agents}), then refresh again.
    const merged = { ...f.manifest, agents: { ...f.manifest.agents, ...projected.agents } };
    put(join(f.repo, ".project.json"), `${JSON.stringify(merged, null, 2)}\n`);
    refreshPlanFromCanonicalManifest(f.plan);
    assert.deepEqual(Object.keys(f.plan.project.agents), ["bloodbank-pm"]);
  } finally { f.close(); }
});

test("the manifest index merge of an agent-id-keyed plan writes no agents diff and no 'pm' key", () => {
  const f = repoWith({ "bloodbank-pm": agent("pm") });
  try {
    const path = join(f.repo, ".project.json");
    const current = recordFromManifest(f.manifest, path);
    refreshPlanFromCanonicalManifest(f.plan);
    // The registry record the CLI sends back: the current record plus the refreshed projection and an unrelated edit.
    const desired = { ...current, description: "edited by pj init", agents: f.plan.project.agents };
    for (const base of [current, { ...current, agents: {} }]) {
      const next = mergeChanges(base, desired, current, "bb");
      const written = applyRecord(f.manifest, current, next);
      assert.deepEqual(Object.keys(written.agents), ["bloodbank-pm"], `base.agents=${JSON.stringify(base.agents)}`);
      assert.equal("pm" in written.agents, false);
      assert.deepEqual(written.agents, f.manifest.agents, "the agents block is byte-for-byte what the repo already declared");
      assert.equal(written.project_description, "edited by pj init", "the unrelated edit still lands");
    }
  } finally { f.close(); }
});

test("a stale baseline with a state-less manifest agent fails loud with a 409 and writes nothing", () => {
  const { provisioning_state: _drop, ...stateless } = agent("pm");
  const f = repoWith({ "bloodbank-pm": stateless });
  try {
    const current = recordFromManifest(f.manifest, join(f.repo, ".project.json"));
    refreshPlanFromCanonicalManifest(f.plan);
    const desired = { ...current, agents: f.plan.project.agents };
    assert.throws(() => mergeChanges({ ...current, agents: {} }, desired, current, "bb"), /Concurrent manifest change conflicts/);
  } finally { f.close(); }
});

// ---- end to end: the real CLI against a file registry (no service) --------------------------------------------

function cliFixture(slug, agents) {
  const base = realpathSync(mkdtempSync("/tmp/pjan-173-e2e-"));
  const repo = join(base, slug), home = join(base, "home");
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  spawnSync("git", ["init", "-q", repo], { env: hermeticEnv() });
  put(join(repo, ".project.json"), `${JSON.stringify({ project_id: slug, project_name: slug, project_description: "", repo_path: repo, ticket_provider: ticket, agents }, null, 2)}\n`);
  const pins = { HOME: home, XDG_STATE_HOME: join(base, "state"), PJ_AGENT_HOOKS_LAYER: "0" };
  return { base, repo, pins, close: () => rmSync(base, { recursive: true, force: true }) };
}

test("pj init dry-run --json plans a write-manifest whose agent keys are agent ids", () => {
  const f = cliFixture("bb", { "bloodbank-pm": agent("pm") });
  try {
    const result = spawnSync(process.execPath, [cli, "init", "bb", "--target-dir", f.repo, "--registry", join(f.base, "registry.yaml"), "--skip-board", "--no-tui", "--json"],
      { cwd: f.repo, env: hermeticEnv(f.pins), encoding: "utf8", timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    assert.ok(result.stdout.trim().startsWith("{"), `${result.stderr}${result.stdout}`);
    const report = JSON.parse(result.stdout);
    const action = (report.plan?.actions ?? report.actions ?? []).find((item) => item.kind === "project.write-manifest");
    assert.ok(action, JSON.stringify(report).slice(0, 2000));
    assert.deepEqual(Object.keys(action.manifest.agents), ["bloodbank-pm"]);
    const upsert = (report.plan?.actions ?? report.actions ?? []).find((item) => item.kind === "registry.upsert");
    assert.ok(upsert, "the plan carries a registry.upsert");
    assert.deepEqual(Object.keys(upsert.project.agents), ["bloodbank-pm"]);
    assert.equal(existsSync(join(f.base, "registry.yaml")), false, "a dry run writes no registry");
  } finally { f.close(); }
});

// ---- end to end: pj init --apply through the registry SERVICE (disposable Postgres) -----------------------------
// A file registry never reaches ManifestIndex.save, so this is the only case that exercises the write-back.
// Skips cleanly when Postgres is unavailable; PJANGLER_REQUIRE_DISPOSABLE_POSTGRES=1 turns a skip into a failure.

const requirePg = process.env.PJANGLER_REQUIRE_DISPOSABLE_POSTGRES === "1";
async function withDisposableService(body) {
  const { default: pg } = await import("pg");
  const host = process.env.PGHOST || "/var/run/postgresql";
  const database = `pjan173_${process.pid}_${Date.now()}`;
  const admin = new pg.Client({ host, database: "postgres" });
  try { await admin.connect(); } catch (error) {
    if (requirePg) assert.fail(`disposable_postgres_required reason=${error?.code ?? error?.message}`);
    return "skip";
  }
  const scratch = realpathSync(mkdtempSync("/tmp/pjan-173-svc-"));
  let child;
  try {
    await admin.query(`CREATE DATABASE "${database}"`);
    const entry = join(scratch, "service.mjs");
    buildSync({ entryPoints: [join(root, "src/project-registry-service.ts")], outfile: entry, bundle: true, platform: "node", format: "esm", packages: "external", logLevel: "warning" });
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
    await body(url);
    return "ran";
  } finally {
    child?.kill();
    rmSync(scratch, { recursive: true, force: true });
    await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

/** A git-rooted repo that init --apply can finish on: fixture skill catalog, bmad installer, role dirs on disk. */
function applyFixture(slug, agents) {
  const base = hermeticScratch("pjan-173-apply-");
  const home = join(base, "home");
  const skillRegistry = join(base, "skill-registry");
  mkdirSync(join(home, ".cache", "pjangler"), { recursive: true });
  createSkillPackFixture(skillRegistry);
  const skillMise = createSkillexMiseFixture(base);
  const bmadInstaller = createBmadInstallerFixture(skillRegistry);
  writeFileSync(join(home, ".cache", "pjangler", "bmad-dist-tags.json"), JSON.stringify({ fetchedAt: Date.now(), distTags: { latest: "6.11.1-next.1", next: "6.11.1-next.1" } }));
  const repo = join(base, slug);
  mkdirSync(join(repo, ".agents"), { recursive: true });
  const pins = {
    HOME: home, XDG_STATE_HOME: join(base, "state"), XDG_CACHE_HOME: join(home, ".cache"), XDG_CONFIG_HOME: join(home, ".config"),
    PATH: `${skillMise}:${process.env.PATH}`, SKILLEX_REGISTRY_ROOT: skillRegistry, PJ_SKILLS_REGISTRY_ROOT: skillRegistry,
    PJ_BMAD_INSTALLER: bmadInstaller, HERMES_FLEET_ENV: join(home, ".hermes", "fleet.env"), GIT_CEILING_DIRECTORIES: base, PJ_AGENT_HOOKS_LAYER: "0",
  };
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: repo, env: hermeticEnv(pins) }).status, 0, "git init");
  writeFileSync(join(repo, ".agents", "skills.json"), JSON.stringify({ inherit_global: false, packs: [], skills: [] }));
  for (const [agentId, entry] of Object.entries(agents)) {
    mkdirSync(join(repo, entry.role_dir), { recursive: true });
    writeFileSync(join(repo, entry.role_dir, "role.yaml"), `role: ${entry.role}\nagent_id: ${agentId}\n`);
  }
  put(join(repo, ".project.json"), `${JSON.stringify({ project_id: slug, project_name: slug, project_description: "", repo_path: repo, ticket_provider: ticket, agents }, null, 2)}\n`);
  return { base, repo, pins, close: () => rmSync(base, { recursive: true, force: true }) };
}

for (const [label, slug, agents, expected] of [
  ["a non-slug-prefixed agent id (bb + bloodbank-pm)", "bb", { "bloodbank-pm": agent("pm") }, ["bloodbank-pm"]],
  ["a slug-prefixed agent id", "bb", { "bb-pm": agent("pm") }, ["bb-pm"]],
]) {
  test(`pj init --apply through the registry service keeps ${label} as the only agent key`, async (t) => {
    const f = applyFixture(slug, agents);
    try {
      const outcome = await withDisposableService(async (url) => {
        const apply = spawnSync(process.execPath, [cli, "init", slug, "--target-dir", f.repo, "--registry", url, "--skip-board", "--no-tui", "--apply", "-y", "--json"],
          { cwd: f.repo, env: hermeticEnv(f.pins), encoding: "utf8", timeout: 240000, maxBuffer: 32 * 1024 * 1024 });
        const out = `${apply.stderr}${apply.stdout}`;
        assert.equal(apply.status, 0, out.slice(0, 3000));
        const manifest = JSON.parse(readFileSync(join(f.repo, ".project.json"), "utf8"));
        assert.deepEqual(Object.keys(manifest.agents), expected, out.slice(0, 3000));
        assert.equal("pm" in manifest.agents, false, "no role-keyed duplicate");
        assert.doesNotMatch(out, /declares more than one pm agent/);
        const registry = await (await fetch(`${url}/v1/registry`)).json();
        assert.deepEqual(Object.keys(registry.projects[slug]?.agents ?? {}), expected, "the registry record carries the same keys");
      });
      if (outcome === "skip") t.skip("postgres unavailable");
    } finally { f.close(); }
  });
}

// The real write-manifest union (file registry: no service) over an already-damaged manifest.
test("pj init --apply over a manifest holding both `pm` and `bloodbank-pm` leaves one pm key and does not throw", () => {
  const f = applyFixture("bb", { pm: agent("pm"), "bloodbank-pm": agent("pm") });
  try {
    const apply = spawnSync(process.execPath, [cli, "init", "bb", "--target-dir", f.repo, "--registry", join(f.base, "registry.yaml"), "--skip-board", "--no-tui", "--apply", "-y", "--json"],
      { cwd: f.repo, env: hermeticEnv(f.pins), encoding: "utf8", timeout: 240000, maxBuffer: 32 * 1024 * 1024 });
    const out = `${apply.stderr}${apply.stdout}`;
    assert.equal(apply.status, 0, out.slice(0, 3000));
    assert.doesNotMatch(out, /declares more than one pm agent/);
    const manifest = JSON.parse(readFileSync(join(f.repo, ".project.json"), "utf8"));
    assert.deepEqual(Object.keys(manifest.agents), ["bloodbank-pm"], out.slice(0, 3000));
  } finally { f.close(); }
});
