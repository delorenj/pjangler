import "./helpers/hermetic-suite.mjs";
// PJAN-221: retired-pack eviction removes a bmad-* symlink ONLY on positive proof that it belongs to the retired
// BMAD pack. PJAN-76 made the lexical link text the proof; this suite pins the whole ownership boundary through
// the real `pj migrate bmad.scaffold|bmad.version` entrypoint (preview, apply, repeat):
//
//   1. KEPT, never removed, reported with the path, why it was kept and the manual step:
//        a link to a user dir outside any pack (live, dangling, absolute, relative); a link to another pack or to
//        the plain catalog; a link to the retired-pack path of ANOTHER skill name; a link whose retired-pack path
//        has a symlinked leaf that leaves the pack (the pack would not own what it resolves to); a bmad-* real
//        directory or file (never a candidate: the eviction only ever unlinks symlinks; what the bmad-method
//        installer itself then does to a real bmad-* directory is outside this rule, see the CHANGELOG).
//   2. EVICTED, the legitimate case: a link whose own text names `packs/bmad/<ver>/skills/<its name>` under a
//      known registry root, live or dangling, absolute or relative, in every supported skills root.
//   3. One kept entry refuses the whole migration before any write (no partial eviction), and the preview
//      classifies exactly like the apply.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { after } from "node:test";
import { bundleDir, bundleSrc } from "./helpers/bundle-src.mjs";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";
import { createBmadInstallerFixture } from "./helpers/pack-fixture.mjs";

const root = resolve(import.meta.dirname, "..");
const workspace = hermeticScratch("pjan-221-");
let bundles;
after(() => {
  rmSync(workspace, { recursive: true, force: true });
  if (bundles) rmSync(bundles, { recursive: true, force: true });
});
process.env.GIT_CEILING_DIRECTORIES = workspace;
const bmadInstaller = createBmadInstallerFixture(workspace);

// The CLI is bundled from src/ (never dist/), so the suite tests the source it sits beside.
bundles = bundleDir("pjan-221-bundle-");
const cli = join(bundles, "index.mjs");
bundleSrc({ entryPoints: [join(root, "src", "index.ts")], outfile: cli });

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

const NAME = "bmad-help";
const PACK = ["packs", "bmad", "6.0.0", "skills"];

/**
 * Every scenario: what lives at the link, plus whether the pack may evict it. `make(ctx)` builds the target tree
 * and returns the link text (absolute) or { entry: "dir" | "file" } for a non-symlink.
 */
const SCENARIOS = [
  { id: "user-dir-live", kept: true, make: ({ base }) => userSkill(base, "my-skills") },
  { id: "user-dir-dangling", kept: true, make: ({ base }) => join(base, "user", "nothing-here", NAME) },
  { id: "other-pack", kept: true, make: ({ base, catalog }) => skillDir(join(catalog, "packs", "other", "6.0.0", "skills", NAME)) },
  { id: "catalog-all-skills", kept: true, make: ({ catalog }) => skillDir(join(catalog, "all-skills", NAME)) },
  { id: "other-skill-name", kept: true, make: ({ catalog }) => skillDir(join(catalog, ...PACK, "bmad-someone-else")) },
  { id: "pack-skill-subpath", kept: true, make: ({ catalog }) => skillDir(join(catalog, ...PACK, NAME, "nested")) },
  { id: "pack-leaf-alias-to-user-dir", kept: true, make: ({ base, catalog }) => {
    const mine = userSkill(base, "leaf-alias-target");
    mkdirSync(join(catalog, ...PACK), { recursive: true });
    symlinkSync(mine, join(catalog, ...PACK, NAME));
    return join(catalog, ...PACK, NAME);
  } },
  { id: "pack-leaf-alias-dangling-outside", kept: true, make: ({ base, catalog }) => {
    mkdirSync(join(catalog, ...PACK), { recursive: true });
    symlinkSync(join(base, "user", "gone", NAME), join(catalog, ...PACK, NAME));
    return join(catalog, ...PACK, NAME);
  } },
  { id: "pack-leaf-alias-to-prefix-sibling", kept: true, make: ({ base, catalog }) => {
    // `<catalog>-user` shares the registry root's string prefix but is a sibling tree, not inside it.
    const mine = skillDir(join(`${catalog}-user`, "skills", NAME));
    mkdirSync(join(catalog, ...PACK), { recursive: true });
    symlinkSync(mine, join(catalog, ...PACK, NAME));
    return join(catalog, ...PACK, NAME);
  } },
  { id: "pack-leaf-relative-dangling-outside", kept: true, make: ({ base, catalog }) => {
    mkdirSync(join(catalog, ...PACK), { recursive: true });
    symlinkSync(relative(join(catalog, ...PACK), join(base, "user", "gone", NAME)), join(catalog, ...PACK, NAME));
    return join(catalog, ...PACK, NAME);
  } },
  { id: "pack-leaf-relative-dangling-inside", kept: false, make: ({ catalog }) => {
    mkdirSync(join(catalog, ...PACK), { recursive: true });
    symlinkSync(relative(join(catalog, ...PACK), join(catalog, "all-skills", "gone", NAME)), join(catalog, ...PACK, NAME));
    return join(catalog, ...PACK, NAME);
  } },
  { id: "pack-leaf-chain-dangling-outside", kept: true, make: ({ base, catalog }) => {
    // Inside the registry for one hop, then out to a dangling path in the operator's tree.
    mkdirSync(join(catalog, ...PACK), { recursive: true });
    symlinkSync(join(base, "user", "gone", NAME), join(catalog, "all-skills", "alias-out"));
    symlinkSync(join(catalog, "all-skills", "alias-out"), join(catalog, ...PACK, NAME));
    return join(catalog, ...PACK, NAME);
  } },
  { id: "pack-leaf-chain-dangling-inside", kept: false, make: ({ catalog }) => {
    mkdirSync(join(catalog, ...PACK), { recursive: true });
    symlinkSync(join(catalog, "all-skills", "gone", NAME), join(catalog, "all-skills", "alias-in"));
    symlinkSync(join(catalog, "all-skills", "alias-in"), join(catalog, ...PACK, NAME));
    return join(catalog, ...PACK, NAME);
  } },
  { id: "pack-leaf-dotdot-through-alias", kept: true, make: ({ base, catalog }) => {
    // `all-skills/dirlink/../gone` is lexically inside the registry but physically beside the user's directory.
    mkdirSync(join(base, "user", "x", "dir"), { recursive: true });
    symlinkSync(join(base, "user", "x", "dir"), join(catalog, "all-skills", "dirlink"));
    mkdirSync(join(catalog, ...PACK), { recursive: true });
    symlinkSync(`../../../../all-skills/dirlink/../gone/${NAME}`, join(catalog, ...PACK, NAME));
    return join(catalog, ...PACK, NAME);
  } },
  { id: "pack-leaf-loop", kept: true, make: ({ catalog }) => {
    mkdirSync(join(catalog, ...PACK), { recursive: true });
    symlinkSync(join(catalog, "all-skills", "loop-b"), join(catalog, "all-skills", "loop-a"));
    symlinkSync(join(catalog, "all-skills", "loop-a"), join(catalog, "all-skills", "loop-b"));
    symlinkSync(join(catalog, "all-skills", "loop-a"), join(catalog, ...PACK, NAME));
    return join(catalog, ...PACK, NAME);
  } },
  { id: "pack-parent-alias-to-user-dir", kept: true, make: ({ base, catalog }) => {
    const mine = userSkill(base, "6.0.0-as-skills");
    mkdirSync(join(catalog, "packs", "bmad", "6.0.0"), { recursive: true });
    symlinkSync(join(base, "user", "6.0.0-as-skills"), join(catalog, ...PACK));
    return join(catalog, ...PACK, NAME);
  } },
  { id: "pack-leaf-link-into-registry-live", kept: false, make: ({ catalog }) => {
    // A pack skill that is a link to the registry's own all-skills copy is the pack's content.
    const own = skillDir(join(catalog, "all-skills", NAME));
    mkdirSync(join(catalog, ...PACK), { recursive: true });
    symlinkSync(own, join(catalog, ...PACK, NAME));
    return join(catalog, ...PACK, NAME);
  } },
  { id: "pack-leaf-link-into-registry-dangling", kept: false, make: ({ catalog }) => {
    mkdirSync(join(catalog, ...PACK), { recursive: true });
    symlinkSync(join(catalog, "all-skills", "gone", NAME), join(catalog, ...PACK, NAME));
    return join(catalog, ...PACK, NAME);
  } },
  { id: "real-directory", kept: true, entry: "dir" },
  { id: "real-file", kept: true, entry: "file" },
  { id: "retired-live", kept: false, make: ({ catalog }) => skillDir(join(catalog, ...PACK, NAME)) },
  { id: "retired-dangling", kept: false, make: ({ catalog }) => join(catalog, ...PACK, NAME) },
];

function skillDir(dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "USER BYTES\n");
  return dir;
}
function userSkill(base, dirName) { return skillDir(join(base, "user", dirName, NAME)); }

for (const ruleId of ["bmad.scaffold", "bmad.version"]) {
  for (const linkKind of ["absolute", "relative"]) {
    for (const skillsRoot of [".agents", ".claude"]) {
      for (const scenario of SCENARIOS) {
        check(`${ruleId} ${linkKind} ${skillsRoot}/skills ${scenario.id}`, () => {
          const base = join(workspace, ruleId, linkKind, skillsRoot, scenario.id);
          const project = join(base, "project"), home = join(base, "home"), catalog = join(base, "catalog");
          const skills = join(project, skillsRoot, "skills");
          mkdirSync(join(project, ".agents", "skills"), { recursive: true });
          mkdirSync(skills, { recursive: true });
          for (const dir of [home, ...["all-skills", "sets", "packs"].map((n) => join(catalog, n))]) mkdirSync(dir, { recursive: true });
          writeFileSync(join(project, ".project.json"), JSON.stringify({ project_name: "project" }));
          writeFileSync(join(project, ".agents", "skills.json"), JSON.stringify({ inherit_global: false, skills: [] }));
          if (ruleId === "bmad.version") {
            mkdirSync(join(project, "_bmad", "_config"), { recursive: true });
            writeFileSync(join(project, "_bmad", "_config", "manifest.yaml"), "installation:\n  version: 1.0.0\nmodules:\n  - name: core\n");
            mkdirSync(join(home, ".cache", "pjangler"), { recursive: true });
            writeFileSync(join(home, ".cache", "pjangler", "bmad-dist-tags.json"), JSON.stringify({ fetchedAt: Date.now(), distTags: { latest: "6.13.0", next: "6.13.0" } }));
          }
          const entry = join(skills, NAME);
          let userBytes = null, kind = "link";
          if (scenario.entry === "dir") { kind = "dir"; mkdirSync(entry); writeFileSync(join(entry, "SKILL.md"), "USER AUTHORED DIR\n"); userBytes = "USER AUTHORED DIR\n"; }
          else if (scenario.entry === "file") { kind = "file"; writeFileSync(entry, "USER AUTHORED FILE\n"); userBytes = "USER AUTHORED FILE\n"; }
          else {
            const absolute = scenario.make({ base, catalog });
            symlinkSync(linkKind === "absolute" ? absolute : relative(skills, absolute), entry);
          }
          const linkText = kind === "link" ? readlinkSync(entry) : null;
          const targetBefore = kind === "link" ? snapshot(join(base, "user")) : null;
          const catalogBefore = snapshot(catalog);
          const env = hermeticEnv({
            HOME: home, XDG_CACHE_HOME: join(home, ".cache"), XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".state"),
            TMPDIR: base, PJ_SKILLS_REGISTRY_ROOT: catalog, PJ_BMAD_INSTALLER: bmadInstaller,
            PJ_PROJECT_REGISTRY: join(base, "registry.yaml"), GIT_CEILING_DIRECTORIES: workspace,
          });
          const label = `${skillsRoot}/skills/${NAME}`;
          for (const [run, dryRun] of [true, false, false].entries()) {
            const before = snapshot(project);
            const result = spawnSync(process.execPath, [cli, "migrate", ruleId, project, "--json", ...(dryRun ? ["--dry-run"] : [])], {
              cwd: base, encoding: "utf8", env, timeout: 120_000,
            });
            assert.equal(result.error, undefined);
            const finding = JSON.parse(result.stdout).results.find((item) => item.id === ruleId);
            assert.ok(finding, result.stdout);
            const text = JSON.stringify(finding);
            if (scenario.kept && kind === "link") {
              // Refused before any write: names the path, why it was kept and the manual step.
              assert.equal(finding.status, "blocked", result.stdout);
              assert.equal(result.status, 1, result.stdout);
              assert.deepEqual(finding.changedFiles, []);
              assert.ok(text.includes(label), `finding does not name ${label}: ${text}`);
              assert.match(text, /no proof it belongs to the retired BMAD pack/);
              assert.match(text, /left in place/);
              assert.match(text, /review and relocate this link/);
              assert.doesNotMatch(text, /retired BMAD pack symlink/);
              assert.equal(readlinkSync(entry), linkText, "a kept link was removed or rewritten");
              assert.deepEqual(snapshot(project), before, "a refusal mutated the project");
              assert.deepEqual(snapshot(join(base, "user")), targetBefore, "a link target changed");
            } else if (kind !== "link") {
              // Not a candidate at all: a real directory or file is never unlinked by the eviction.
              assert.doesNotMatch(text, /retired BMAD pack symlink/);
              assert.ok(!finding.changedFiles.includes(entry), `${entry} is in changedFiles`);
              if (dryRun) assert.deepEqual(snapshot(project), before, "preview mutated the project");
              assert.ok(existsSync(entry), "a real bmad-* entry was removed");
              if (kind === "file") assert.equal(readFileSync(entry, "utf8"), userBytes);
            } else {
              assert.equal(result.status, 0, result.stdout);
              if (run < 2) {
                assert.ok(finding.changedFiles.includes(entry), result.stdout);
                assert.match(finding.details.join("\n"), new RegExp(`retired BMAD pack symlink ${label.replace(/[.\\/]/g, "\\$&")}`));
              } else assert.doesNotMatch(finding.details.join("\n"), /retired BMAD pack symlink/);
              if (dryRun) { assert.equal(readlinkSync(entry), linkText); assert.deepEqual(snapshot(project), before, "preview mutated the project"); }
              else assert.equal(lstatSync(entry).isSymbolicLink(), false, "the proven retired link was not evicted");
            }
            assert.deepEqual(snapshot(catalog), catalogBefore, "catalog bytes changed");
          }
        });
      }
    }
  }
}

check("one kept link refuses before any eviction, and the preview classifies the same", () => {
  const base = join(workspace, "mixed");
  const project = join(base, "project"), home = join(base, "home"), catalog = join(base, "catalog");
  const skills = join(project, ".agents", "skills");
  mkdirSync(skills, { recursive: true });
  for (const dir of [home, ...["all-skills", "sets", "packs"].map((n) => join(catalog, n))]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(project, ".project.json"), JSON.stringify({ project_name: "project" }));
  writeFileSync(join(project, ".agents", "skills.json"), JSON.stringify({ inherit_global: false, skills: [] }));
  const proven = join(skills, "bmad-aaa-retired"), mine = join(skills, "bmad-zzz-mine");
  symlinkSync(join(catalog, ...PACK, "bmad-aaa-retired"), proven);
  symlinkSync(userSkill(base, "mine"), mine);
  const env = hermeticEnv({
    HOME: home, XDG_CACHE_HOME: join(home, ".cache"), XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".state"),
    TMPDIR: base, PJ_SKILLS_REGISTRY_ROOT: catalog, PJ_BMAD_INSTALLER: bmadInstaller,
    PJ_PROJECT_REGISTRY: join(base, "registry.yaml"), GIT_CEILING_DIRECTORIES: workspace,
  });
  const before = snapshot(project);
  const reports = [true, false].map((dryRun) => {
    const result = spawnSync(process.execPath, [cli, "migrate", "bmad.scaffold", project, "--json", ...(dryRun ? ["--dry-run"] : [])], { cwd: base, encoding: "utf8", env, timeout: 120_000 });
    return JSON.parse(result.stdout).results.find((item) => item.id === "bmad.scaffold");
  });
  assert.deepEqual(reports[0], reports[1], "preview and apply must classify identically");
  assert.equal(reports[1].status, "blocked");
  assert.match(JSON.stringify(reports[1]), /bmad-zzz-mine/);
  assert.doesNotMatch(JSON.stringify(reports[1]), /bmad-aaa-retired/, "a proven link is not a finding");
  assert.deepEqual(snapshot(project), before);
});

if (failures.length) {
  console.error(`\npjan-221: ${failures.length} check(s) failed: ${failures.join(", ")}`);
  process.exit(1);
}
console.log("pjan-221 regressions passed");
