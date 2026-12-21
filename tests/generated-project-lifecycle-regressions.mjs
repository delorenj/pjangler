import "./helpers/hermetic-suite.mjs";
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import {
  BMAD_INSTALLER_FIXTURE_VERSION,
  createBmadInstallerFixture,
  createSkillPackFixture,
  createSkillexMiseFixture,
} from "./helpers/pack-fixture.mjs";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const temporary = hermeticScratch("pjan-57-packed-lifecycle-");
const packDir = join(temporary, "pack");
const installDir = join(temporary, "install");
const isolatedHome = join(temporary, "home");
const target = join(temporary, "Generated Project With Spaces");
const registry = join(temporary, "registry", "projects.yaml");
const fixtureRoot = join(temporary, "fixtures");
const selectedBmadPack = createSkillPackFixture(fixtureRoot);
const selectedBmadInstaller = createBmadInstallerFixture(fixtureRoot);
const supportedRoots = [".claude", ".codex", ".gemini", ".copilot", ".opencode", ".kimi-code", ".zcode"];
const unsupportedRoots = [".agent", ".adal", ".bob", ".cline", ".codebuddy", ".codewhale", ".cortex", ".cursor", ".factory", ".firebender", ".iflow", ".junie", ".kiro", ".kode", ".neovate", ".ona", ".qoder", ".qwen", ".trae", ".zencoder"];
let packedCli = "";

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    env: options.env ?? hermeticEnv(),
    encoding: "utf8",
    maxBuffer: 50 * 1024 * 1024,
  });
  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.status})\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
  return result;
}

function runPacked(args, env, cwd = root, allowFailure = false) {
  return run(process.execPath, [packedCli, ...args], { env, cwd, allowFailure });
}

function runPackedJson(args, env, cwd = root) {
  const result = runPacked(args, env, cwd, true);
  assert.ok(result.stdout.trim(), `${args.join(" ")} produced no JSON\n${result.stderr}`);
  const payload = JSON.parse(result.stdout);
  if (result.status !== 0) throw new Error(`${args.join(" ")} failed\n${JSON.stringify(payload, null, 2)}\n${result.stderr}`);
  return payload;
}

function initArgs(name, targetDir, registryPath) {
  return [
    "init", name,
    "--description", "Packed lifecycle acceptance",
    "--target-dir", targetDir,
    "--registry", registryPath,
    // This fixture is about scaffold/registry behaviour, not boards. Board
    // provisioning is on by default now, so say so rather than reaching a
    // provider (and failing the ingress gate when none answers).
    "--skip-board",
    "--apply", "--yes", "--no-tui", "--json",
  ];
}

try {
  mkdirSync(packDir, { recursive: true });
  mkdirSync(installDir, { recursive: true });
  mkdirSync(isolatedHome, { recursive: true });
  const globalIgnore = join(isolatedHome, ".config", "git", "ignore");
  mkdirSync(join(isolatedHome, ".config", "git"), { recursive: true });
  writeFileSync(globalIgnore, `${supportedRoots.map((cliRoot) => `${cliRoot}/`).join("\n")}\n`);

  run("npm", ["pack", "--pack-destination", packDir], { cwd: root });
  const tarballs = readdirSync(packDir).filter((name) => name.endsWith(".tgz"));
  assert.equal(tarballs.length, 1);
  const tarball = join(packDir, tarballs[0]);
  const tarballBytes = statSync(tarball).size;
  const inventory = run("tar", ["-tzf", tarball]).stdout.trim().split("\n");
  // Assert the artifact itself, not npm's exit status: these are the CLI and
  // lifecycle recovery contract exercised by consumers of the packed project.
  const requiredLifecycleFiles = [
    "package/dist/index.js",
    "package/docs/lifecycle-status-recovery.md",
    "package/templates/commonproject/copier.yml",
    "package/templates/commonproject/template/.env.op",
    "package/templates/commonproject/template/.mise/scripts/materialize-env.sh",
  ];
  function assertLifecycleInventory(paths) {
    const present = new Set(paths);
    const missing = requiredLifecycleFiles.filter((path) => !present.has(path));
    assert.deepEqual(missing, [], `npm tarball missing lifecycle files: ${missing.join(", ")}`);
  }
  assertLifecycleInventory(inventory);
  // Repack the actual artifact without the recovery document: successful tar
  // creation must not be mistaken for a complete lifecycle package.
  const negativeDir = join(temporary, "negative-inventory");
  const negativeTarball = join(temporary, "missing-lifecycle.tgz");
  mkdirSync(negativeDir, { recursive: true });
  run("tar", ["-xzf", tarball, "-C", negativeDir]);
  rmSync(join(negativeDir, "package", "docs", "lifecycle-status-recovery.md"));
  run("tar", ["-czf", negativeTarball, "-C", negativeDir, "package"]);
  const negativeInventory = run("tar", ["-tzf", negativeTarball]).stdout.trim().split("\n");
  assert.throws(
    () => assertLifecycleInventory(negativeInventory),
    (error) => error.code === "ERR_ASSERTION" && error.message.includes("package/docs/lifecycle-status-recovery.md"),
    "an actual incomplete tarball must fail lifecycle inventory validation",
  );
  // Prove each other required path is enforced too.
  for (const missing of requiredLifecycleFiles) {
    assert.throws(
      () => assertLifecycleInventory(inventory.filter((path) => path !== missing)),
      (error) => error.code === "ERR_ASSERTION" && error.message.includes(missing),
      `inventory check must reject a tarball missing ${missing}`,
    );
  }
  for (const forbidden of [
    "package/templates/commonproject/_bmad/",
    "package/templates/commonproject/tests/",
    "package/templates/commonproject/.augment/",
    "package/templates/commonproject/.pytest_cache/",
  ]) {
    assert.equal(inventory.some((path) => path.startsWith(forbidden)), false, `packed development content: ${forbidden}`);
  }
  assert.equal(inventory.some((path) => path.includes("/__pycache__/") || path.endsWith(".pyc")), false, "packed artifact must exclude Python caches");
  // PJAN-170: npm silently strips files whose basename is literally
  // `.gitignore` or `.npmrc`, at any depth, even inside a `files` allowlist.
  // The hook layer's ignore therefore ships as `.gitignore.jinja` (Copier's
  // `_templates_suffix` removes the suffix on render). Guard the whole
  // template payload, not only that file: every file CommonProject tracks
  // under template/ must be in the tarball, so the next stripped name fails
  // here instead of vanishing for npm installs.
  assert.ok(
    inventory.includes("package/templates/commonproject/template/.agents/hooks/.gitignore.jinja"),
    "the hook-layer ignore must ship under its pack-safe name",
  );
  const trackedTemplate = run("git", ["-C", join(root, "templates", "commonproject"), "ls-files", "--", "template"])
    .stdout.split("\n").filter(Boolean).map((path) => `package/templates/commonproject/${path}`);
  assert.ok(trackedTemplate.length > 20, `CommonProject template listing looks empty (${trackedTemplate.length} files)`);
  const packedSet = new Set(inventory);
  const droppedFromPack = trackedTemplate.filter((path) => !packedSet.has(path));
  assert.deepEqual(
    droppedFromPack,
    [],
    "npm pack dropped tracked template files; rename literal .gitignore/.npmrc basenames to a .jinja form",
  );
  // No sourcemap may reappear in the published artifact.
  //
  // FIRST, before the size ceiling, and that ordering is the point: a map that
  // came back would also blow the ceiling, but it would surface as a vague
  // "unexpectedly large" rather than naming the one line of package.json that
  // caused it. A ceiling is a backstop; this is the statement of intent.
  assert.deepEqual(
    inventory.filter((path) => path.endsWith(".map")), [],
    "the published package must carry no sourcemap; see package.json files `!dist/**/*.map`",
  );

  // NO SOURCEMAP IS PUBLISHED, so this ceiling finally measures CODE.
  //
  // It was raised four times -- 1_500_000 -> 1_750_000 -> 1_850_000 ->
  // 2_000_000 -- and every raise but one bought sourcemap rather than bundle.
  // The last of them (story 1.5) is the arithmetic that ended the argument: the
  // tarball moved 1_947_627 -> 1_975_285 bytes for roughly a thousand lines of
  // new source, while the bundles themselves grew a small fraction of that,
  // because `dist/*.map` embeds every line of every source file it maps. At
  // that point `dist/index.js` was 1.2 MB against a 2.6 MB map and
  // `dist/mcp-server.js` 1.0 MB against a 2.3 MB map: 61% of what was published
  // was sourcemap.
  //
  // `package.json` `files` now carries `!dist/**/*.map`, which is DW-7's fix.
  // MEASURED by packing and unpacking, not predicted: 1_975_285 -> 758_896
  // bytes, 104 entries -> 101, and `tar -tzf` finds zero `.map` paths. The maps
  // are not tracked in git, so they remain pure build output and a developer's
  // `node --enable-source-maps` still resolves them from `dist/` exactly as
  // before; the only thing that changed is what an npm consumer downloads.
  //
  // The published bundles still end in a dangling
  // `//# sourceMappingURL=index.js.map`. It is left deliberately. MEASURED:
  // under `--enable-source-maps` with the map absent, Node prints a correct,
  // un-remapped stack trace with no warning and no error, and the packed CLI
  // runs normally. Stripping it is NOT free -- esbuild's only mode that omits
  // the comment is `--sourcemap=external`, which would omit it from the local
  // `dist/` too and break exactly the local debugging this change preserves.
  //
  // So THIS number can hold. 758_896 measured against a 1_000_000 ceiling is
  // ~240 KB of headroom in real bundle bytes rather than the 1.2% the previous
  // ceiling had left. If a later story reaches it, that is a bundle that grew
  // by a third, and it is a number worth defending rather than moving.
  assert.ok(tarballBytes < 1_000_000, `packed tarball unexpectedly large: ${tarballBytes} bytes`);

  // Extract the real npm artifact and link only the already-installed dependency
  // tree. This exercises the packed files without a second registry/network hit.
  run("tar", ["-xzf", tarball, "-C", installDir]);
  const packageDir = join(installDir, "package");
  symlinkSync(join(root, "node_modules"), join(packageDir, "node_modules"), "dir");
  packedCli = join(packageDir, "dist", "index.js");
  assert.equal(existsSync(packedCli), true, "packed artifact must contain the CLI bundle");

  const npmCache = join(temporary, "empty-npm-cache");
  // hermeticEnv() inherits no GIT_AUTHOR_*/GIT_COMMITTER_* from the operator,
  // so the generated commit's identity can only come from pjangler itself.
  const baseEnv = hermeticEnv({
    PATH: `${createSkillexMiseFixture(temporary)}:${process.env.PATH}`,
    HOME: isolatedHome,
    XDG_CONFIG_HOME: join(isolatedHome, ".config"),
    XDG_CACHE_HOME: join(isolatedHome, ".cache"),
    XDG_DATA_HOME: join(isolatedHome, ".local", "share"),
    XDG_STATE_HOME: join(isolatedHome, ".local", "state"),
    MISE_CONFIG_DIR: join(isolatedHome, ".config", "mise"),
    MISE_CACHE_DIR: join(isolatedHome, ".cache", "mise"),
    MISE_DATA_DIR: join(isolatedHome, ".local", "share", "mise"),
    MISE_STATE_DIR: join(isolatedHome, ".local", "state", "mise"),
    npm_config_cache: npmCache,
    npm_config_offline: "true",
    PJ_PROJECT_REGISTRY: registry,
    PJ_SKILLS_REGISTRY_ROOT: fixtureRoot,
    PJ_BMAD_INSTALLER: selectedBmadInstaller,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.excludesFile",
    GIT_CONFIG_VALUE_0: globalIgnore,
  });

  // Empty-cache offline default: the exact npm installer cannot be resolved,
  // and failure occurs before Copier, target creation, or registry persistence.
  const offlineTarget = join(temporary, "offline-preflight-target");
  const offlineRegistry = join(temporary, "offline-preflight-registry.yaml");
  const offlineEnv = { ...baseEnv, PJ_PROJECT_REGISTRY: offlineRegistry };
  delete offlineEnv.PJ_BMAD_INSTALLER;
  const offline = runPacked(initArgs("Offline Preflight", offlineTarget, offlineRegistry), offlineEnv, root, true);
  assert.notEqual(offline.status, 0, "empty-cache offline init must fail closed");
  const offlinePayload = JSON.parse(offline.stdout);
  assert.match((offlinePayload.errors ?? [offlinePayload.error]).join("\n"), /BMAD preflight failed.*installer.*unavailable/i);
  assert.equal(existsSync(offlineTarget), false, "failed preflight must not create the target");
  assert.equal(existsSync(offlineRegistry), false, "failed preflight must not persist the registry");

  // The prepared local installer passes preflight, then fails once during the
  // real install. ProjectRecipe must roll back the newly-created target so the
  // identical command can be retried without --force.
  const failOnceState = join(temporary, "installer-state", "failed-once");
  const retryEnv = { ...baseEnv, PJ_BMAD_FIXTURE_FAIL_ONCE_STATE: failOnceState };
  const firstAttempt = runPacked(initArgs("Requested PJAN 57 Name", target, registry), retryEnv, root, true);
  assert.notEqual(firstAttempt.status, 0, "injected installer failure must fail the transaction");
  const firstPayload = JSON.parse(firstAttempt.stdout);
  assert.match(firstPayload.errors.join("\n"), /Failed to run bmad-method install|injected hermetic BMAD install failure/);
  assert.equal(existsSync(target), false, "downstream failure must remove only the newly-created target");
  assert.equal(existsSync(registry), false, "failed transaction must not persist the registry");

  const initialized = runPackedJson(initArgs("Requested PJAN 57 Name", target, registry), retryEnv);
  assert.equal(initialized.ok, true, JSON.stringify(initialized.errors));
  assert.equal(initialized.mode, "create");
  assert.equal(initialized.audit?.ok, true, "ProjectRecipe must return its clean postcondition audit");
  assert.equal(initialized.migrationReport, undefined, "fresh init must not use selected/closure migration as repair");
  assert.deepEqual(initialized.selectedParityRules, []);
  assert.equal(initialized.phases.some((phase) => /migrate.?all/i.test(phase.id)), false);
  assert.equal(
    readFileSync(join(target, "_bmad", "_config", "manifest.yaml"), "utf8").includes(`version: ${BMAD_INSTALLER_FIXTURE_VERSION}`),
    true,
  );

  for (const cliRoot of supportedRoots) {
    const rootPath = join(target, cliRoot);
    assert.equal(existsSync(rootPath), true, `${cliRoot} missing`);
    assert.equal(lstatSync(rootPath).isDirectory(), true, `${cliRoot} must be a real configuration root`);
    assert.equal(existsSync(join(rootPath, "skills", "bmad-help", "SKILL.md")), true, `${cliRoot} lacks BMAD skill configuration`);
    // PJAN-126: client roots are local generated projections covered by the
    // operator's effective global ignore. `_bmad/_config/manifest.yaml` pins
    // the version that reproduces them; `.agents/` is the committed source.
    const trackedSkills = run("git", ["ls-files", "--error-unmatch", `${cliRoot}/skills`], { cwd: target, env: retryEnv, allowFailure: true });
    assert.notEqual(
      trackedSkills.status,
      0,
      `${cliRoot}/skills must stay out of the tree; bmad-method regenerates it`,
    );
    const ignored = run("git", ["check-ignore", "-q", `${cliRoot}/skills`], { cwd: target, env: retryEnv, allowFailure: true });
    assert.equal(ignored.status, 0, `${cliRoot}/skills/ must be gitignored, not merely untracked`);
  }
  const renderedIgnore = readFileSync(join(target, ".gitignore"), "utf8");
  assert.doesNotMatch(renderedIgnore, /^!\.(?:claude|codex|gemini|copilot|opencode|kimi-code|zcode)\//m);
  assert.doesNotMatch(renderedIgnore, /^\.(?:claude|codex|gemini|copilot|opencode|kimi-code|zcode)\//m, "global client rules must not be copied into the repo contract");
  for (const cliRoot of unsupportedRoots) assert.equal(existsSync(join(target, cliRoot)), false, `unsupported generated root ${cliRoot}`);

  // PJAN-170: rendered from the packed artifact, the hook layer keeps its
  // runtime-state ignore under the real name, with no `.jinja` left behind.
  const hookIgnore = join(target, ".agents", "hooks", ".gitignore");
  assert.equal(existsSync(hookIgnore), true, "packed init must render .agents/hooks/.gitignore");
  assert.match(readFileSync(hookIgnore, "utf8"), /^\.lastagent$/m, "hook ignore must keep the .lastagent exclusion");
  assert.equal(existsSync(`${hookIgnore}.jinja`), false, "the .jinja suffix must not survive rendering");
  assert.equal(
    run("git", ["check-ignore", "-q", ".agents/hooks/.lastagent"], { cwd: target, env: retryEnv, allowFailure: true }).status,
    0,
    ".agents/hooks/.lastagent must be ignored in the generated project",
  );

  const configToml = readFileSync(join(target, "_bmad", "config.toml"), "utf8");
  assert.match(configToml, /^project_name = "Requested PJAN 57 Name"$/m);
  for (const name of ["core", "bmm", "bmb", "cis"]) {
    const config = join(target, "_bmad", name, "config.yaml");
    assert.equal(existsSync(config), true, `${name} config must exist for the enabled installer contract`);
    assert.match(
      readFileSync(config, "utf8"),
      /^project_name: "Requested PJAN 57 Name"$/m,
      `${name} must inherit the requested project_name rather than ${JSON.stringify(basename(target))}`,
    );
  }
  assert.equal(run("git", ["rev-list", "--count", "HEAD"], { cwd: target, env: retryEnv }).stdout.trim(), "1");
  assert.equal(run("git", ["status", "--porcelain"], { cwd: target, env: retryEnv }).stdout, "");
  assert.equal(
    run("git", ["log", "-1", "--format=%an <%ae>%n%cn <%ce>"], { cwd: target, env: retryEnv }).stdout.trim(),
    "Pjangler Lifecycle <pjangler@localhost.invalid>\nPjangler Lifecycle <pjangler@localhost.invalid>",
  );
  for (const key of ["user.name", "user.email"]) {
    const local = run("git", ["config", "--local", "--get", key], { cwd: target, env: retryEnv, allowFailure: true });
    assert.notEqual(local.status, 0, `${key} must not persist in repository-local Git config`);
  }

  const audit = runPackedJson(["audit", target, "--json"], retryEnv);
  assert.equal(audit.ok, true, JSON.stringify(audit.rules.filter((rule) => !["pass", "skip"].includes(rule.status))));

  const reinit = runPackedJson([
    "init", "--target-dir", target, "--registry", registry,
    "--skip-board",
    "--apply", "--yes", "--no-tui", "--json",
  ], retryEnv, target);
  assert.equal(reinit.ok, true, JSON.stringify(reinit.errors));
  assert.equal(reinit.mode, "sync");
  assert.deepEqual(reinit.changedFiles, [], "existing project sync must be idempotent");
  assert.deepEqual(reinit.selectedParityRules, [], "existing clean sync must not invoke migrate-all");
  assert.equal(run("git", ["rev-list", "--count", "HEAD"], { cwd: target, env: retryEnv }).stdout.trim(), "1", "re-init must not create another commit");

  for (let pass = 0; pass < 2; pass++) {
    const migrated = runPackedJson(["migrate", "--all", target, "--json"], retryEnv, target);
    assert.equal(migrated.ok, true);
    assert.deepEqual(migrated.selectedRules, []);
    assert.deepEqual(migrated.changedFiles, []);
  }
  assert.equal(run("git", ["status", "--porcelain"], { cwd: target, env: retryEnv }).stdout, "");

  console.log(`PJAN-57 packed generated-project lifecycle: PASS (${basename(tarball)}, ${tarballBytes} bytes, ${inventory.length} entries)`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
