import "./helpers/hermetic-suite.mjs";
// PJAN-221 F-01: with a `_bmad/scripts` restore gap AND installer-path work
// beyond it, the retired-link ownership preflight must refuse BEFORE any
// restore write. The landed candidate restored five scripts first and only
// then refused an unknown-provenance `bmad-my-personal` link, claiming
// `wroteNothing: true` after real writes. This suite pins, through the real
// `pj migrate bmad.scaffold` entrypoint and the REAL pinned bmad-method
// package (a network contract, see NPM_PROBE_SUITES in
// tests/helpers/hermetic-env.mjs):
//
//   1. mixed restore+rest+conflict: preview and apply both return `blocked`,
//      name the conflicting path with the reason and the manual step, list no
//      changedFiles, write nothing (deep snapshot identical, no _bmad/scripts),
//      and never identify the custom link as retired; the proven-retired link
//      beside it is not unlinked either (the whole plan is validated first).
//   2. pure scripts-only restore (no rest, no conflict): unchanged behavior —
//      the restore applies with no provenance preflight interference and the
//      restored bytes are the verified package's.
//   3. restore+rest without a conflict: the preflight passes the migration
//      through; the preview reports the restore and the retired-link eviction
//      and writes nothing.
//   4. PJAN-39: restore+rest on a newer, unverified recorded BMAD version: the
//      installer path will refuse that version, so nothing is restored either.
//   5. PJAN-39: bmad.integrity names an installer version, so a scripts-only
//      scaffold gap never stands in for the installer run that restores skills.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { after } from "node:test";
import { bundleDir, bundleSrc } from "./helpers/bundle-src.mjs";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const workspace = hermeticScratch("pjan-221-restore-refusal-");
let bundles;
after(() => {
  rmSync(workspace, { recursive: true, force: true });
  if (bundles) rmSync(bundles, { recursive: true, force: true });
});
process.env.GIT_CEILING_DIRECTORIES = workspace;

bundles = bundleDir("pjan-221-restore-refusal-bundle-");
const cli = join(bundles, "index.mjs");
bundleSrc({ entryPoints: [join(root, "src", "index.ts")], outfile: cli });
const exportsBundle = join(bundles, "exports.mjs");
bundleSrc({
  stdin: {
    contents: 'export { resolveBmadInstallerPackage, BMAD_INSTALLER_VERSION } from "./src/parity/rules";',
    resolveDir: root,
  },
  outfile: exportsBundle,
});
const { resolveBmadInstallerPackage, BMAD_INSTALLER_VERSION } = await import(exportsBundle);

// The REAL pinned package: the restore copies its bytes and only its verified
// installer fingerprint passes. An exact version resolves offline from a warm
// npx cache; a cold one is the bounded network contract this suite declares.
const pkg = await resolveBmadInstallerPackage(BMAD_INSTALLER_VERSION);
assert.equal(pkg.version, BMAD_INSTALLER_VERSION, `real pinned package unavailable: ${pkg.reason}`);
const pkgScripts = readdirSync(join(pkg.root, "src", "scripts")).filter((name) => name.endsWith(".py")).sort();
const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

const failures = [];
function check(name, fn) {
  try { fn(); console.log(`  ok   ${name}`); }
  catch (err) { failures.push(name); console.log(`  FAIL ${name}\n       ${String(err.message).split("\n").join("\n       ")}`); }
}

function snapshot(path) {
  let stat;
  try { stat = lstatSync(path); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
  if (stat.isSymbolicLink()) return { link: readlinkSync(path) };
  if (stat.isDirectory()) return Object.fromEntries(readdirSync(path).sort().map((name) => [name, snapshot(join(path, name))]));
  return { bytes: readFileSync(path).toString("base64") };
}

/**
 * An installed BMAD project at the pin whose `_bmad/scripts` are missing (the
 * restore gap) with the install's own files-manifest.csv attesting the pinned
 * package's bytes for each of them. `restGap` adds a wrong project_name to
 * `_bmad/config.toml`, leaving installer-path work beyond the restore.
 */
function installedProject(base, { restGap, version = BMAD_INSTALLER_VERSION, skills = [] }) {
  const project = join(base, "project"), home = join(base, "home"), catalog = join(base, "catalog");
  const put = (path, content) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); };
  mkdirSync(join(project, ".agents", "skills"), { recursive: true });
  for (const dir of [home, ...["all-skills", "sets", "packs"].map((name) => join(catalog, name))]) mkdirSync(dir, { recursive: true });
  put(join(project, ".project.json"), JSON.stringify({ project_name: "project" }));
  put(join(project, ".agents", "skills.json"), JSON.stringify({ inherit_global: false, skills: [] }));
  put(join(project, "_bmad", "_config", "manifest.yaml"), `installation:\n  version: ${version}\nmodules:\n  - name: core\n`);
  put(join(project, "_bmad", "config.toml"), `[core]\nproject_name = "${restGap ? "WRONG PROJECT" : "project"}"\n`);
  put(join(project, "_bmad", "core", "config.yaml"), "project_name: project\n");
  put(join(project, "_bmad", "_config", "files-manifest.csv"),
    "type,name,module,path,hash\n" + pkgScripts.map((name) => `py,${name.slice(0, -3)},scripts,scripts/${name},${hash(join(pkg.root, "src", "scripts", name))}`).join("\n") + "\n"
    + skills.map((id) => `md,SKILL,core,core/${id}/SKILL.md,${"0".repeat(64)}\n`).join(""));
  if (skills.length) put(join(project, "_bmad", "_config", "skill-manifest.csv"),
    "canonicalId,name,description,module,path\n" + skills.map((id) => `"${id}","${id}","","core","_bmad/core/${id}/SKILL.md"\n`).join(""));
  return { project, home, catalog };
}

function envFor(base, home, catalog) {
  return hermeticEnv({
    HOME: home, XDG_CACHE_HOME: join(home, ".cache"), XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".state"),
    TMPDIR: base, PJ_SKILLS_REGISTRY_ROOT: catalog, PJ_BMAD_INSTALLER: pkg.entry,
    PJ_PROJECT_REGISTRY: join(base, "registry.yaml"), GIT_CEILING_DIRECTORIES: workspace,
  });
}

function migrate(project, base, home, catalog, dryRun, rule = "bmad.scaffold") {
  const env = envFor(base, home, catalog);
  const result = spawnSync(process.execPath, [cli, "migrate", rule, project, "--json", ...(dryRun ? ["--dry-run"] : [])], {
    cwd: join(project, ".."), encoding: "utf8", env, timeout: 120_000,
  });
  assert.equal(result.error, undefined);
  const finding = JSON.parse(result.stdout).results.find((item) => item.id === rule);
  assert.ok(finding, result.stdout);
  return { result, finding };
}

check("mixed restore gap + installer rest + unknown-provenance link refuses before any write", () => {
  const base = join(workspace, "mixed");
  const { project, home, catalog } = installedProject(base, { restGap: true });
  const mine = join(base, "user", "bmad-my-personal");
  mkdirSync(mine, { recursive: true });
  writeFileSync(join(mine, "SKILL.md"), "CUSTOM USER CONTENT\n");
  symlinkSync(mine, join(project, ".agents", "skills", "bmad-my-personal"));
  const packSkill = join(catalog, "packs", "bmad", "6.0.0", "skills", "bmad-aaa-retired");
  mkdirSync(packSkill, { recursive: true });
  writeFileSync(join(packSkill, "SKILL.md"), "PACK BYTES\n");
  symlinkSync(packSkill, join(project, ".agents", "skills", "bmad-aaa-retired"));
  const before = snapshot(project);
  const reports = [true, false].map((dryRun) => {
    const { result, finding } = migrate(project, base, home, catalog, dryRun);
    const text = JSON.stringify(finding);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(finding.status, "blocked", text);
    assert.equal(finding.wroteNothing, true, text);
    assert.deepEqual(finding.changedFiles, [], text);
    assert.ok(text.includes(".agents/skills/bmad-my-personal"), `finding does not name the conflicting path: ${text}`);
    assert.match(text, /no proof it belongs to the retired BMAD pack/);
    assert.match(text, /review and relocate this link before retrying/);
    assert.match(text, /refusing _bmad\/scripts restore and installer before any change/);
    assert.doesNotMatch(text, /retired BMAD pack symlink/);
    return finding;
  });
  assert.deepEqual(reports[0], reports[1], "preview and apply must classify identically");
  // No restore write, no unlink, no installer: the whole project is byte-identical.
  assert.deepEqual(snapshot(project), before, "the refusal mutated the project");
  assert.equal(existsSync(join(project, "_bmad", "scripts")), false, "the restore wrote scripts before the refusal");
  assert.equal(readlinkSync(join(project, ".agents", "skills", "bmad-my-personal")), mine);
  assert.equal(readlinkSync(join(project, ".agents", "skills", "bmad-aaa-retired")), packSkill, "the proven-retired link was unlinked before the plan was validated");
  assert.equal(readFileSync(join(mine, "SKILL.md"), "utf8"), "CUSTOM USER CONTENT\n");
});

check("pure scripts-only restore still applies without the preflight interfering", () => {
  const base = join(workspace, "pure-restore");
  const { project, home, catalog } = installedProject(base, { restGap: false });
  const { result, finding } = migrate(project, base, home, catalog, false);
  const text = JSON.stringify(finding);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(finding.status, "applied", text);
  assert.match(finding.summary, /Restored the missing _bmad\/scripts from the verified pinned bmad-method package \(no reinstall\)/);
  for (const name of pkgScripts) {
    const restored = join(project, "_bmad", "scripts", name);
    assert.ok(finding.changedFiles.includes(restored), `${restored} not in changedFiles: ${text}`);
    assert.equal(hash(restored), hash(join(pkg.root, "src", "scripts", name)), `${name} bytes differ from the pinned package`);
  }
  assert.equal(finding.wroteNothing, undefined, text);
});

check("restore + rest without a conflict passes the preflight; preview writes nothing", () => {
  const base = join(workspace, "restore-rest-clean");
  const { project, home, catalog } = installedProject(base, { restGap: true });
  const packSkill = join(catalog, "packs", "bmad", "6.0.0", "skills", "bmad-aaa-retired");
  mkdirSync(packSkill, { recursive: true });
  writeFileSync(join(packSkill, "SKILL.md"), "PACK BYTES\n");
  symlinkSync(packSkill, join(project, ".agents", "skills", "bmad-aaa-retired"));
  const before = snapshot(project);
  const { result, finding } = migrate(project, base, home, catalog, true);
  const text = JSON.stringify(finding);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(finding.status, "applied", text);
  assert.match(finding.summary, /Would restore the missing _bmad\/scripts/);
  assert.match(finding.details.join("\n"), /retired BMAD pack symlink \.agents\/skills\/bmad-aaa-retired/);
  for (const name of pkgScripts) assert.ok(finding.changedFiles.includes(join(project, "_bmad", "scripts", name)), `preview does not list scripts/${name}`);
  assert.deepEqual(snapshot(project), before, "the preview mutated the project");
});

check("PJAN-39: a newer, unverified recorded version refuses before the restore writes", () => {
  const base = join(workspace, "restore-rest-unverified");
  const { project, home, catalog } = installedProject(base, { restGap: true, version: "6.99.0" });
  const before = snapshot(project);
  for (const dryRun of [true, false]) {
    const { result, finding } = migrate(project, base, home, catalog, dryRun);
    const text = JSON.stringify(finding);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(finding.status, "blocked", text);
    assert.equal(finding.wroteNothing, true, text);
    assert.match(finding.summary, /installed BMAD 6\.99\.0 is newer than the pinned installer/);
    assert.deepEqual(snapshot(project), before, "the refusal mutated the project");
  }
});

check("PJAN-39: a missing skill still gets the installer when the scripts are missing too", () => {
  const base = join(workspace, "integrity-with-script-gap");
  const { project, home, catalog } = installedProject(base, { restGap: false, skills: ["bmad-alpha"] });
  const before = snapshot(project);
  const { finding } = migrate(project, base, home, catalog, true, "bmad.integrity");
  const text = JSON.stringify(finding);
  assert.equal(finding.status, "applied", text);
  assert.ok(finding.details.some((line) => /^Would run: .* install --yes /.test(line)), `no installer run in the plan: ${text}`);
  assert.ok(finding.changedFiles.includes(join(project, ".agents", "skills", "bmad-alpha")), text);
  assert.deepEqual(snapshot(project), before, "the preview mutated the project");
});

if (failures.length) {
  console.error(`\npjan-221-restore-refusal: ${failures.length} check(s) failed: ${failures.join(", ")}`);
  process.exit(1);
}
console.log("pjan-221 restore-refusal regressions passed");
