import "./helpers/hermetic-suite.mjs";
// PJAN-233: `pj init` adopts an existing repo that has no _bmad/ and registers it.
//
// What happened (2026-11-25, ~/code/automaticai-store): `pj init --target-dir
// <repo> --skip-board --apply --yes` on a git repo with no _bmad/ wrote
// .project.json, mise.toml and AGENTS.md, projected the operator's global
// Skillex selection into .agents/skills/ (every bmad-* skill as a symlink), and
// then its own bmad.scaffold migration refused those links ("is a current
// skill activation; refusing installer collision"). init reported ok=false and
// the pending registry.upsert was never applied, so the half-adopted repo was
// unregistered.
//
// The level above this one repo: ANY adoption of a repo without _bmad, and ANY
// parity migration that init's own earlier writes can block. So this suite pins
// (1) the order: the links init projects never reach bmad.scaffold as an
// installer collision, and (2) the safety: a user-owned bmad-* link init did
// NOT create still blocks, and (3) the registry: a blocked migration no longer
// leaves the adopted repo unregistered, while the result stays ok=false with
// the blocking phase named.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createBmadInstallerFixture, createSkillexMiseFixture } from "./helpers/pack-fixture.mjs";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "dist", "index.js");
// bmad-help is a name the (fixture) installer provides; bmad-loop-setup is catalog-only.
const CATALOG = ["bmad-help", "bmad-loop-setup", "beta"];

let failures = 0;
function check(label, body) {
  try {
    body();
    console.log(`  ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.log(`  FAIL ${label}: ${error.message.split("\n")[0]}`);
    console.log(error.message.split("\n").slice(1).map((line) => `       ${line}`).join("\n"));
  }
}

const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const skill = (name) => `---\nname: ${name}\ndescription: Catalog ${name}\n---\n# ${name}\nCATALOG BYTES\n`;

/**
 * One machine: a Skillex catalog holding bmad-* skills, an operator whose
 * global selection names them, and an existing git repo with no _bmad/.
 */
function machine(scratch, name) {
  const base = join(scratch, name);
  const home = join(base, "home"), catalog = join(base, "catalog"), repo = join(base, "repo");
  for (const path of [home, join(catalog, "sets"), join(catalog, "packs"), repo]) mkdirSync(path, { recursive: true });
  for (const skillName of CATALOG) put(join(catalog, "all-skills", skillName, "SKILL.md"), skill(skillName));
  put(join(home, ".agents", "skills.json"), `${JSON.stringify({ skills: CATALOG })}\n`);
  put(join(repo, "README.md"), "# adopted repo\n");
  // The real installer lists what it wrote in _bmad/_config/skill-manifest.csv
  // (PJAN-176 keys the handoff on it); the shared fixture predates that.
  const inner = createBmadInstallerFixture(base);
  const installer = join(base, "bin", "bmad-method-with-manifest");
  put(installer, `#!/bin/sh
"${inner}" "$@" || exit $?
dir=""; prev=""; for a in "$@"; do [ "$prev" = "--directory" ] && dir="$a"; prev="$a"; done
printf 'canonicalId,name,description,module,path\\n' > "$dir/_bmad/_config/skill-manifest.csv"
for s in bmad-agent-pm bmad-architecture bmad-help; do printf '"%s","%s","Fixture","core","_bmad/core/%s/SKILL.md"\\n' "$s" "$s" "$s" >> "$dir/_bmad/_config/skill-manifest.csv"; done
`);
  chmodSync(installer, 0o755);
  const fixture = {
    HOME: home,
    PATH: `${createSkillexMiseFixture(base)}:${process.env.PATH}`,
    PJ_SKILLS_REGISTRY_ROOT: catalog,
    PJ_BMAD_INSTALLER: installer,
    PJ_AGENT_HOOKS_LAYER: "0",
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(base, "data"),
    XDG_STATE_HOME: join(base, "state"),
    XDG_CACHE_HOME: join(base, "cache"),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CEILING_DIRECTORIES: base,
    GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    NO_COLOR: "1",
  };
  const git = (cwd, ...args) => {
    const result = spawnSync("git", args, { cwd, env: hermeticEnv(fixture), encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  };
  git(catalog, "init", "-q"); git(catalog, "add", "-A"); git(catalog, "commit", "-qm", "catalog");
  git(repo, "init", "-q", "-b", "main"); git(repo, "add", "-A"); git(repo, "commit", "-qm", "existing repo");
  return { base, home, catalog, repo, fixture, registry: join(base, "registry.yaml") };
}

function init(m, extra = []) {
  const result = spawnSync(
    process.execPath,
    [CLI, "init", "--target-dir", m.repo, "--id", "adopted", "--registry", m.registry, "--skip-board", "--apply", "--yes", "--no-tui", "--json", ...extra],
    { cwd: m.base, encoding: "utf8", env: hermeticEnv(m.fixture), timeout: 600_000 },
  );
  let report;
  try { report = JSON.parse(result.stdout); } catch { report = undefined; }
  return { result, report, text: `${result.stdout}${result.stderr}` };
}

const registered = (m) => existsSync(m.registry) && /^\s*adopted:/m.test(readFileSync(m.registry, "utf8"));
const catalogBytes = (m) => Object.fromEntries(CATALOG.map((name) => [name, readFileSync(join(m.catalog, "all-skills", name, "SKILL.md"), "utf8")]));
const pristine = Object.fromEntries(CATALOG.map((name) => [name, skill(name)]));

console.log("pjan-233 adopt a repo without _bmad");
const scratch = hermeticScratch("pjan-233-");
try {
  const good = machine(scratch, "adopt");
  let adopted;

  check("init adopts a repo with no _bmad whose global selection includes bmad-* skills", () => {
    adopted = init(good);
    assert.equal(adopted.report?.ok, true, `init must succeed:\n${adopted.text}`);
    assert.equal(adopted.result.status, 0, adopted.text);
    assert.ok(!/refusing installer collision/.test(adopted.text), "init's own projection must never read as an installer collision");
  });

  check("the adopted repo is registered", () => {
    assert.ok(registered(good), `registry must carry the adopted project: ${existsSync(good.registry) ? readFileSync(good.registry, "utf8") : "(no registry file)"}`);
  });

  check("_bmad is installed and the installer's names are excluded from the Skillex projection", () => {
    assert.ok(existsSync(join(good.repo, "_bmad", "_config", "manifest.yaml")), "_bmad must be installed");
    const manifest = JSON.parse(readFileSync(join(good.repo, ".agents", "skills.json"), "utf8"));
    assert.ok(Array.isArray(manifest.exclude) && manifest.exclude.includes("bmad-help"), JSON.stringify(manifest));
    const help = lstatSync(join(good.repo, ".agents", "skills", "bmad-help"));
    assert.ok(help.isDirectory() && !help.isSymbolicLink(), "bmad-help is the installer's own copy");
  });

  check("catalog-only skills stay Skillex activations and the catalog is untouched", () => {
    for (const name of ["bmad-loop-setup", "beta"]) {
      assert.equal(realpathSync(join(good.repo, ".agents", "skills", name)), realpathSync(join(good.catalog, "all-skills", name)));
    }
    assert.deepEqual(catalogBytes(good), pristine);
  });

  check("re-running init on the adopted repo is a clean no-op", () => {
    const again = init(good);
    assert.equal(again.report?.ok, true, again.text);
  });

  // A user-owned bmad-* link init did NOT create keeps blocking (PJAN-221).
  const owned = machine(scratch, "owned");
  const userSkill = join(owned.base, "user-skills", "bmad-custom");
  put(join(userSkill, "SKILL.md"), "---\nname: bmad-custom\ndescription: mine\n---\nUSER BYTES\n");
  mkdirSync(join(owned.repo, ".agents", "skills"), { recursive: true });
  symlinkSync(userSkill, join(owned.repo, ".agents", "skills", "bmad-custom"));
  let blocked;

  check("a user-owned bmad-* link init did not create still blocks, naming the blocking phase", () => {
    blocked = init(owned);
    assert.equal(blocked.report?.ok, false, `init must report ok=false:\n${blocked.text}`);
    assert.notEqual(blocked.result.status, 0);
    assert.ok(blocked.report.errors.some((error) => /bmad\.scaffold/.test(error) && /unknown BMAD skill link provenance/.test(error)), JSON.stringify(blocked.report.errors));
    const phase = blocked.report.phases?.find((entry) => entry.id === "bmad.scaffold");
    assert.equal(phase?.status, "failed", JSON.stringify(blocked.report.phases));
  });

  check("the user's link and its bytes are untouched by the refusal", () => {
    const link = join(owned.repo, ".agents", "skills", "bmad-custom");
    assert.ok(lstatSync(link).isSymbolicLink());
    assert.equal(readlinkSync(link), userSkill);
    assert.match(readFileSync(join(userSkill, "SKILL.md"), "utf8"), /USER BYTES/);
    assert.ok(!existsSync(join(owned.repo, "_bmad")), "the installer must not have run over a refused tree");
  });

  check("a blocked migration does not leave the adopted repo unregistered", () => {
    assert.ok(registered(owned), `registry must carry the project even though bmad.scaffold blocked: ${existsSync(owned.registry) ? readFileSync(owned.registry, "utf8") : "(no registry file)"}`);
  });
  check("the verdict stays truthful: ok=false, and the registry finalizer phase names the blocking rule", () => {
    assert.equal(blocked.report?.ok, false);
    const finalizer = blocked.report.phases?.find((entry) => entry.id === "project.registry:finalizer");
    assert.ok(finalizer, JSON.stringify(blocked.report.phases));
    assert.match(finalizer.message, /bmad\.scaffold did not finish/, finalizer.message);
    assert.ok(blocked.report.warnings?.some((warning) => /adopted repo is registered/.test(warning)), JSON.stringify(blocked.report.warnings));
    // Only the registry is finalized: no ticket-provider, link-commit or Krebs tail ran on a blocked repo.
    assert.ok(!blocked.report.phases.some((entry) => entry.id === "project.external:ticket-provider" || entry.id === "project.git:link-commit"), JSON.stringify(blocked.report.phases));
  });

  check("relocating the user's link and re-running init finishes the adoption", () => {
    // PJAN-253: the user's link points at a directory. unlinkSync removes the link
    // itself on every Node; rmSync without `recursive` treats a link to a directory
    // as the directory it points at and throws ERR_FS_EISDIR on Node 24.0-24.6
    // (fixed by 24.15), which turned this check red on any host still on 24.6.
    unlinkSync(join(owned.repo, ".agents", "skills", "bmad-custom"));
    const finished = init(owned);
    assert.equal(finished.report?.ok, true, `init must succeed once the cause is gone:\n${finished.text}`);
    assert.ok(existsSync(join(owned.repo, "_bmad", "_config", "manifest.yaml")));
    assert.ok(registered(owned));
  });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

if (failures) {
  console.log(`pjan-233: ${failures} check(s) failed`);
  process.exit(1);
}
console.log("pjan-233: adopt-without-_bmad regressions passed");
