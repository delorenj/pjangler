import "./helpers/hermetic-suite.mjs";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";
import { createSkillPackFixture } from "./helpers/pack-fixture.mjs";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "dist", "index.js");
const bmadFixtureRoot = mkdtempSync(join("/tmp", "pjan-43-bmad-fixture-"));
const selectedBmadPack = createSkillPackFixture(bmadFixtureRoot);
const cleanup = [bmadFixtureRoot];

function makeHome(name) {
  const home = mkdtempSync(join("/tmp", `pjan-43-${name}-home-`));
  cleanup.push(home);
  mkdirSync(join(home, ".hermes"), { recursive: true });
  const cache = join(home, ".cache", "pjangler");
  mkdirSync(cache, { recursive: true });
  writeFileSync(
    join(cache, "bmad-dist-tags.json"),
    JSON.stringify({ fetchedAt: Date.now(), distTags: { next: "6.11.1-next.1" } }),
  );
  return home;
}

function makeRepo(name) {
  const repo = mkdtempSync(join("/tmp", `pjan-43-${name}-repo-`));
  cleanup.push(repo);
  writeFileSync(join(repo, "AGENTS.md"), "# Fixture agent rules\n");
  writeFileSync(join(repo, "mise.toml"), '[env]\n_.path = [".mise/scripts"]\n');
  return repo;
}

// PJAN-166: bmad.scaffold also requires the config resolver the installer writes.
const RUNTIME_SCRIPTS = ["resolve_config.py", "config_utils.py"];
function writeRuntimeScripts(repo) {
  mkdirSync(join(repo, "_bmad", "scripts"), { recursive: true });
  for (const script of RUNTIME_SCRIPTS) writeFileSync(join(repo, "_bmad", "scripts", script), "# fixture\n");
}

function command(args, { cwd = root, home = makeHome("default"), extraEnv = {} } = {}) {
  return spawnSync("node", [cli, ...args], {
    cwd,
    encoding: "utf8",
    env: hermeticEnv({
      HOME: home,
      XDG_CACHE_HOME: join(home, ".cache"),
      PJ_SKILLS_REGISTRY_ROOT: bmadFixtureRoot,
      SKILLEX_REGISTRY_ROOT: bmadFixtureRoot,
      XDG_STATE_HOME: join(home, ".local", "state"),
      ...extraEnv,
    }),
  });
}

function jsonCommand(args, options) {
  const result = command(args, options);
  assert.ok(result.stdout.trim(), `expected JSON output\nstderr:\n${result.stderr}`);
  return { result, json: JSON.parse(result.stdout) };
}

function finding(report, id) {
  const value = report.rules.find((entry) => entry.id === id);
  assert.ok(value, `missing audit finding ${id}`);
  return value;
}

function migrationResult(report, id) {
  const value = report.results.find((entry) => entry.id === id);
  assert.ok(value, `missing migration result ${id}`);
  return value;
}

function writeCanonicalGitignore(repo) {
  writeFileSync(join(repo, ".gitignore"), ".env\n.env.*\n!.env.op\n");
}

try {
  for (const script of ["provision-packs.py", "sync-skills.py"]) {
    assert.equal(existsSync(join(root, "templates", "commonproject", "template", ".mise", "scripts", script)), false,
      `the packaged template must not ship a second skill writer: ${script}`);
  }

  {
    const repo = makeRepo("skills-safe-alias");
    const home = makeHome("skills-safe-alias");
    const custom = join(repo, ".agents", "skills", "custom-real");
    const privateCustom = join(repo, ".agents", "skills", "bmad-private-custom");
    mkdirSync(custom, { recursive: true });
    mkdirSync(privateCustom, { recursive: true });
    mkdirSync(join(repo, ".agents", "skills", "bmad-agent-pm"), { recursive: true });
    writeFileSync(join(custom, "SKILL.md"), "custom must survive\n");
    writeFileSync(join(privateCustom, "SKILL.md"), "private custom must survive\n");
    writeFileSync(join(repo, ".agents", "skills", "bmad-agent-pm", "COPIED"), "replace canonical collision\n");
    writeFileSync(
      join(repo, ".agents", "skills.json"),
      `${JSON.stringify({
        inherit_global: false,
        skills: [],
      }, null, 2)}\n`,
    );
    mkdirSync(join(repo, ".claude"));
    symlinkSync("../.agents/skills", join(repo, ".claude", "skills"), "dir");

    const first = jsonCommand(["migrate", "skills.project-manifest", repo, "--json"], { home }).json;
    assert.equal(migrationResult(first, "skills.project-manifest").status, "applied");
    assert.equal(readFileSync(join(custom, "SKILL.md"), "utf8"), "custom must survive\n");
    assert.equal(readFileSync(join(privateCustom, "SKILL.md"), "utf8"), "private custom must survive\n");
    assert.equal(readlinkSync(join(repo, ".claude", "skills")), "../.agents/skills");
    const manifest = JSON.parse(readFileSync(join(repo, ".agents", "skills.json"), "utf8"));
    assert.deepEqual(manifest, { inherit_global: false, skills: [] }, "foreign local skills stay unselected and unowned");
    // ...and `bmad-agent-pm` stays the real directory it was. That name is the
    // installer's namespace now, so pjangler must not replace it with a symlink
    // into a pack — the content the test planted has to survive untouched.
    assert.equal(lstatSync(join(repo, ".agents", "skills", "bmad-agent-pm")).isSymbolicLink(), false);
    assert.equal(
      readFileSync(join(repo, ".agents", "skills", "bmad-agent-pm", "COPIED"), "utf8"),
      "replace canonical collision\n",
    );

    const audit = jsonCommand(["audit", repo, "--json"], { home }).json;
    assert.equal(finding(audit, "skills.project-manifest").status, "pass", JSON.stringify(finding(audit, "skills.project-manifest")));
    const second = jsonCommand(["migrate", "skills.project-manifest", repo, "--json"], { home }).json;
    assert.equal(migrationResult(second, "skills.project-manifest").status, "noop");

    const syncScript = join(repo, ".mise", "scripts", "sync-skills.py");
    mkdirSync(join(repo, ".mise", "scripts"), { recursive: true });
    writeFileSync(syncScript, "# retired installed writer\n");
    const drift = finding(jsonCommand(["audit", repo, "--json"], { home }).json, "skills.project-manifest");
    assert.equal(drift.status, "fail");
    assert.equal(drift.fixable, true);
    const repair = jsonCommand(["migrate", "skills.project-manifest", repo, "--json"], { home }).json;
    assert.equal(migrationResult(repair, "skills.project-manifest").status, "applied");
    assert.equal(existsSync(syncScript), false, "repair retires the duplicate writer");
    assert.equal(migrationResult(jsonCommand(["migrate", "skills.project-manifest", repo, "--json"], { home }).json, "skills.project-manifest").status, "noop");
  }

  {
    const repo = makeRepo("skills-script-directory-blocker");
    const home = makeHome("skills-script-directory-blocker");
    const initial = jsonCommand(["migrate", "skills.project-manifest", repo, "--json"], { home }).json;
    assert.equal(migrationResult(initial, "skills.project-manifest").status, "applied");
    const target = join(repo, ".mise", "scripts", "provision-packs.py");
    mkdirSync(target, { recursive: true });
    const sentinel = join(target, "user-sentinel.txt");
    writeFileSync(sentinel, "must remain byte-identical\n");
    const beforeEntries = readdirSync(target);
    const beforeSentinel = readFileSync(sentinel);

    const unsafeAudit = jsonCommand(["audit", repo, "--json"], { home }).json;
    const unsafeFinding = finding(unsafeAudit, "skills.project-manifest");
    assert.equal(unsafeFinding.status, "fail");
    assert.equal(unsafeFinding.fixable, false);
    assert.match(unsafeFinding.details.join("\n"), /Retired writer path is not a regular file|retired.*directory/i);

    const blocked = jsonCommand(["migrate", "skills.project-manifest", repo, "--json"], { home }).json;
    const blockedResult = migrationResult(blocked, "skills.project-manifest");
    assert.equal(blockedResult.status, "blocked", JSON.stringify(blockedResult));
    assert.deepEqual(blockedResult.changedFiles, []);
    assert.deepEqual(readdirSync(target), beforeEntries);
    assert.deepEqual(readFileSync(sentinel), beforeSentinel);
    const postAudit = jsonCommand(["audit", repo, "--json"], { home }).json;
    assert.equal(finding(postAudit, "skills.project-manifest").status, "fail");
    assert.equal(finding(postAudit, "skills.project-manifest").fixable, false);
  }

  {
    const repo = makeRepo("skills-unsafe-external");
    const home = makeHome("skills-unsafe-external");
    const managed = join(repo, ".agents", "skills");
    mkdirSync(managed, { recursive: true });
    writeFileSync(join(repo, ".agents", "skills.json"), '{"inherit_global":false,"skills":[]}\n');
    writeFileSync(join(managed, "custom-sentinel"), "do-not-touch\n");
    mkdirSync(join(repo, ".codex"));
    const outside = mkdtempSync(join("/tmp", "pjan-43-outside-skills-"));
    cleanup.push(outside);
    writeFileSync(join(outside, "outside-sentinel"), "do-not-touch\n");
    const unsafeLink = join(repo, ".codex", "skills");
    symlinkSync(outside, unsafeLink, "dir");

    const beforeManaged = readdirSync(managed);
    const beforeOutside = readdirSync(outside);
    const audit = jsonCommand(["audit", repo, "--json"], { home }).json;
    const unsafeFinding = finding(audit, "skills.project-manifest");
    assert.equal(unsafeFinding.status, "fail");
    // PJAN-135: the foreign alias is planned independently and reported as a
    // block that names its target. It no longer vetoes the rest of the rule:
    // the managed mise wiring the rule can still write (link task, skills:sync
    // retirement) is progress that never touches the topology.
    assert.equal(unsafeFinding.fixable, true, "task wiring stays fixable beside a blocked alias");
    assert.match(unsafeFinding.details.join("\n"), new RegExp(`blocked: \\.codex/skills is a symlink to ${outside}`));

    const all = jsonCommand(["migrate", "--all", repo, "--dry-run", "--json"], { home }).json;
    assert.equal(all.selectedRules.includes("skills.project-manifest"), true);
    assert.deepEqual(readdirSync(managed), beforeManaged);
    assert.deepEqual(readdirSync(outside), beforeOutside);
    assert.equal(readlinkSync(unsafeLink), outside);
    assert.equal(existsSync(join(repo, ".mise", "scripts")), false, "a dry run writes nothing");

    const report = jsonCommand(["migrate", "skills.project-manifest", repo, "--json"], { home }).json;
    const result = migrationResult(report, "skills.project-manifest");
    assert.equal(result.status, "partial", JSON.stringify(result));
    assert.match(result.details.join("\n"), /E_ACTIVATION_CONFLICT: Supported CLI alias is foreign/);
    assert.match(result.details.join("\n"), /\.codex\/skills is a symlink to .* refusing to replace it/);
    assert.deepEqual(readdirSync(managed), beforeManaged);
    assert.deepEqual(readdirSync(outside), beforeOutside);
    assert.equal(readlinkSync(unsafeLink), outside, "a foreign alias is never replaced");
    assert.doesNotMatch(readFileSync(join(repo, "mise.toml"), "utf8"), /\[tasks\."skills:sync"\]/, "the retired task is never written");
  }

  {
    const repo = makeRepo("env-op-comment");
    const home = makeHome("env-op-comment");
    writeCanonicalGitignore(repo);
    const validLine = "VALID_USER_REFERENCE=op://RealVault/RealItem/RealField";
    writeFileSync(join(repo, ".env.op"), `# generated example: op://Vault/Item\n${validLine}\n`);
    const audit = jsonCommand(["audit", repo, "--json"], { home }).json;
    const stale = finding(audit, "secrets.env-op");
    assert.equal(stale.status, "fail");
    assert.match(stale.details.join("\n"), /line\(s\): 1/);

    const migrated = jsonCommand(["migrate", "secrets.env-op", repo, "--json"], { home }).json;
    assert.equal(migrationResult(migrated, "secrets.env-op").status, "applied");
    const content = readFileSync(join(repo, ".env.op"), "utf8");
    assert.doesNotMatch(content, /op:\/\/Vault\/Item/);
    assert.match(content, /invalid DeLoSecrets reference removed by pjangler/);
    assert.match(content, new RegExp(validLine.replaceAll("/", "\\/")));
    const current = jsonCommand(["audit", repo, "--json"], { home }).json;
    assert.equal(finding(current, "secrets.env-op").status, "pass", JSON.stringify(finding(current, "secrets.env-op")));
  }

  {
    const repo = makeRepo("bmad-selected-module");
    const projectName = basename(repo);
    const home = makeHome("bmad-selected-module");
    mkdirSync(join(repo, "_bmad", "_config"), { recursive: true });
    mkdirSync(join(repo, "_bmad", "core"), { recursive: true });
    writeFileSync(join(repo, "_bmad", "core", "config.yaml"), `project_name: ${projectName}\ncore: true\n`);
    writeRuntimeScripts(repo);
    writeFileSync(join(repo, "_bmad", "config.toml"), `[core]\nproject_name = "${projectName}"\n\n[modules.tea]\ntest_artifacts = "out"\n`);
    writeFileSync(
      join(repo, "_bmad", "_config", "manifest.yaml"),
      "installation:\n  version: 6.11.1-next.1\nmodules:\n  - name: core\n  - name: tea\n",
    );
    const audit = jsonCommand(["audit", repo, "--json"], { home }).json;
    const stale = finding(audit, "bmad.scaffold");
    assert.equal(stale.status, "fail");
    assert.deepEqual(stale.details, ["_bmad/tea/config.yaml"]);

    const fakeBin = mkdtempSync(join("/tmp", "pjan-43-fake-npx-"));
    cleanup.push(fakeBin);
    const invocation = join(fakeBin, "invocation.txt");
    const fakeNpx = join(fakeBin, "npx");
    writeFileSync(
      fakeNpx,
      `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" > "${invocation}"
repo=''
modules=''
while (( $# )); do
  case "$1" in
    --directory) repo="$2"; shift 2 ;;
    --modules) modules="$2"; shift 2 ;;
    *) shift ;;
  esac
done
IFS=',' read -ra selected <<< "$modules"
for module in "${'${selected[@]}'}"; do
  [[ -z "$module" ]] && continue
  mkdir -p "$repo/_bmad/$module"
  printf 'project_name: ${projectName}\\nmodule: %s\\n' "$module" > "$repo/_bmad/$module/config.yaml"
done
`,
    );
    chmodSync(fakeNpx, 0o755);
    const migrated = jsonCommand(["migrate", "bmad.scaffold", repo, "--json"], {
      home,
      extraEnv: { PATH: `${fakeBin}:${process.env.PATH}` },
    }).json;
    assert.equal(migrationResult(migrated, "bmad.scaffold").status, "applied", JSON.stringify(migrationResult(migrated, "bmad.scaffold")));
    const args = readFileSync(invocation, "utf8");
    assert.match(args, /--modules tea(?:\s|$)/);
    assert.doesNotMatch(args, /--modules [^\n]*bmm/);
    const current = jsonCommand(["audit", repo, "--json"], { home }).json;
    assert.equal(finding(current, "bmad.scaffold").status, "pass", JSON.stringify(finding(current, "bmad.scaffold")));
  }

  {
    const repo = makeRepo("all-skip-filter");
    const home = makeHome("all-skip-filter");
    const audit = jsonCommand(["audit", repo, "--json"], { home }).json;
    const skipped = audit.rules.filter((entry) => entry.status === "skip").map((entry) => entry.id);
    assert.ok(skipped.some((id) => id.startsWith("notebook.")), "fixture should contain skipped no-notebook rules");
    const all = jsonCommand(["migrate", "--all", repo, "--dry-run", "--json"], { home }).json;
    assert.deepEqual(all.selectedRules.filter((id) => skipped.includes(id)), [], "--all must not select audit-skipped rules");
    assert.equal(all.results.some((entry) => skipped.includes(entry.id) && entry.status === "blocked"), false);
  }

  {
    const repo = makeRepo("bmad-malformed-module-manifest");
    const home = makeHome("bmad-malformed-module-manifest");
    const manifestPath = join(repo, "_bmad", "_config", "manifest.yaml");
    mkdirSync(join(repo, "_bmad", "_config"), { recursive: true });
    const malformed = "installation:\n  version: 6.11.1-next.1\nmodules:\n  - name: tea\n  - [unterminated\n";
    writeFileSync(manifestPath, malformed);
    const audit = jsonCommand(["audit", repo, "--json"], { home }).json;
    const blocker = finding(audit, "bmad.scaffold");
    assert.equal(blocker.status, "fail", JSON.stringify(blocker));
    assert.equal(blocker.fixable, false);
    assert.match(blocker.summary, /invalid.*refusing fallback/i);

    const fakeBin = mkdtempSync(join("/tmp", "pjan-43-malformed-manifest-npx-"));
    cleanup.push(fakeBin);
    const invocation = join(fakeBin, "invoked");
    const fakeNpx = join(fakeBin, "npx");
    writeFileSync(fakeNpx, `#!/usr/bin/env bash\nprintf invoked > "${invocation}"\nexit 97\n`);
    chmodSync(fakeNpx, 0o755);
    const migrated = jsonCommand(["migrate", "bmad.scaffold", repo, "--json"], {
      home,
      extraEnv: { PATH: `${fakeBin}:${process.env.PATH}` },
    }).json;
    const blocked = migrationResult(migrated, "bmad.scaffold");
    assert.equal(blocked.status, "blocked", JSON.stringify(blocked));
    assert.deepEqual(blocked.changedFiles, []);
    assert.equal(existsSync(invocation), false, "invalid manifest must block before invoking default modules");
    assert.equal(readFileSync(manifestPath, "utf8"), malformed);
    for (const module of ["bmm", "bmb", "cis", "tea"]) {
      assert.equal(existsSync(join(repo, "_bmad", module)), false, `invalid manifest must not mutate ${module}`);
    }
    const all = jsonCommand(["migrate", "--all", repo, "--dry-run", "--json"], { home }).json;
    assert.equal(all.selectedRules.includes("bmad.scaffold"), false);
  }

  for (const selection of [
    { name: "core-only", modules: "  - name: core\n" },
    { name: "custom-only", modules: "  - core\n  - custom\n" },
  ]) {
    const repo = makeRepo(`bmad-${selection.name}`);
    const projectName = basename(repo);
    const home = makeHome(`bmad-${selection.name}`);
    mkdirSync(join(repo, "_bmad", "_config"), { recursive: true });
    writeFileSync(join(repo, "_bmad", "config.toml"), `[core]\nproject_name = "${projectName}"\n\n[custom]\n`);
    const manifestPath = join(repo, "_bmad", "_config", "manifest.yaml");
    writeFileSync(
      manifestPath,
      `installation:\n  version: 6.11.1-next.1\nmodules:\n${selection.modules}`,
    );
    const manifestBefore = readFileSync(manifestPath, "utf8");
    const audit = jsonCommand(["audit", repo, "--json"], { home }).json;
    // Core-only has no per-module config to demand (core/config.yaml is no longer a sentinel, PJAN-166),
    // so the work the installer is asked to do is the missing config resolver.
    // Each line is the sentinel path, then the cause git confirms and the repair; the paths are what matter here.
    assert.deepEqual(
      finding(audit, "bmad.scaffold").details.map((line) => line.replace(/ \(.*$/s, "")),
      RUNTIME_SCRIPTS.map((script) => `_bmad/scripts/${script}`),
    );

    const fakeBin = mkdtempSync(join("/tmp", `pjan-43-${selection.name}-npx-`));
    cleanup.push(fakeBin);
    const invocation = join(fakeBin, "invocation.txt");
    const fakeNpx = join(fakeBin, "npx");
    writeFileSync(
      fakeNpx,
      `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" > "${invocation}"
repo=''
modules=''
while (( $# )); do
  case "$1" in
    --directory) repo="$2"; shift 2 ;;
    --modules) modules="$2"; shift 2 ;;
    *) shift ;;
  esac
done
[[ "$modules" == "core" ]] || { printf 'expected explicit core-only selection, got %s\\n' "$modules" >&2; exit 91; }
mkdir -p "$repo/_bmad/core" "$repo/_bmad/scripts"
printf 'project_name: ${projectName}\\ncore: true\\n' > "$repo/_bmad/core/config.yaml"
for script in ${RUNTIME_SCRIPTS.join(" ")}; do printf '# fixture\\n' > "$repo/_bmad/scripts/$script"; done
`,
    );
    chmodSync(fakeNpx, 0o755);
    const migrated = jsonCommand(["migrate", "bmad.scaffold", repo, "--json"], {
      home,
      extraEnv: { PATH: `${fakeBin}:${process.env.PATH}` },
    }).json;
    assert.equal(migrationResult(migrated, "bmad.scaffold").status, "applied", JSON.stringify(migrationResult(migrated, "bmad.scaffold")));
    assert.match(readFileSync(invocation, "utf8"), /--modules core(?:\s|$)/);
    assert.equal(readFileSync(manifestPath, "utf8"), manifestBefore, `${selection.name} manifest selection must be preserved`);
    const current = jsonCommand(["audit", repo, "--json"], { home }).json;
    assert.equal(finding(current, "bmad.scaffold").status, "pass", JSON.stringify(finding(current, "bmad.scaffold")));
  }

  {
    // Disposable downstream proof shaped like a generated HeyMa checkout.  It
    // deliberately uses only temp paths and a fake HOME; the live HeyMa repo,
    // real Hermes registry, and user systemd state are never opened or mutated.
    const repo = makeRepo("heyma-shaped-downstream");
    const home = makeHome("heyma-shaped-downstream");
    writeFileSync(
      join(repo, ".project.json"),
      `${JSON.stringify({ project_name: "HeyMa Fixture", project_slug: "heyma-fixture", repo_path: repo, agents: {} }, null, 2)}\n`,
    );
    writeCanonicalGitignore(repo);
    writeFileSync(
      join(repo, ".env.op"),
      "# generated placeholder op://Vault/Item\nVALID_FIXTURE_REF=op://FixtureVault/FixtureItem/FixtureField\n",
    );
    const custom = join(repo, ".agents", "skills", "heyma-custom");
    mkdirSync(custom, { recursive: true });
    writeFileSync(join(custom, "SKILL.md"), "fixture custom skill\n");
    writeFileSync(
      join(repo, ".agents", "skills.json"),
      `${JSON.stringify({ inherit_global: false, skills: [] }, null, 2)}\n`,
    );
    mkdirSync(join(repo, ".claude"));
    symlinkSync("../.agents/skills", join(repo, ".claude", "skills"), "dir");
    mkdirSync(join(repo, "_bmad", "_config"), { recursive: true });
    mkdirSync(join(repo, "_bmad", "core"), { recursive: true });
    writeFileSync(join(repo, "_bmad", "core", "config.yaml"), "project_name: HeyMa Fixture\ncore: true\n");
    writeRuntimeScripts(repo);
    writeFileSync(join(repo, "_bmad", "config.toml"), '[core]\nproject_name = "HeyMa Fixture"\n');
    writeFileSync(
      join(repo, "_bmad", "_config", "manifest.yaml"),
      "installation:\n  version: 6.11.1-next.1\nmodules:\n  - name: core\n",
    );

    const migrated = jsonCommand(["migrate", "--all", repo, "--json"], { home }).json;
    assert.equal(migrated.ok, true, JSON.stringify(migrated));
    assert.equal(migrated.results.some((entry) => entry.status === "blocked"), false);
    assert.equal(readFileSync(join(custom, "SKILL.md"), "utf8"), "fixture custom skill\n");
    const manifest = JSON.parse(readFileSync(join(repo, ".agents", "skills.json"), "utf8"));
    assert.deepEqual(manifest, { inherit_global: false, skills: [] });
    assert.equal(readlinkSync(join(repo, ".claude", "skills")), "../.agents/skills");
    assert.match(readFileSync(join(repo, ".env.op"), "utf8"), /VALID_FIXTURE_REF=op:\/\/FixtureVault\/FixtureItem\/FixtureField/);
    const audit = jsonCommand(["audit", repo, "--json"], { home }).json;
    const actionable = audit.rules.filter((entry) => entry.fixable && (entry.status === "fail" || entry.status === "warn"));
    assert.deepEqual(actionable, [], `post-migrate fixture should have no actionable drift: ${JSON.stringify(actionable)}`);
  }

  console.log("PJAN-43 regressions: passed");
} finally {
  for (const path of cleanup.reverse()) rmSync(path, { recursive: true, force: true });
}
