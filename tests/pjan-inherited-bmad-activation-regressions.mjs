import "./helpers/hermetic-suite.mjs";
// A fresh CommonProject repo inherits the global bmad pack: `pj init` (skillex
// sync) links every inherited bmad-* name into .agents/skills before
// bmad.scaffold runs. PJAN-76 refused every current activation link so the
// installer could not write through one into the catalog, which left every new
// project blocked forever ("is a current skill activation; refusing installer
// collision") with nothing an operator could do short of hand-unlinking.
//
// An INHERITED activation that resolves to exactly its catalog skill is
// skillex's projection, so it makes way: the link is unlinked (catalog bytes
// untouched), the installer writes its own copy, PJAN-176 excludes the name,
// and skillex relinks every name the installer does not provide. A failed
// install relinks what it moved. Explicit selections keep refusing (F14).
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { spawnSync } from "node:child_process";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";
import { createBmadInstallerFixture } from "./helpers/pack-fixture.mjs";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "..");
const bundle = join(root, "node_modules", ".cache", `pjan-inherited-bmad-${process.pid}.mjs`);
buildSync({
  stdin: {
    contents: 'export { createMiseChecks, createAgentHooksChecks, createBmadChecks } from "./src/parity/rules";',
    resolveDir: root,
  },
  outfile: bundle, bundle: true, packages: "external", platform: "node", format: "esm", logLevel: "warning",
});
const { createMiseChecks, createAgentHooksChecks, createBmadChecks } = await import(pathToFileURL(bundle).href);
rmSync(bundle);

const mise = createMiseChecks().find((check) => check.id === "mise.config-root");
const skills = createAgentHooksChecks().find((check) => check.id === "skills.project-manifest");
const scaffold = createBmadChecks().find((check) => check.id === "bmad.scaffold");

process.env.GIT_CEILING_DIRECTORIES = "/tmp";

function put(path, content) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); }
function skill(name) { return `---\nname: ${name}\ndescription: Catalog ${name}\n---\n# ${name}\nCATALOG BYTES\n`; }

// bmad-help is one the installer provides; bmad-loop-setup is catalog-only.
const CATALOG = ["bmad-help", "bmad-loop-setup", "beta"];

async function fixture({ projectSkills = [] } = {}) {
  const base = realpathSync(mkdtempSync("/tmp/pjan-inherited-bmad-"));
  const project = join(base, "project"), home = join(base, "home"), catalog = join(base, "registry");
  for (const path of [project, home, join(catalog, "sets"), join(catalog, "packs")]) mkdirSync(path, { recursive: true });
  for (const name of CATALOG) put(join(catalog, "all-skills", name, "SKILL.md"), skill(name));
  put(join(home, ".agents", "skills.json"), `${JSON.stringify({ skills: CATALOG })}\n`);
  put(join(project, ".agents", "skills.json"), `${JSON.stringify({ inherit_global: true, skills: projectSkills })}\n`);
  put(join(project, "mise.toml"), '[env]\n_.path = [".mise/scripts"]\n');
  // The real installer lists what it wrote in _bmad/_config/skill-manifest.csv
  // (PJAN-176 keys the handoff on it); the shared fixture predates that.
  const inner = createBmadInstallerFixture(base);
  const installer = join(base, "bin", "bmad-method-with-manifest");
  writeFileSync(installer, `#!/bin/sh
"${inner}" "$@" || exit $?
dir=""; prev=""; for a in "$@"; do [ "$prev" = "--directory" ] && dir="$a"; prev="$a"; done
printf 'canonicalId,name,description,module,path\\n' > "$dir/_bmad/_config/skill-manifest.csv"
for s in bmad-agent-pm bmad-architecture bmad-help; do printf '"%s","%s","Fixture","core","_bmad/core/%s/SKILL.md"\\n' "$s" "$s" "$s" >> "$dir/_bmad/_config/skill-manifest.csv"; done
`);
  chmodSync(installer, 0o755);
  const saved = Object.fromEntries(["PJ_SKILLS_REGISTRY_ROOT", "XDG_STATE_HOME", "PJ_BMAD_INSTALLER", "PJ_BMAD_FIXTURE_FAIL_ONCE_STATE"].map((key) => [key, process.env[key]]));
  process.env.PJ_SKILLS_REGISTRY_ROOT = catalog;
  process.env.XDG_STATE_HOME = join(base, "state");
  process.env.PJ_BMAD_INSTALLER = installer;
  const ctx = { repoRoot: project, targetDir: project, homeDir: home, pjanglerRoot: root, dryRun: false, force: false };
  await mise.migrate(ctx, await mise.audit(ctx));
  const gitEnv = hermeticEnv({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", XDG_CONFIG_HOME: join(base, "xdg"), GIT_CEILING_DIRECTORIES: "/tmp",
    GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" });
  const git = (cwd) => (...args) => {
    const result = spawnSync("git", args, { cwd, env: gitEnv, encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  };
  git(project)("init", "-q");
  git(catalog)("init", "-q");
  git(catalog)("add", "-A");
  git(catalog)("commit", "-qm", "catalog");
  const R = join(project, ".agents", "skills");
  // pj init order: skillex links the inherited selection first.
  const synced = await skills.migrate(ctx, await skills.audit(ctx));
  assert.equal(synced.status, "applied", JSON.stringify(synced.details));
  for (const name of CATALOG) assert.ok(lstatSync(join(R, name)).isSymbolicLink(), `precondition: ${name} is linked`);
  return {
    base, project, ctx, R, catalog,
    catalogBytes: () => Object.fromEntries(CATALOG.map((name) => [name, readFileSync(join(catalog, "all-skills", name, "SKILL.md"), "utf8")])),
    scaffold: async (overrides = {}) => scaffold.migrate({ ...ctx, ...overrides }, await scaffold.audit({ ...ctx, ...overrides })),
    skillsAudit: () => skills.audit(ctx),
    manifest: () => JSON.parse(readFileSync(join(project, ".agents", "skills.json"), "utf8")),
    close() {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      rmSync(base, { recursive: true, force: true });
    },
  };
}

const pristine = Object.fromEntries(CATALOG.map((name) => [name, skill(name)]));

test("a fresh repo's inherited bmad activations make way for the installer; the catalog is untouched", async () => {
  const f = await fixture();
  try {
    const preview = await f.scaffold({ dryRun: true });
    assert.notEqual(preview.status, "blocked", JSON.stringify(preview, null, 2));
    assert.match(preview.details.join("\n"), /would unlink inherited Skillex activation \.agents\/skills\/bmad-help/);
    assert.ok(lstatSync(join(f.R, "bmad-help")).isSymbolicLink(), "a preview unlinks nothing");

    const result = await f.scaffold();
    assert.equal(result.status, "applied", JSON.stringify(result, null, 2));
    assert.deepEqual(f.catalogBytes(), pristine, "the installer never wrote through a link into the catalog");
    const help = lstatSync(join(f.R, "bmad-help"));
    assert.ok(help.isDirectory() && !help.isSymbolicLink(), "bmad-help is the installer's own copy");
    assert.ok(existsSync(join(f.project, "_bmad", "_config", "manifest.yaml")));
    // The handoff excluded the installer's names and relinked the rest.
    assert.ok(f.manifest().exclude?.includes("bmad-help"), JSON.stringify(f.manifest()));
    for (const name of ["bmad-loop-setup", "beta"]) {
      assert.equal(realpathSync(join(f.R, name)), realpathSync(join(f.catalog, "all-skills", name)), `${name} stays an activation`);
    }
    assert.equal((await f.skillsAudit()).status, "pass");
    assert.equal((await scaffold.audit(f.ctx)).status, "pass");
  } finally { f.close(); }
});

test("a failed install relinks the inherited activations it moved", async () => {
  const f = await fixture();
  try {
    process.env.PJ_BMAD_FIXTURE_FAIL_ONCE_STATE = join(f.base, "fail-once");
    const result = await f.scaffold();
    assert.notEqual(result.status, "applied", JSON.stringify(result, null, 2));
    assert.match(result.details.join("\n"), /relinked \d+ inherited Skillex activation/);
    for (const name of CATALOG) {
      assert.ok(lstatSync(join(f.R, name)).isSymbolicLink(), `${name} is linked again`);
      assert.equal(realpathSync(join(f.R, name)), realpathSync(join(f.catalog, "all-skills", name)));
    }
    assert.deepEqual(f.catalogBytes(), pristine);
    const audit = await f.skillsAudit();
    assert.equal(audit.status, "pass", JSON.stringify(audit.details, null, 2));
  } finally { f.close(); }
});

test("an explicit project selection of a bmad-* name still refuses before any write (PJAN-76)", async () => {
  const f = await fixture({ projectSkills: ["bmad-help"] });
  try {
    const link = join(f.R, "bmad-help");
    const before = readlinkSync(link);
    const result = await f.scaffold();
    assert.equal(result.status, "blocked", JSON.stringify(result, null, 2));
    assert.match(JSON.stringify(result.details), /bmad-help is a current skill activation/);
    assert.doesNotMatch(JSON.stringify(result.details), /bmad-loop-setup/, "inherited siblings are not conflicts");
    assert.deepEqual(result.changedFiles, []);
    assert.equal(readlinkSync(link), before);
    assert.ok(lstatSync(join(f.R, "bmad-loop-setup")).isSymbolicLink(), "no sibling was unlinked");
    assert.ok(!existsSync(join(f.project, "_bmad")), "the installer never ran");
    assert.deepEqual(f.catalogBytes(), pristine);
  } finally { f.close(); }
});
