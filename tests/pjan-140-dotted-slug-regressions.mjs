import "./helpers/hermetic-suite.mjs";
// PJAN-140: a repo whose .project.json carries a legacy project_slug that is
// not a valid project_id (CommonProject's old slug default kept dots, so
// `cal.diy` got `project_slug: "cal.diy"`) was blocked for good: every read
// path ran the slug through normalizeProjectId and threw. A legacy slug now
// derives its canonical id the way a fresh name does (`cal-diy`) at every read
// path (parity, init/adopt, the manifest index, pj info, the dashboard URL),
// while an explicit project_id is still authoritative and never rewritten.
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "dist", "index.js");
const bundle = join(root, "node_modules", ".cache", `pjan-140-${process.pid}.mjs`);
buildSync({
  stdin: {
    contents: [
      'export { manifestProjectId, manifestDisplayId, legacySlugProjectId, slugifyProjectId, normalizeProjectId } from "./src/project/registryClient";',
      'export { readManifest, recordFromManifest } from "./src/project/manifestIndex";',
    ].join("\n"),
    resolveDir: root,
  },
  outfile: bundle, bundle: true, packages: "external", platform: "node", format: "esm", logLevel: "warning",
});
const { manifestProjectId, manifestDisplayId, legacySlugProjectId, slugifyProjectId, readManifest, recordFromManifest } = await import(pathToFileURL(bundle).href);
rmSync(bundle);

function put(path, content) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); }
function fixture(repoName, manifest) {
  const base = realpathSync(mkdtempSync("/tmp/pjan-140-"));
  const repo = join(base, repoName), home = join(base, "home");
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  spawnSync("git", ["init", "-q", repo], { env: hermeticEnv() });
  if (manifest !== undefined) put(join(repo, ".project.json"), typeof manifest === "string" ? manifest : `${JSON.stringify(manifest, null, 2)}\n`);
  const env = hermeticEnv({ HOME: home, XDG_STATE_HOME: join(base, "state"), PJ_AGENT_HOOKS_LAYER: "0", PJ_PROJECT_REGISTRY: join(base, "registry.yaml") });
  const run = (args, cwd = repo) => {
    const result = spawnSync(process.execPath, [cli, ...args, "--json"], { cwd, env, encoding: "utf8", timeout: 60000, maxBuffer: 16 * 1024 * 1024 });
    assert.equal(result.error, undefined);
    assert.ok(result.stdout.trim().startsWith("{"), `${args.join(" ")}\n${result.stderr}${result.stdout}`);
    return { exit: result.status, report: JSON.parse(result.stdout) };
  };
  const rule = (report) => (report.rules ?? report.results).find((item) => item.id === "sot.project-json");
  return {
    base, repo, run,
    audit: () => rule(run(["audit", repo]).report),
    migrate: (extra = []) => rule(run(["migrate", "sot.project-json", repo, ...extra]).report),
    manifest: () => JSON.parse(readFileSync(join(repo, ".project.json"), "utf8")),
    close: () => rmSync(base, { recursive: true, force: true }),
  };
}

test("one derivation: names, directories and legacy slugs all become the same canonical id", () => {
  assert.equal(slugifyProjectId("cal.diy"), "cal-diy");
  assert.equal(slugifyProjectId("  My_App v2.0! "), "my-app-v2-0");
  assert.equal(slugifyProjectId("..."), "");
  assert.equal(legacySlugProjectId("cal.diy"), "cal-diy");
  assert.equal(legacySlugProjectId("already-fine"), "already-fine");
  assert.throws(() => legacySlugProjectId("..."), /Invalid project_id/, "nothing usable left is still refused");
  assert.equal(manifestProjectId({ project_slug: "cal.diy" }), "cal-diy");
  assert.equal(manifestProjectId({}), undefined);
  assert.equal(manifestProjectId({ project_id: "cal-diy", project_slug: "cal.diy" }), "cal-diy");
  assert.throws(() => manifestProjectId({ project_id: "cal.diy" }), /Invalid project_id: cal\.diy/, "an explicit id is never rewritten");
  // Valid input is unchanged: null means absent, case folds, a valid slug is used as is.
  assert.equal(manifestProjectId({ project_id: null, project_slug: "cal.diy" }), "cal-diy");
  assert.equal(manifestProjectId({ project_slug: "Cal-Diy" }), "cal-diy");
  assert.throws(() => manifestProjectId({ project_id: "", project_slug: "cal-diy" }), /Invalid project_id/, "an empty explicit id is still refused");
  assert.throws(() => manifestProjectId({ project_slug: 5 }), /project_id is required/);
  // The display reader agrees with the identity reader, and still names an invalid explicit id.
  assert.equal(manifestDisplayId({ project_slug: "cal.diy" }), "cal-diy");
  assert.equal(manifestDisplayId({ project_id: "Cal.Diy" }), "cal.diy");
  assert.equal(manifestDisplayId({}), undefined);
  assert.equal(manifestDisplayId(undefined), undefined);
});

test("the manifest index reads a dotted legacy slug as its canonical id, and still catches a real conflict", async () => {
  const base = realpathSync(mkdtempSync("/tmp/pjan-140-index-"));
  try {
    const legacy = join(base, "cal.diy", ".project.json");
    put(legacy, '{\n  "project_slug": "cal.diy",\n  "project_name": "cal.diy"\n}\n');
    const read = await readManifest(legacy);
    assert.equal(read.id, "cal-diy");
    assert.equal(recordFromManifest(read.manifest, legacy).project_id, "cal-diy");

    const agreeing = join(base, "agree", ".project.json");
    put(agreeing, '{"project_id": "cal-diy", "project_slug": "cal.diy", "project_name": "x"}\n');
    assert.equal((await readManifest(agreeing)).id, "cal-diy", "a slug that derives to the id agrees with it");

    const conflicting = join(base, "conflict", ".project.json");
    put(conflicting, '{"project_id": "other", "project_slug": "cal.diy", "project_name": "x"}\n');
    await assert.rejects(readManifest(conflicting), /Conflicting project_id and project_slug/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("pj audit names the id, and pj migrate writes it instead of blocking", () => {
  const f = fixture("cal.diy", { project_slug: "cal.diy", project_name: "cal.diy" });
  try {
    const before = f.audit();
    assert.equal(before.status, "fail");
    assert.ok(
      before.details.includes('legacy project_slug "cal.diy" should be migrated to project_id "cal-diy"'),
      JSON.stringify(before.details),
    );
    const migrated = f.migrate();
    assert.equal(migrated.status, "applied", JSON.stringify(migrated));
    const manifest = f.manifest();
    assert.equal(manifest.project_id, "cal-diy");
    assert.equal("project_slug" in manifest, false, "the legacy key is migrated away");
    assert.equal(manifest.project_name, "cal.diy", "the display name is kept as written");
    assert.equal(f.audit().status, "pass");
    assert.equal(f.migrate().status, "noop");
  } finally { f.close(); }
});

test("an explicit invalid project_id still blocks and is left untouched", () => {
  const raw = '{\n  "project_id": "cal.diy",\n  "project_name": "cal.diy"\n}\n';
  const f = fixture("cal.diy", raw);
  try {
    const result = f.migrate();
    assert.equal(result.status, "blocked");
    assert.match(result.summary, /Invalid project_id: cal\.diy/);
    assert.equal(readFileSync(join(f.repo, ".project.json"), "utf8"), raw);
  } finally { f.close(); }
});

test("a dotted repo directory with no manifest gets a canonical id", () => {
  const f = fixture("my.repo", undefined);
  try {
    assert.equal(f.migrate().status, "applied");
    assert.equal(f.manifest().project_id, "my-repo");
  } finally { f.close(); }
});

test("pj init adopts and pj info reads a dotted legacy slug as its canonical id", () => {
  const f = fixture("adopt.me", { project_slug: "adopt.me", project_name: "adopt.me" });
  try {
    const plan = f.run(["init", "adopt.me", "--target-dir", f.repo, "--registry", join(f.base, "registry.yaml"), "--skip-board", "--no-tui"]);
    assert.equal(plan.exit, 0, JSON.stringify(plan.report).slice(0, 2000));
    assert.equal(plan.report.ok, true);
    assert.match(JSON.stringify(plan.report), /"project_id":"adopt-me"/);
    assert.doesNotMatch(JSON.stringify(plan.report), /"project_id":"adopt\.me"/);
    assert.equal(existsSync(join(f.base, "registry.yaml")), false, "a plan without --apply writes no registry");

    const info = f.run(["info", "--registry", join(f.base, "registry.yaml")]);
    assert.equal(info.report.ok, true, JSON.stringify(info.report));
    assert.equal(info.report.project_id, "adopt-me");
  } finally { f.close(); }
});

test("a legacy slug that slugifies to nothing still blocks pj migrate and is left untouched", () => {
  const raw = '{\n  "project_slug": "...",\n  "project_name": "dots"\n}\n';
  const f = fixture("dots", raw);
  try {
    const result = f.migrate();
    assert.equal(result.status, "blocked");
    assert.match(result.summary, /Invalid project_id/);
    assert.equal(readFileSync(join(f.repo, ".project.json"), "utf8"), raw);
  } finally { f.close(); }
});

test("pj board slug, pj info and pj dashboard all agree on the derived id, and still catch a conflict", () => {
  const legacy = fixture("cal.diy", { project_slug: "cal.diy", project_name: "cal.diy" });
  try {
    const slug = spawnSync(process.execPath, [cli, "board", "slug", "--json"], { cwd: legacy.repo, env: hermeticEnv({ HOME: join(legacy.base, "home") }), encoding: "utf8" });
    assert.equal(slug.status, 0, slug.stderr);
    assert.equal(JSON.parse(slug.stdout), "cal-diy", "pj board slug must name the same id pj info does");
  } finally { legacy.close(); }

  const agreeing = fixture("cal.diy", { project_id: "cal-diy", project_slug: "cal.diy", project_name: "cal.diy" });
  try {
    const info = agreeing.run(["info", "--registry", join(agreeing.base, "registry.yaml")]);
    assert.equal(info.report.ok, true, JSON.stringify(info.report));
    assert.equal(info.report.project_id, "cal-diy");
    const dashboard = spawnSync(process.execPath, [cli, "dashboard", "--print"], { cwd: agreeing.repo, env: hermeticEnv({ HOME: join(agreeing.base, "home") }), encoding: "utf8" });
    assert.equal(dashboard.status, 0, dashboard.stderr);
    assert.match(dashboard.stdout, /cal-diy\s*$/, "a dotted slug that derives to the id agrees with it");
  } finally { agreeing.close(); }

  const conflicting = fixture("cal.diy", { project_id: "other", project_slug: "cal.diy", project_name: "cal.diy" });
  try {
    const info = spawnSync(process.execPath, [cli, "info", "--json", "--registry", join(conflicting.base, "registry.yaml")], { cwd: conflicting.repo, env: hermeticEnv({ HOME: join(conflicting.base, "home") }), encoding: "utf8" });
    assert.notEqual(info.status, 0);
    assert.match(info.stdout + info.stderr, /Conflicting project identities/);
    const dashboard = spawnSync(process.execPath, [cli, "dashboard", "--print"], { cwd: conflicting.repo, env: hermeticEnv({ HOME: join(conflicting.base, "home") }), encoding: "utf8" });
    assert.notEqual(dashboard.status, 0);
    assert.match(dashboard.stdout + dashboard.stderr, /Conflicting project_id and project_slug/);
  } finally { conflicting.close(); }
});
