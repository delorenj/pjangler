import "./helpers/hermetic-suite.mjs";
// `pj init` is the designated ingress, and an ingress that under-delivers in
// silence is the defect this suite holds shut.
//
// What was reported: "running `pj init` seemed to work without incident, but it
// never created a board and the board_id was never set." Two causes stacked.
//
//   1. Board provisioning was gated on `--live`, and a disabled action was then
//      filtered out of the selected plan entirely — so a plain `pj init` printed
//      not one word about the board it did not create, and exited 0. Eleven of
//      twenty-four registry records were built that way.
//   2. Even WITH `--live`, pjangler's precondition asked only for
//      `PLANE_API_KEY`, while `providers/plane.sh` also accepts
//      `PLANE_<WORKSPACE>_API_KEY` from the environment or ~/.hermes/fleet.env.
//      On a host whose only credential is workspace-scoped, pjangler declared
//      "no credentials" and skipped a call that would have succeeded.
//
// The rule now: board creation is the default, `--skip-board` is the only way
// out, and an init that ends without a provider-confirmed board says so and
// exits non-zero.
//
// No network: the provider is a stub adapter for init, and a local HTTP server
// standing in for Plane's REST API for `pj project link`.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";
import YAML from "yaml";
import { createBmadInstallerFixture, createSkillPackFixture, createSkillexMiseFixture } from "./helpers/pack-fixture.mjs";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "dist", "index.js");
const BOARD_ID = "11111111-2222-3333-4444-555555555555";
const SECRET = "stub-plane-key-never-logged";
const temporary = [];
let failures = 0;

function check(label, body) {
  try {
    body();
    console.log(`  ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.log(`  FAIL ${label}: ${error?.message ?? error}`);
  }
}

async function checkAsync(label, body) {
  try {
    await body();
    console.log(`  ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.log(`  FAIL ${label}: ${error?.message ?? error}`);
  }
}

function makeDir(name) {
  const dir = hermeticScratch(`pj-init-board-${name}-`);
  temporary.push(dir);
  return dir;
}

const workspace = makeDir("workspace");
const home = join(workspace, "home");
mkdirSync(home, { recursive: true });
const skillRegistry = join(workspace, "skill-registry");
createSkillPackFixture(skillRegistry);
const skillMise = createSkillexMiseFixture(workspace);
const bmadInstaller = createBmadInstallerFixture(skillRegistry);
mkdirSync(join(home, ".cache", "pjangler"), { recursive: true });
writeFileSync(join(home, ".cache", "pjangler", "bmad-dist-tags.json"), JSON.stringify({ fetchedAt: Date.now(), distTags: { latest: "6.11.1-next.1", next: "6.11.1-next.1" } }));

/**
 * Every credential source pjangler consults, pointed somewhere empty.
 *
 * The legacy `~/.config/zshyzsh/secrets.zsh` fallback is a real source on this
 * host, so XDG_CONFIG_HOME has to move too or these fixtures reach production
 * Plane — which is exactly what happened the first time this change was run.
 * The credential VARIABLES need no blanking: hermeticEnv() (PJAN-193) copies
 * nothing outside its allowlist, so an operator PLANE_/TRELLO_ key never
 * reaches a child in the first place.
 */
const NO_CREDENTIALS = {
  HOME: home,
  XDG_STATE_HOME: join(workspace, "state"),
  XDG_CACHE_HOME: join(home, ".cache"),
  PATH: `${skillMise}:${process.env.PATH}`,
  SKILLEX_REGISTRY_ROOT: skillRegistry,
  PJ_SKILLS_REGISTRY_ROOT: skillRegistry,
  PJ_BMAD_INSTALLER: bmadInstaller,
  HERMES_FLEET_ENV: join(home, ".hermes", "fleet.env"),
  XDG_CONFIG_HOME: join(home, ".config"),
};

function cli(args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: workspace,
    encoding: "utf8",
    env: hermeticEnv({ ...NO_CREDENTIALS, GIT_CEILING_DIRECTORIES: workspace, ...env }),
    maxBuffer: 32 * 1024 * 1024,
  });
}

/** A `create_board` adapter that answers like Plane without being Plane. */
function stubAdapter() {
  const dir = makeDir("adapters");
  const path = join(dir, "plane.sh");
  writeFileSync(
    path,
    `#!/bin/sh
set -eu
[ "\${1:-}" = create_board ] || { echo "unexpected op: \${1:-}" >&2; exit 2; }
[ -z "\${PJAN17_ADAPTER_MARKER:-}" ] || : > "$PJAN17_ADAPTER_MARKER"
[ -n "\${PLANE_API_KEY:-}\${PLANE_33GOD_API_KEY:-}" ] || { echo "no credential reached the adapter" >&2; exit 3; }
printf '{"board_id":"${BOARD_ID}","identifier":"STUB","board_url":"https://plane.invalid/b"}\\n'
`,
  );
  chmodSync(path, 0o755);
  return dir;
}

/** A git-rooted target, so init takes the fast sync path instead of copier. */
function target(name) {
  const dir = join(workspace, name);
  mkdirSync(dir, { recursive: true });
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: dir, env: hermeticEnv(NO_CREDENTIALS) }).status, 0, "git init");
  mkdirSync(join(dir, ".agents"), { recursive: true });
  writeFileSync(join(dir, ".agents", "skills.json"), JSON.stringify({ inherit_global: false, packs: [], skills: [] }));
  return dir;
}

function registryFor(name) {
  const path = join(workspace, `${name}-registry.yaml`);
  writeFileSync(path, "schema_version: 1\nprojects: {}\n");
  return path;
}

function record(registryPath, slug) {
  return YAML.parse(readFileSync(registryPath, "utf8")).projects?.[slug];
}

const adapters = stubAdapter();

console.log("pj init board ingress");
try {
  check("init refuses unsupported and cross-provider inherited boards before writes or adapters", () => {
    for (const [stored, requested] of [["linear", "plane"], ["trello", "plane"], [undefined, undefined]]) {
      const name = `Binding ${stored ?? "missing"}`;
      const slug = name.toLowerCase().replaceAll(" ", "-");
      const registry = registryFor(slug);
      const dir = target(name);
      const manifestPath = join(dir, ".project.json");
      const manifest = JSON.stringify({ project_id: slug, project_name: name, ticket_provider: {
        ...(stored ? { type: stored } : {}), board_id: `old-${slug}`, identifier: "OLD", workspace: "33god",
      } });
      writeFileSync(manifestPath, manifest);
      const beforeRegistry = readFileSync(registry, "utf8");
      const marker = join(workspace, `${slug}-adapter-called`);
      const run = cli(["init", name, "--target-dir", dir, "--registry", registry, "--apply", "--no-tui", "-y",
        ...(requested ? ["--ticket-provider", requested] : [])], {
        PJ_TICKET_PROVIDER_ADAPTERS: adapters, PLANE_API_KEY: SECRET, PJAN17_ADAPTER_MARKER: marker,
      });
      assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
      assert.match(run.stdout + run.stderr, stored === "linear" ? /Unsupported ticket provider: linear/
        : stored === "trello" ? /cannot be inherited by plane/ : /no declared supported ticket provider/);
      assert.equal(readFileSync(manifestPath, "utf8"), manifest);
      assert.equal(readFileSync(registry, "utf8"), beforeRegistry);
      assert.equal(existsSync(marker), false);
    }
  });

  check("adoption preserves no-provider/skipped intent without an implicit board request", () => {
    for (const [label, binding] of [["none", { type: "none", state: "skipped" }],
      ["plane-skipped", { type: "plane", state: "skipped", board_id: "", workspace: "33god", identifier: "SKIP" }],
      ["trello-skipped", { type: "trello", state: "skipped", board_id: "", workspace: "", identifier: "SKIP" }],
      ["absent", undefined]]) {
      const name = `Preserved ${label}`;
      const slug = name.toLowerCase().replaceAll(" ", "-");
      const dir = target(name), registry = registryFor(slug), manifestPath = join(dir, ".project.json");
      writeFileSync(manifestPath, JSON.stringify({ project_id: slug, project_name: name,
        ...(binding ? { ticket_provider: binding } : {}) }));
      const beforeManifest = readFileSync(manifestPath, "utf8"), beforeRegistry = readFileSync(registry, "utf8");
      const marker = join(workspace, `${slug}-called`);
      const env = { PJ_TICKET_PROVIDER_ADAPTERS: adapters, PLANE_API_KEY: SECRET, PJAN17_ADAPTER_MARKER: marker };
      const args = ["init", name, "--target-dir", dir, "--registry", registry, "-y", "--no-tui", "--json"];
      const preview = cli([...args, "--dry-run"], env);
      assert.equal(preview.status, 0, preview.stdout + preview.stderr);
      assert.equal(readFileSync(manifestPath, "utf8"), beforeManifest);
      assert.equal(readFileSync(registry, "utf8"), beforeRegistry);
      assert.equal(existsSync(marker), false);
      const planned = JSON.parse(preview.stdout);
      assert.deepEqual(planned.project.ticket_provider, binding ?? { type: "none", state: "skipped" });
      assert.equal(planned.board.intended, false);
      const applied = cli([...args, "--apply"], env);
      assert.equal(applied.status, 0, applied.stdout + applied.stderr);
      const persisted = { workspace: "", identifier: "", board_id: "", ...(binding ?? { type: "none", state: "skipped" }) };
      assert.deepEqual(record(registry, slug).ticket_provider, { ...persisted, identifier_source: "proposed" });
      assert.deepEqual(JSON.parse(readFileSync(manifestPath, "utf8")).ticket_provider, persisted);
      assert.equal(existsSync(marker), false);
    }
  });

  check("an unbound existing manifest may select a supported provider explicitly", () => {
    const registry = registryFor("unbound-explicit");
    const dir = target("Unbound Explicit");
    writeFileSync(join(dir, ".project.json"), JSON.stringify({ project_id: "unbound-explicit", project_name: "Unbound Explicit",
      ticket_provider: { type: "none", state: "skipped", board_id: "" } }));
    const run = cli(["init", "Unbound Explicit", "--target-dir", dir, "--registry", registry,
      "--ticket-provider", "trello", "--skip-board", "--apply", "-y", "--no-tui"]);
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.equal(record(registry, "unbound-explicit").ticket_provider.type, "trello");
    assert.equal(record(registry, "unbound-explicit").ticket_provider.board_id, "");
  });

  check("a plain `pj init` creates the board — no --live required", () => {
    const registry = registryFor("created");
    const dir = target("Created Board");
    const run = cli(["init", "Created Board", "--target-dir", dir, "--registry", registry, "--apply", "-y", "--no-tui"], {
      PJ_TICKET_PROVIDER_ADAPTERS: adapters,
      PLANE_API_KEY: SECRET,
    });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /Board linked/);
    const provider = record(registry, "created-board").ticket_provider;
    assert.equal(provider.board_id, BOARD_ID);
    // The identifier is the PROVIDER's ("STUB"), not the "CREA" we proposed.
    assert.equal(provider.identifier, "STUB");
    assert.equal(provider.identifier_source, "provider");
    assert.ok(provider.board_confirmed_at, "a linked board must carry the instant the provider confirmed it");
    assert.equal(provider.state, "linked");
    assert.doesNotMatch(run.stdout + run.stderr, new RegExp(SECRET), "a credential must never reach the output");
  });

  check("a workspace-scoped credential in ~/.hermes/fleet.env is accepted", () => {
    // The precondition used to demand PLANE_API_KEY exactly, so this host —
    // whose only Plane credential is PLANE_33GOD_API_KEY — always skipped.
    const registry = registryFor("wsscoped");
    const dir = target("Ws Scoped");
    const fleetEnv = join(workspace, "fleet.env");
    writeFileSync(fleetEnv, `# fleet\nexport PLANE_33GOD_API_KEY="${SECRET}"\n`);
    const run = cli(["init", "Ws Scoped", "--target-dir", dir, "--registry", registry, "--apply", "-y", "--no-tui"], {
      PJ_TICKET_PROVIDER_ADAPTERS: adapters,
      HERMES_FLEET_ENV: fleetEnv,
    });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.equal(record(registry, "ws-scoped").ticket_provider.board_id, BOARD_ID);
    assert.doesNotMatch(run.stdout + run.stderr, new RegExp(SECRET));
  });

  check("no board and no --skip-board is a LOUD failure, not a silent success", () => {
    const registry = registryFor("nocreds");
    const dir = target("No Creds");
    const run = cli(["init", "No Creds", "--target-dir", dir, "--registry", registry, "--apply", "-y", "--no-tui"], {
      PJ_TICKET_PROVIDER_ADAPTERS: adapters,
    });
    const output = run.stdout + run.stderr;
    assert.equal(run.status, 1, `an unconfirmed board must fail the ingress:\n${output}`);
    assert.match(output, /No ticket board/);
    // Actionable, not just angry.
    assert.match(output, /pj link no-creds <board-id> --apply/);
    assert.match(output, /--skip-board/);
    // The local half of the transaction still lands, so the operator can repair
    // it rather than starting over.
    assert.equal(record(registry, "no-creds").ticket_provider.state, "planned");
    assert.equal(existsSync(join(dir, ".project.json")), true);
  });

  check("--skip-board is the one quiet exit, and it is still loud in the output", () => {
    const registry = registryFor("skipped");
    const dir = target("Skipped Board");
    const run = cli(["init", "Skipped Board", "--target-dir", dir, "--registry", registry, "--skip-board", "--apply", "-y", "--no-tui"], {
      PJ_TICKET_PROVIDER_ADAPTERS: adapters,
      PLANE_API_KEY: SECRET,
    });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /No ticket board \(--skip-board\)/);
    assert.match(run.stdout, /skipPlane=true/);
    assert.equal(record(registry, "skipped-board").ticket_provider.board_id, "");
  });

  check("the JSON wire carries the same verdict as the exit code", () => {
    const registry = registryFor("json");
    const dir = target("Json Board");
    const run = cli(["init", "Json Board", "--target-dir", dir, "--registry", registry, "--apply", "-y", "--no-tui", "--json"], {
      PJ_TICKET_PROVIDER_ADAPTERS: adapters,
    });
    assert.equal(run.status, 1, run.stdout);
    const payload = JSON.parse(run.stdout);
    assert.equal(payload.ok, false, "a machine caller must see the same failure a human does");
    assert.equal(payload.board.confirmed, false);
    assert.equal(payload.board.intended, true);
  });

  // -------------------------------------------------------------------------
  // PJAN-172: a fresh `pj init` ends clean and its new board gets the schema
  //
  // Every fixture above pre-initializes Git, so they run init in sync mode and
  // never see the initial-commit ordering. These start from a directory that
  // does not exist, so ProjectRecipe runs git init/add/commit itself BEFORE the
  // provider tail, then the tail rewrites .project.json with the confirmed board.
  // -------------------------------------------------------------------------

  /** An adapter that says whether the call made the board (`created`), or stays silent. */
  function createdAdapter() {
    const dir = makeDir("created-adapters");
    const path = join(dir, "plane.sh");
    writeFileSync(
      path,
      `#!/bin/sh
set -eu
[ "\${1:-}" = create_board ] || { echo "unexpected op: \${1:-}" >&2; exit 2; }
printf 'create_board\\n' >> "$PJAN172_ADAPTER_LOG"
[ -z "\${PJAN172_FAIL:-}" ] || { echo "stub provider down" >&2; exit 1; }
case "\${PJAN172_CREATED:-}" in
  true|false) printf '{"board_id":"${BOARD_ID}","identifier":"NEWB","created":%s}\\n' "$PJAN172_CREATED" ;;
  *) printf '{"board_id":"${BOARD_ID}","identifier":"NEWB"}\\n' ;;
esac
`,
    );
    chmodSync(path, 0o755);
    // The same adapter answers as Trello; init must never run px for it.
    writeFileSync(join(dir, "trello.sh"), readFileSync(path, "utf8"));
    chmodSync(join(dir, "trello.sh"), 0o755);
    return dir;
  }

  /** A px that logs each call and answers a schema import the way Pilot does. */
  function stubPx(mode = "ok") {
    const dir = makeDir(`px-${mode}`);
    const path = join(dir, "px");
    writeFileSync(
      path,
      `#!/bin/sh
printf '%s\\n' "$*" >> "$PJAN172_PX_LOG"
${mode === "stray" ? "echo stray > stray.txt\n" : ""}${mode === "partial" ? `printf '{"ok":false,"error":"2 of 5 failed","failed":[{"action":"create","name":"Done","error":"boom"}]}\\n'\nexit 1\n` : ""}${mode === "down" ? "exit 1" : `case " $* " in
  *" --dry-run "*) printf '{"ok":true,"states":{"unchanged":["Todo"]}}\\n' ;;
  *) printf '{"ok":true,"states":{"created":["Todo","Done"]},"labels":{"created":["bug"]}}\\n' ;;
esac`}
`,
    );
    chmodSync(path, 0o755);
    return dir;
  }

  const freshAdapters = createdAdapter();
  const git = (dir, ...args) => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: hermeticEnv(NO_CREDENTIALS) });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout;
  };
  const lines = (path) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : []);
  /** px calls that WRITE: the audit's own `--dry-run` reads are not schema applications. */
  const pxWrites = (path) => lines(path).filter((line) => !line.includes("--dry-run"));

  /** One fresh-create init against stub adapter + stub px; returns what the tests assert on. */
  function freshInit(label, { created = "true", px = "ok", fail = "", extra = [], extraEnv = {} } = {}) {
    const slug = `fresh-${label}`;
    const registry = registryFor(slug);
    const dir = join(workspace, `Fresh ${label}`);
    const adapterLog = join(workspace, `${slug}-adapter.log`);
    const pxLog = join(workspace, `${slug}-px.log`);
    const env = {
      PJ_TICKET_PROVIDER_ADAPTERS: freshAdapters,
      PLANE_API_KEY: SECRET,
      PJAN172_ADAPTER_LOG: adapterLog,
      PJAN172_PX_LOG: pxLog,
      PJAN172_CREATED: created,
      PJAN172_FAIL: fail,
      PATH: `${stubPx(px)}:${NO_CREDENTIALS.PATH}`,
      ...extraEnv,
    };
    const args = ["init", `Fresh ${label}`, "--target-dir", dir, "--registry", registry, "--apply", "-y", "--no-tui", ...extra];
    const run = cli(args, env);
    return { run, dir, registry, slug, adapterLog, pxLog, env, args };
  }

  check("a fresh init that links its board ends with a clean tree and the final binding committed", () => {
    const { run, dir, registry, adapterLog } = freshInit("clean");
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.equal(git(dir, "status", "--porcelain"), "", "init must not leave ` M .project.json` behind");
    const onDisk = readFileSync(join(dir, ".project.json"), "utf8");
    assert.equal(git(dir, "show", "HEAD:.project.json"), onDisk, "the committed manifest is the final provider binding");
    const committed = JSON.parse(onDisk).ticket_provider;
    assert.equal(committed.board_id, BOARD_ID);
    assert.equal(committed.state, "linked");
    assert.equal(committed.identifier_source, "provider");
    assert.ok(committed.board_confirmed_at && committed.identifier_fetched_at, "the confirmation stamps are in the commit");
    assert.deepEqual(git(dir, "log", "--format=%s").trim().split("\n"), ["chore: link plane board", "chore: initialize project"]);
    assert.deepEqual(git(dir, "show", "--name-only", "--format=", "HEAD").trim().split("\n"), [".project.json"], "the link commit holds only the manifest");
    assert.equal(record(registry, "fresh-clean").ticket_provider.board_id, BOARD_ID);
    assert.equal(lines(adapterLog).length, 1, "exactly one provider dispatch");
  });

  check("a new board gets the standard schema, with the default adopted because it is verified new", () => {
    const { run, pxLog, dir } = freshInit("schema");
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.deepEqual(pxWrites(pxLog), [`schema import --json --adopt-default --board ${BOARD_ID} --workspace 33god`]);
    assert.match(run.stdout, /board\.schema \(new board\): applied 2 board schema change/);
    assert.equal(git(dir, "status", "--porcelain"), "");
  });

  check("an existing board init only linked is never touched: no schema write, no adopt-default, no prune", () => {
    for (const created of ["false", ""]) {
      const { run, pxLog, dir } = freshInit(`existing${created || "unsaid"}`, { created });
      assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
      assert.deepEqual(pxWrites(pxLog), [], `created=${created || "(adapter silent)"}: px must not write a schema`);
      assert.deepEqual(lines(pxLog).filter((line) => line.includes("--adopt-default") || line.includes("--prune")), []);
      assert.doesNotMatch(run.stdout + run.stderr, /adopt-default|--prune/);
      // The link still lands cleanly: only the schema step is conditional.
      assert.equal(git(dir, "status", "--porcelain"), "");
    }
  });

  check("schema tooling unavailable or failing is advisory: init succeeds, links the board, commits it and warns", () => {
    for (const px of ["down", "partial"]) {
      const { run, pxLog, dir, registry } = freshInit(`px${px}`, { px, extra: ["--json"] });
      assert.equal(run.status, 0, `${px}: ${run.stdout}${run.stderr}`);
      assert.equal(pxWrites(pxLog).length, 1, px);
      const payload = JSON.parse(run.stdout);
      const warnings = JSON.stringify(payload.warnings ?? payload);
      assert.match(warnings, /board\.schema:[^"]*pj migrate board\.schema/, `${px}: the skipped schema must be a warning, not only a log line`);
      assert.equal(record(registry, `fresh-px${px}`).ticket_provider.state, "linked");
      assert.equal(git(dir, "status", "--porcelain"), "", px);
    }
  });

  check("re-running init on the finished repo adds no commit, no dirt, no second board and no schema call", () => {
    const first = freshInit("rerun");
    assert.equal(first.run.status, 0, `${first.run.stdout}${first.run.stderr}`);
    const head = git(first.dir, "rev-parse", "HEAD");
    const manifest = readFileSync(join(first.dir, ".project.json"), "utf8");
    const second = cli(first.args, first.env);
    assert.equal(second.status, 0, `${second.stdout}${second.stderr}`);
    assert.equal(git(first.dir, "rev-parse", "HEAD"), head, "no spurious commit");
    assert.equal(git(first.dir, "status", "--porcelain"), "", "no timestamp-only dirt");
    assert.equal(readFileSync(join(first.dir, ".project.json"), "utf8"), manifest);
    assert.equal(lines(first.adapterLog).length, 1, "the provider is not dispatched again");
    assert.equal(pxWrites(first.pxLog).length, 1, "the schema is not applied again");
  });

  /** An operator-owned repo brought into parity and committed, ready for a board link. */
  function operatorRepo(label, { skipBoardFirst = true } = {}) {
    const slug = `operator-${label}`;
    const registry = registryFor(slug);
    const dir = target(`Operator ${label}`);
    const operator = hermeticEnv({ ...NO_CREDENTIALS, GIT_AUTHOR_NAME: "op", GIT_AUTHOR_EMAIL: "op@example.invalid", GIT_COMMITTER_NAME: "op", GIT_COMMITTER_EMAIL: "op@example.invalid" });
    const env = {
      PJ_TICKET_PROVIDER_ADAPTERS: freshAdapters, PLANE_API_KEY: SECRET, PJAN172_CREATED: "true",
      PJAN172_ADAPTER_LOG: join(workspace, `${slug}-adapter.log`), PJAN172_PX_LOG: join(workspace, `${slug}-px.log`),
      PATH: `${stubPx("ok")}:${NO_CREDENTIALS.PATH}`,
    };
    const args = ["init", `Operator ${label}`, "--target-dir", dir, "--registry", registry, "--apply", "-y", "--no-tui"];
    if (skipBoardFirst) {
      const adopted = cli([...args, "--skip-board"], env);
      assert.equal(adopted.status, 0, `${adopted.stdout}${adopted.stderr}`);
    }
    git(dir, "add", "-A");
    assert.equal(spawnSync("git", ["commit", "-q", "-m", "operator commit"], { cwd: dir, env: operator }).status, 0);
    return { dir, args, env, registry };
  }

  check("init never commits into operator history unless the tree was fully clean going into the provider tail", () => {
    // Dirty: an unrelated operator edit. The link is written, nothing is committed,
    // and the operator's edit is never staged.
    const dirty = operatorRepo("dirty");
    writeFileSync(join(dirty.dir, "operator-notes.md"), "mine\n");
    const head = git(dirty.dir, "rev-parse", "HEAD");
    const run = cli([...dirty.args, "--ticket-provider", "plane"], dirty.env);
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.equal(JSON.parse(readFileSync(join(dirty.dir, ".project.json"), "utf8")).ticket_provider.board_id, BOARD_ID, "the link is still written");
    assert.equal(git(dirty.dir, "rev-parse", "HEAD"), head, "init must not add a commit on top of dirty operator history");
    assert.deepEqual(git(dirty.dir, "status", "--porcelain").trim().split("\n").sort(), ["?? operator-notes.md", "M .project.json"].sort());
    assert.equal(git(dirty.dir, "diff", "--cached", "--name-only"), "", "nothing is staged");
  });

  check("a clean existing repo (adopt, sync or a recovery re-run) gets the link as one path-limited commit", () => {
    const clean = operatorRepo("clean");
    const head = git(clean.dir, "rev-parse", "HEAD");
    const run = cli([...clean.args, "--ticket-provider", "plane"], clean.env);
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.equal(git(clean.dir, "status", "--porcelain"), "");
    assert.deepEqual(git(clean.dir, "log", "--format=%s").trim().split("\n"), ["chore: link plane board", "operator commit"], "no amend: the operator commit is untouched");
    assert.equal(git(clean.dir, "rev-parse", "HEAD~1"), head);
    assert.deepEqual(git(clean.dir, "show", "--name-only", "--format=", "HEAD").trim().split("\n"), [".project.json"]);
  });

  check("a provider failure on a fresh init commits no link and calls no px; the re-run then lands the link clean", () => {
    const failed = freshInit("recover", { fail: "1" });
    assert.notEqual(failed.run.status, 0, "an unconfirmed board fails init");
    assert.deepEqual(git(failed.dir, "log", "--format=%s").trim().split("\n"), ["chore: initialize project"]);
    assert.equal(git(failed.dir, "status", "--porcelain"), "");
    assert.equal(lines(failed.pxLog).length, 0, "no px call without a created board");
    assert.notEqual(JSON.parse(readFileSync(join(failed.dir, ".project.json"), "utf8")).ticket_provider.state, "linked", "never masked as linked");
    // The same init again, provider back up: a repo init did not create THIS run.
    const rerun = cli(failed.args, { ...failed.env, PJAN172_FAIL: "" });
    assert.equal(rerun.status, 0, `${rerun.stdout}${rerun.stderr}`);
    assert.equal(git(failed.dir, "status", "--porcelain"), "", "the recovery re-run must not end with ` M .project.json`");
    assert.deepEqual(git(failed.dir, "log", "--format=%s").trim().split("\n"), ["chore: link plane board", "chore: initialize project"]);
    assert.equal(git(failed.dir, "show", "HEAD:.project.json"), readFileSync(join(failed.dir, ".project.json"), "utf8"));
  });

  check("a stray change makes init leave the link uncommitted and stage nothing else", () => {
    // stub px writes stray.txt into the repo mid-tail, after the initial commit.
    const { run, dir } = freshInit("stray", { px: "stray" });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.deepEqual(git(dir, "log", "--format=%s").trim().split("\n"), ["chore: initialize project"], "no link commit over a dirty tree");
    assert.equal(git(dir, "diff", "--cached", "--name-only"), "", "nothing is staged");
    assert.deepEqual(git(dir, "status", "--porcelain").trim().split("\n").sort(), ["?? stray.txt", "M .project.json"].sort());
    assert.match(run.stdout + run.stderr, /stray\.txt/, "the warning names the extra path the operator has to deal with");
  });

  check("--skip-board on a fresh init commits no link, calls nothing, and leaves a clean tree", () => {
    const { run, dir, adapterLog, pxLog } = freshInit("skip", { extra: ["--skip-board"] });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.deepEqual(git(dir, "log", "--format=%s").trim().split("\n"), ["chore: initialize project"]);
    assert.equal(git(dir, "status", "--porcelain"), "");
    assert.equal(existsSync(adapterLog) || existsSync(pxLog), false);
  });

  check("a Trello board link is committed under its own provider name and never reaches px", () => {
    const { run, dir, pxLog } = freshInit("trello", {
      extra: ["--ticket-provider", "trello"],
      extraEnv: { TRELLO_KEY: "k", TRELLO_TOKEN: "t", TRELLO_API_KEY: "k" },
    });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.deepEqual(git(dir, "log", "--format=%s").trim().split("\n"), ["chore: link trello board", "chore: initialize project"]);
    assert.equal(git(dir, "status", "--porcelain"), "");
    assert.equal(existsSync(pxLog), false, "a Plane schema tool is never run for another provider");
  });

  check("a dry run of a fresh init writes nothing: no directory, no provider call, no px call", () => {
    const slug = "fresh-dry";
    const registry = registryFor(slug);
    const dir = join(workspace, "Fresh dry");
    const adapterLog = join(workspace, `${slug}-adapter.log`), pxLog = join(workspace, `${slug}-px.log`);
    const run = cli(["init", "Fresh dry", "--target-dir", dir, "--registry", registry, "-y", "--no-tui", "--dry-run"], {
      PJ_TICKET_PROVIDER_ADAPTERS: freshAdapters, PLANE_API_KEY: SECRET, PJAN172_CREATED: "true",
      PJAN172_ADAPTER_LOG: adapterLog, PJAN172_PX_LOG: pxLog, PATH: `${stubPx("ok")}:${NO_CREDENTIALS.PATH}`,
    });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.equal(existsSync(dir), false);
    assert.equal(existsSync(adapterLog) || existsSync(pxLog), false, "a preview touches neither the provider nor px");
  });

  // -------------------------------------------------------------------------
  // pj project remove
  // -------------------------------------------------------------------------

  const removeRegistry = registryFor("remove");
  check("project remove refuses an unknown slug", () => {
    const dir = target("Removable");
    const created = cli(["init", "Removable", "--target-dir", dir, "--registry", removeRegistry, "--skip-board", "--apply", "-y", "--no-tui"]);
    assert.equal(created.status, 0, `${created.stdout}${created.stderr}`);
    const run = cli(["project", "remove", "not-a-project", "--registry", removeRegistry]);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Project not found in registry: not-a-project/);
  });

  check("project remove is a dry run by default and says what it would drop", () => {
    const run = cli(["project", "remove", "removable", "--registry", removeRegistry]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Would remove/);
    assert.match(run.stdout, /removable/);
    assert.match(run.stdout, /left on disk/);
    assert.ok(record(removeRegistry, "removable"), "a dry run must not write");
  });

  check("project remove --apply drops the record and leaves the repo alone", () => {
    const run = cli(["project", "remove", "removable", "--registry", removeRegistry, "--apply"]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Removed/);
    assert.equal(record(removeRegistry, "removable"), undefined);
    assert.equal(existsSync(join(workspace, "Removable", ".project.json")), true, "the repo is not the registry's to delete");
  });

  // -------------------------------------------------------------------------
  // pj project link — identity is READ BACK, never minted
  // -------------------------------------------------------------------------

  const linkRegistry = registryFor("link");
  const linkDir = target("Linkable");

  // Plane stands in as a separate PROCESS on purpose: every CLI call below is
  // spawnSync, which blocks this process's event loop, so an in-process server
  // could never answer.
  const serverScript = join(workspace, "plane-stub.mjs");
  writeFileSync(
    serverScript,
    `import { createServer } from "node:http";
const boards = [{ id: ${JSON.stringify(BOARD_ID)}, identifier: "LIVE", name: "Linkable Board" }];
const server = createServer((request, response) => {
  if ((request.url ?? "").startsWith("/api/v1/workspaces/33god/projects/")) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ results: boards, next_page_results: false }));
    return;
  }
  response.writeHead(404, { "content-type": "application/json" }).end("{}");
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
`,
  );
  const stub = spawn(process.execPath, [serverScript], { stdio: ["ignore", "pipe", "inherit"], env: hermeticEnv() });
  const planePort = await new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error("the Plane stub never reported a port")), 10_000);
    stub.stdout.once("data", (chunk) => { clearTimeout(timer); done(String(chunk).trim()); });
    stub.once("error", fail);
  });
  const planeBase = `http://127.0.0.1:${planePort}`;

  try {
    const created = cli(["init", "Linkable", "--target-dir", linkDir, "--registry", linkRegistry, "--skip-board", "--apply", "-y", "--no-tui"]);
    assert.equal(created.status, 0, `${created.stdout}${created.stderr}`);

    check("project link refuses an unknown slug before any provider call", () => {
      const run = cli(["project", "link", "nope", BOARD_ID, "--registry", linkRegistry], { PLANE_BASE: planeBase, PLANE_API_KEY: SECRET });
      assert.equal(run.status, 1);
      assert.match(run.stderr, /Project not found in registry: nope/);
    });

    check("project link refuses a board the provider does not have", () => {
      const run = cli(["project", "link", "linkable", "00000000-0000-0000-0000-000000000000", "--registry", linkRegistry], {
        PLANE_BASE: planeBase,
        PLANE_API_KEY: SECRET,
      });
      assert.equal(run.status, 1);
      assert.match(run.stderr, /has no board 00000000/);
      assert.match(run.stderr, /never invents a binding/);
    });

    check("project link is a dry run by default", () => {
      const run = cli(["project", "link", "linkable", BOARD_ID, "--registry", linkRegistry], { PLANE_BASE: planeBase, PLANE_API_KEY: SECRET });
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /Would link/);
      assert.equal(record(linkRegistry, "linkable").ticket_provider.board_id, "", "a dry run must not write");
    });

    check("project link --apply stamps provider provenance in both stores", () => {
      const run = cli(["project", "link", "linkable", BOARD_ID, "--registry", linkRegistry, "--apply"], {
        PLANE_BASE: planeBase,
        PLANE_API_KEY: SECRET,
      });
      assert.equal(run.status, 0, run.stderr);
      const provider = record(linkRegistry, "linkable").ticket_provider;
      assert.equal(provider.board_id, BOARD_ID);
      // Plane assigns the key, so it is read back and labelled as the
      // provider's — never the "LINK" pjangler proposed.
      assert.equal(provider.identifier, "LIVE");
      assert.equal(provider.identifier_source, "provider");
      assert.ok(provider.identifier_fetched_at);
      assert.ok(provider.board_confirmed_at);
      assert.equal(provider.state, "linked");
      // The adapters read the repo manifest, so it cannot be left behind.
      const manifest = JSON.parse(readFileSync(join(linkDir, ".project.json"), "utf8")).ticket_provider;
      assert.equal(manifest.board_id, BOARD_ID);
      assert.equal(manifest.identifier, "LIVE");
      assert.equal(manifest.identifier_source, "provider");
      assert.ok(manifest.board_confirmed_at);
      assert.equal(manifest.state, "linked");
    });
  } finally {
    stub.kill();
  }

  // Trello has no reachable base-URL seam, so this half runs in-process against
  // the module boundary with fetch injected — the same seam
  // project-identity-regressions uses.
  const bundleOut = join(makeDir("bundle"), "identity.cjs");
  buildSync({
    entryPoints: [join(ROOT, "src", "project", "identity.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: bundleOut,
    logLevel: "silent",
  });
  const { linkProjectBoard } = createRequire(import.meta.url)(bundleOut);

  await checkAsync("link rejects unsupported, absent, conflicting and malformed canonical bindings before fetch or write", async () => {
    for (const [label, provider, registryType] of [
      ["linear", { type: "linear", board_id: "old" }, "plane"],
      ["trello", { type: "trello", board_id: "old" }, "plane"],
      ["missing-type", { board_id: "old" }, "plane"],
      ["absent", undefined, "plane"],
      ["malformed", { type: 2, board_id: "old" }, "plane"],
      ["other-board", { type: "plane", board_id: "manifest-board" }, "plane"],
      ["requested-board", { type: "plane", board_id: "manifest-board" }, "plane"],
      ["requested-trello-board", { type: "trello", board_id: "manifest-board" }, "trello"],
      ["other-workspace", { type: "plane", workspace: "manifest-space", board_id: "" }, "plane"],
    ]) {
      const slug = `link-${label}`;
      const registry = registryFor(slug);
      const repo = join(workspace, slug);
      mkdirSync(repo);
      const manifestPath = join(repo, ".project.json");
      const manifestText = JSON.stringify({ project_id: slug, project_name: slug,
        ...(provider === undefined ? {} : { ticket_provider: provider }) });
      writeFileSync(manifestPath, manifestText);
      const registryText = YAML.stringify({ schema_version: 1, projects: { [slug]: {
        name: slug, slug, repo_path: repo, description: "", status: "active", source_artifacts: [],
        template: { commonproject: { enabled: true, primary_language: "python" } },
        ticket_provider: { type: registryType, workspace: "33god", identifier: "OLD", board_id: label === "other-board" ? "registry-board" : "",
          state: "planned", identifier_source: "proposed" }, agents: {},
        created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
      } } });
      writeFileSync(registry, registryText);
      let calls = 0;
      const original = globalThis.fetch;
      globalThis.fetch = async () => { calls++; throw new Error("provider requested"); };
      try {
        for (const apply of [false, true]) {
          await assert.rejects(() => linkProjectBoard({ slug, boardId: BOARD_ID, registryPath: registry, apply,
            env: hermeticEnv({ PLANE_BASE: "http://127.0.0.1:1", PLANE_API_KEY: SECRET }) }),
          /Cannot link board:|conflicts with canonical manifest/);
          assert.equal(calls, 0, `${label}: no provider request`);
          assert.equal(readFileSync(manifestPath, "utf8"), manifestText);
          assert.equal(readFileSync(registry, "utf8"), registryText);
        }
      } finally { globalThis.fetch = original; }
    }
  });

  await checkAsync("registry-only link still uses its supported provider", async () => {
    const registry = registryFor("registry-only");
    const repo = join(workspace, "registry-only");
    mkdirSync(repo);
    writeFileSync(registry, YAML.stringify({ schema_version: 1, projects: { "registry-only": {
      name: "Registry Only", slug: "registry-only", repo_path: repo, description: "", status: "active", source_artifacts: [],
      template: { commonproject: { enabled: true, primary_language: "python" } },
      ticket_provider: { type: "trello", workspace: "", identifier: "REG", board_id: "", state: "planned", identifier_source: "proposed" },
      agents: {}, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
    } } }));
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ id: "abc123", name: "Existing Board", closed: false }), { status: 200 }); };
    try {
      const result = await linkProjectBoard({ slug: "registry-only", boardId: "abc123", registryPath: registry, apply: false,
        env: hermeticEnv({ TRELLO_API_KEY: "k", TRELLO_TOKEN: "t" }) });
      assert.equal(result.provider, "trello");
      assert.equal(calls, 1);
      assert.equal(record(registry, "registry-only").ticket_provider.board_id, "");
    } finally { globalThis.fetch = original; }
  });

  await checkAsync("a Trello link rests on board_confirmed_at, and its key stays a proposal", async () => {
    const registry = registryFor("trello");
    const repo = join(workspace, "trello-repo");
    mkdirSync(repo, { recursive: true });
    writeFileSync(
      registry,
      YAML.stringify({
        schema_version: 1,
        projects: {
          trelloish: {
            name: "Trelloish",
            slug: "trelloish",
            repo_path: repo,
            description: "",
            status: "active",
            source_artifacts: [],
            template: { commonproject: { enabled: true, primary_language: "python" } },
            ticket_provider: { type: "trello", workspace: "", identifier: "TREL", identifier_source: "proposed", board_id: "", state: "planned" },
            agents: {},
            created_at: "2026-01-01T00:00:00.000Z",
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        },
      }, { lineWidth: 0 }),
    );
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(
      JSON.stringify({ id: "abc123", name: "A Trello Board", closed: false }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
    try {
      const result = await linkProjectBoard({
        slug: "trelloish",
        boardId: "abc123",
        apply: true,
        registryPath: registry,
        env: hermeticEnv({ TRELLO_API_KEY: "k", TRELLO_TOKEN: "t" }),
      });
      assert.equal(result.state, "linked");
      assert.ok(result.boardConfirmedAt, "any provider can confirm a board exists, and a link rests on that");
      // Trello assigns no key. Claiming otherwise is the shape the registry
      // contract forbids, so the proposal stands and that is not a defect.
      assert.equal(result.identifierSource, "proposed");
      assert.equal(result.identifier, "TREL");
      const provider = record(registry, "trelloish").ticket_provider;
      assert.equal(provider.board_id, "abc123");
      assert.equal(provider.identifier_source, "proposed");
      assert.equal("identifier_fetched_at" in provider, false, "a proposal has no fetch instant");
      assert.ok(provider.board_confirmed_at);
      assert.equal(provider.state, "linked");
    } finally {
      globalThis.fetch = original;
    }
  });

  await checkAsync("a Trello link refuses an archived board", async () => {
    const registry = registryFor("trello-archived");
    writeFileSync(registry, readFileSync(join(workspace, "trello-registry.yaml"), "utf8"));
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(
      JSON.stringify({ id: "abc123", name: "Archived", closed: true }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
    try {
      await assert.rejects(
        () => linkProjectBoard({
          slug: "trelloish",
          boardId: "abc123",
          apply: true,
          registryPath: registry,
          env: hermeticEnv({ TRELLO_API_KEY: "k", TRELLO_TOKEN: "t" }),
        }),
        /archived/,
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("pj init board ingress regressions passed");
} finally {
  for (const dir of temporary.reverse()) rmSync(dir, { recursive: true, force: true });
}
