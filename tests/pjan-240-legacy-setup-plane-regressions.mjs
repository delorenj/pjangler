import "./helpers/hermetic-suite.mjs";
// PJAN-240: PJAN-226 made pjangler's own .mise/scripts/setup-plane.py a read-only reporter, but byte-identical
// copies of the OLD placeholder-writing script still live in adopted projects (DigiPop, gruvato, OptionJangler,
// TonnyBox, mcp-server-trello under .mise/scripts/; TonnyBox, castagram, perth under .scripts/). The
// `scripts.legacy-setup-plane` rule audits them and migrates a byte-identical legacy copy to the reporter.
//
// What it holds:
//   1. each known legacy version, at BOTH locations: audit is a fixable fail, --dry-run writes nothing,
//      apply replaces it with the shipped reporter bytes (mode kept, no temp left), a second apply is a noop
//      and the rule then passes.
//   2. the reporter (current asset and the first-shipped PJAN-226 bytes) is a pass and a noop.
//   3. a locally modified copy, a symlink and a directory are NOT fixable, refused with a finding that names the
//      file and the manual step, and never touched; a legacy + modified pair replaces only the legacy one.
//   4. a PLACEHOLDER .plane.json is reported (a detail; a pass when alone, since sot.project-json fails on it), never touched, and
//      a real-id .plane.json is not called a placeholder.
//   5. the replaced script no longer writes .plane.json when run the way `mise run setup` runs it.
//   6. the reporter asset ships in the npm tarball, and the fixtures are the exact bytes the rule recognises.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { bundleDir, bundleSrc } from "./helpers/bundle-src.mjs";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "dist", "index.js");
assert.ok(existsSync(cli), "dist/index.js is missing; run `npm run build` first");

const work = hermeticScratch("pjan-240-");
after(() => rmSync(work, { recursive: true, force: true }));
process.env.GIT_CEILING_DIRECTORIES = work;

// replaceInPlace is exercised directly (the swap guards cannot be raced through the CLI); bundled via the helper.
const bundleScratch = bundleDir("pjan-240-bundle-");
const bundlePath = join(bundleScratch, "legacy-setup-plane.mjs");
bundleSrc({ entryPoints: [join(root, "src", "parity", "legacy-setup-plane.ts")], outfile: bundlePath });
const { replaceInPlace, createLegacySetupPlaneChecks } = await import(pathToFileURL(bundlePath).href);
rmSync(bundleScratch, { recursive: true, force: true });

const RULE = "scripts.legacy-setup-plane";
const MISE = ".mise/scripts/setup-plane.py";
const SCRIPTS = ".scripts/setup-plane.py";
const LOCATIONS = [MISE, SCRIPTS];

const reporter = readFileSync(join(root, ".mise", "scripts", "setup-plane.py"));
const firstReporter = readFileSync(join(root, "tests", "data", "pjan-240", "setup-plane.reporter-first.py"));
// The first-shipped reporter (PJAN-226, commit 8c6cf89), recognised even after the asset is edited.
const FIRST_REPORTER_SHA = "378771075e4beb17b86c3e32d42f588d99ae960a04fd581b160ffbda64759418";
assert.equal(createHash("sha256").update(firstReporter).digest("hex"), FIRST_REPORTER_SHA, "fixture drifted from the first-shipped reporter");
const LEGACY = {
  "mise-era": { bytes: readFileSync(join(root, "tests", "data", "pjan-240", "setup-plane.mise-era.py")), sha: "d64e98b0a4ba56f5abb5527acb89c864435e23e64f89508fd6d6b19e0baf2f6e" },
  "scripts-era": { bytes: readFileSync(join(root, "tests", "data", "pjan-240", "setup-plane.scripts-era.py")), sha: "00e67ae54a5915bf4ffdf0eff276ee97a887c6ab8528a40f66089bbeddbb6662" },
};
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

let n = 0;
function repo() {
  const dir = join(work, `repo-${++n}`);
  mkdirSync(dir, { recursive: true });
  assert.equal(spawnSync("git", ["init", "-q", dir], { encoding: "utf8", env: hermeticEnv({ GIT_CEILING_DIRECTORIES: work }) }).status, 0);
  return dir;
}

function place(dir, rel, bytes, mode = 0o755) {
  const path = join(dir, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, bytes);
  chmodSync(path, mode);
  return path;
}

function pj(args) {
  const home = join(work, "home");
  mkdirSync(home, { recursive: true });
  const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
    cwd: work,
    env: hermeticEnv({ HOME: home, GIT_CEILING_DIRECTORIES: work, NO_COLOR: "1" }),
    encoding: "utf8",
  });
  assert.equal(result.error, undefined);
  let body;
  try { body = JSON.parse(result.stdout); }
  catch { assert.fail(`pj ${args.join(" ")} printed no JSON (exit ${result.status}):\n${result.stdout}\n${result.stderr}`); }
  return { body, status: result.status };
}

const audit = (dir) => {
  const { body } = pj(["audit", dir, "--rules", RULE]);
  assert.equal(body.rules.length, 1, JSON.stringify(body));
  return body.rules[0];
};
const migrate = (dir, ...flags) => {
  const { body, status } = pj(["migrate", RULE, dir, ...flags]);
  const result = body.results.find((r) => r.id === RULE);
  assert.ok(result, JSON.stringify(body));
  return { result, status };
};
/** Every file under dir (minus .git), so "writes nothing" means nothing, not "nothing I looked at". */
const tree = (dir, rel = "") => readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((entry) => {
  if (entry.name === ".git") return [];
  const sub = join(rel, entry.name);
  return entry.isDirectory() ? tree(dir, sub) : [sub];
}).sort();

for (const [era, { bytes, sha: expected }] of Object.entries(LEGACY)) {
  for (const location of LOCATIONS) {
    test(`${era} copy at ${location}: audit, dry run, apply, second apply`, () => {
      assert.equal(sha(bytes), expected, "fixture drifted from the version the rule recognises");
      const dir = repo();
      const path = place(dir, location, bytes, 0o750);
      const files = tree(dir);

      const finding = audit(dir);
      assert.equal(finding.status, "fail");
      assert.equal(finding.fixable, true);
      assert.equal(finding.title, "Legacy setup-plane.py retired");
      assert.ok(finding.details.some((d) => d.startsWith(location) && /legacy placeholder-writing script/.test(d)), JSON.stringify(finding));

      const dry = migrate(dir, "--dry-run");
      assert.equal(dry.result.status, "applied");
      assert.deepEqual(dry.result.changedFiles, [path]);
      assert.deepEqual(readFileSync(path), bytes, "dry run must not touch the script");
      assert.deepEqual(tree(dir), files, "dry run must not create or remove anything");
      assert.equal(audit(dir).status, "fail");

      const applied = migrate(dir);
      assert.equal(applied.result.status, "applied");
      assert.deepEqual(applied.result.changedFiles, [path]);
      assert.deepEqual(readFileSync(path), reporter);
      assert.equal(lstatSync(path).mode & 0o777, 0o750, "the file mode is kept");
      assert.deepEqual(tree(dir), files, "no temp file is left behind");
      assert.equal(audit(dir).status, "pass");

      const second = migrate(dir);
      assert.equal(second.result.status, "noop");
      assert.deepEqual(second.result.changedFiles, []);
      assert.deepEqual(readFileSync(path), reporter);
    });
  }
}

test("both locations in one repo are both replaced (TonnyBox shape)", () => {
  const dir = repo();
  const a = place(dir, MISE, LEGACY["mise-era"].bytes);
  const b = place(dir, SCRIPTS, LEGACY["scripts-era"].bytes);
  const finding = audit(dir);
  assert.equal(finding.status, "fail");
  assert.match(finding.summary, /^2 legacy/);
  const { result } = migrate(dir);
  assert.equal(result.status, "applied");
  assert.deepEqual([...result.changedFiles].sort(), [a, b].sort());
  assert.deepEqual(readFileSync(a), reporter);
  assert.deepEqual(readFileSync(b), reporter);
});

test("the reporter is a pass and a noop, whichever bytes of it ship", () => {
  for (const location of LOCATIONS) {
    const dir = repo();
    const path = place(dir, location, reporter);
    const finding = audit(dir);
    assert.equal(finding.status, "pass", JSON.stringify(finding));
    assert.match(finding.summary, /read-only reporter/);
    const { result } = migrate(dir);
    assert.equal(result.status, "noop");
    assert.deepEqual(result.changedFiles, []);
    assert.deepEqual(readFileSync(path), reporter);
  }
  // The first-shipped bytes stay recognised even when the shipped asset is edited later (KNOWN_REPORTER_SHA256 fallback).
  for (const location of LOCATIONS) {
    const dir = repo();
    const path = place(dir, location, firstReporter);
    assert.equal(audit(dir).status, "pass");
    const { result } = migrate(dir);
    assert.equal(result.status, "noop");
    assert.deepEqual(readFileSync(path), firstReporter);
  }
  assert.equal(sha(reporter), FIRST_REPORTER_SHA, "if the shipped reporter changed on purpose, keep the first-shipped bytes in KNOWN_REPORTER_SHA256 and update this pin");
});

test("no setup-plane.py at all is a pass and a noop", () => {
  const dir = repo();
  assert.equal(audit(dir).status, "pass");
  const { result } = migrate(dir);
  assert.equal(result.status, "noop");
});

test("a locally modified copy is refused, named, and left untouched", () => {
  for (const location of LOCATIONS) {
    const dir = repo();
    const edited = Buffer.concat([LEGACY["mise-era"].bytes, Buffer.from("\n# local tweak\n")]);
    const path = place(dir, location, edited);
    const finding = audit(dir);
    assert.equal(finding.status, "fail");
    assert.equal(finding.fixable, false);
    assert.ok(finding.details.some((d) => d.startsWith(location) && /never overwrites a modified copy/.test(d) && /by hand/.test(d)), JSON.stringify(finding));
    const files = tree(dir);
    for (const flags of [["--dry-run"], []]) {
      const { result, status } = migrate(dir, ...flags);
      assert.equal(result.status, "blocked");
      assert.deepEqual(result.changedFiles, []);
      assert.notEqual(status, 0, "a refusal must not exit 0");
      assert.ok(result.details.some((d) => d.startsWith(location)), JSON.stringify(result));
      assert.deepEqual(readFileSync(path), edited);
      assert.deepEqual(tree(dir), files);
    }
  }
});

test("an unknown script, a symlink and a directory are refused too", () => {
  const unknown = repo();
  const path = place(unknown, MISE, "#!/bin/sh\necho mine\n");
  assert.equal(audit(unknown).fixable, false);
  assert.equal(migrate(unknown).result.status, "blocked");
  assert.equal(readFileSync(path, "utf8"), "#!/bin/sh\necho mine\n");

  const link = repo();
  place(link, "elsewhere.py", LEGACY["mise-era"].bytes);
  mkdirSync(join(link, ".mise", "scripts"), { recursive: true });
  symlinkSync(join(link, "elsewhere.py"), join(link, MISE));
  const linkFinding = audit(link);
  assert.equal(linkFinding.fixable, false);
  assert.match(linkFinding.details.join("\n"), /is a symlink/);
  assert.equal(migrate(link).result.status, "blocked");
  assert.equal(lstatSync(join(link, MISE)).isSymbolicLink(), true);
  assert.deepEqual(readFileSync(join(link, "elsewhere.py")), LEGACY["mise-era"].bytes);

  const dirRepo = repo();
  mkdirSync(join(dirRepo, MISE), { recursive: true });
  assert.match(audit(dirRepo).details.join("\n"), /is not a regular file/);
  assert.equal(migrate(dirRepo).result.status, "blocked");
});

test("the first-shipped reporter stays a pass after the shipped asset is edited; a broken shipped reporter blocks migrate", async () => {
  const [check] = createLegacySetupPlaneChecks();
  const fakePackage = (bytes) => {
    const pkg = join(work, `pkg-${++n}`);
    mkdirSync(join(pkg, ".mise", "scripts"), { recursive: true });
    writeFileSync(join(pkg, ".mise", "scripts", "setup-plane.py"), bytes);
    return pkg;
  };
  const ctxFor = (dir, pkg, dryRun = false) => ({ repoRoot: dir, pjanglerRoot: pkg, dryRun });
  // asset edited later: the first-shipped bytes in a project are still the reporter
  const dir = repo();
  place(dir, MISE, firstReporter);
  const edited = fakePackage(Buffer.concat([reporter, Buffer.from("\n# a later reporter edit\n")]));
  assert.equal((await check.audit(ctxFor(dir, edited))).status, "pass");
  // empty, or a legacy copy shipped as the "reporter": refuse, write nothing
  for (const bytes of [Buffer.alloc(0), LEGACY["mise-era"].bytes]) {
    const legacyDir = repo();
    const path = place(legacyDir, MISE, LEGACY["mise-era"].bytes);
    const ctx = ctxFor(legacyDir, fakePackage(bytes));
    const finding = await check.audit(ctx);
    assert.equal(finding.fixable, false);
    const result = await check.migrate(ctx, finding);
    assert.equal(result.status, "blocked");
    assert.deepEqual(readFileSync(path), LEGACY["mise-era"].bytes);
  }
});

test("a symlinked scripts directory is refused: nothing is written outside the project root", () => {
  for (const [location, linkDir] of [[MISE, ".mise"], [MISE, ".mise/scripts"], [SCRIPTS, ".scripts"]]) {
    const dir = repo();
    const outsideRoot = join(work, `outside-${++n}`);
    const outside = join(outsideRoot, "scripts");
    const target = place(outsideRoot, linkDir === ".mise" ? "scripts/scripts/setup-plane.py" : "scripts/setup-plane.py", LEGACY["mise-era"].bytes);
    mkdirSync(join(dir, linkDir, ".."), { recursive: true });
    symlinkSync(outside, join(dir, linkDir), "dir");
    assert.equal(location.startsWith(linkDir), true);
    const finding = audit(dir);
    assert.equal(finding.status, "fail");
    assert.equal(finding.fixable, false);
    assert.match(finding.details.join("\n"), /symlinked directory/);
    for (const flags of [["--dry-run"], []]) {
      const { result, status } = migrate(dir, ...flags);
      assert.equal(result.status, "blocked");
      assert.deepEqual(result.changedFiles, []);
      assert.notEqual(status, 0);
    }
    assert.deepEqual(readFileSync(target), LEGACY["mise-era"].bytes, "the file behind the symlink is untouched");
    assert.deepEqual(readdirSync(join(target, "..")), ["setup-plane.py"], "no temp file in the outside directory");
  }
});

test("replaceInPlace refuses a copy edited after the audit, and never removes a file it did not create", () => {
  const dir = repo();
  const path = place(dir, MISE, LEGACY["mise-era"].bytes);
  const stale = { kind: "legacy", rel: MISE, path, mode: 0o755, label: "stale audit" };
  const edited = Buffer.concat([LEGACY["mise-era"].bytes, Buffer.from("\n# edited after the audit\n")]);
  writeFileSync(path, edited);
  assert.throws(() => replaceInPlace(stale, reporter, dir), /changed while migrating/);
  assert.deepEqual(readFileSync(path), edited, "the edited copy survives");
  assert.deepEqual(readdirSync(join(dir, ".mise", "scripts")), ["setup-plane.py"], "the temp file is removed");

  // a symlink swapped in after the audit is refused too
  const elsewhere = place(dir, "elsewhere.py", LEGACY["mise-era"].bytes);
  rmSync(path);
  symlinkSync(elsewhere, path);
  assert.throws(() => replaceInPlace(stale, reporter, dir));
  assert.deepEqual(readFileSync(elsewhere), LEGACY["mise-era"].bytes);

  // an unrelated *.tmp at the old predictable temp name is left alone
  rmSync(path);
  writeFileSync(path, LEGACY["mise-era"].bytes);
  const bystander = join(dir, ".mise", "scripts", `setup-plane.py.pjan240-${process.pid}.tmp`);
  writeFileSync(bystander, "operator file");
  replaceInPlace(stale, reporter, dir);
  assert.equal(readFileSync(bystander, "utf8"), "operator file");
  assert.deepEqual(readFileSync(path), reporter);
});

test("a legacy copy beside a modified one: the legacy copy is replaced, the modified one is refused", () => {
  const dir = repo();
  const legacy = place(dir, MISE, LEGACY["mise-era"].bytes);
  const edited = place(dir, SCRIPTS, "# my own setup-plane\n");
  const finding = audit(dir);
  assert.equal(finding.status, "fail");
  assert.equal(finding.fixable, true);
  const { result, status } = migrate(dir);
  assert.equal(result.status, "partial");
  assert.notEqual(status, 0);
  assert.deepEqual(result.changedFiles, [legacy]);
  assert.deepEqual(readFileSync(legacy), reporter);
  assert.equal(readFileSync(edited, "utf8"), "# my own setup-plane\n");
  assert.ok(result.details.some((d) => d.startsWith(SCRIPTS)));
  // what is left is exactly the unmigratable file
  const after = audit(dir);
  assert.equal(after.fixable, false);
  assert.equal(after.details.length, 1);
});

const PLACEHOLDER = `${JSON.stringify({ workspace: "33god", project_id: "PLACEHOLDER", project_identifier: "DEMO" }, null, 2)}\n`;

test("a PLACEHOLDER .plane.json beside a legacy script is reported and never touched", () => {
  const dir = repo();
  place(dir, MISE, LEGACY["mise-era"].bytes);
  writeFileSync(join(dir, ".plane.json"), PLACEHOLDER);
  const finding = audit(dir);
  assert.equal(finding.status, "fail");
  assert.ok(finding.details.some((d) => /\.plane\.json is a placeholder \(project_id PLACEHOLDER\)/.test(d)), JSON.stringify(finding));
  assert.match(finding.details.join("\n"), /sot\.project-json moves it aside/);
  for (const flags of [["--dry-run"], []]) {
    migrate(dir, ...flags);
    assert.equal(readFileSync(join(dir, ".plane.json"), "utf8"), PLACEHOLDER, "this rule never deletes or renames .plane.json");
  }
  assert.equal(existsSync(join(dir, ".plane.json.migrated-backup")), false);
});

test("a PLACEHOLDER .plane.json alone is reported but is a pass, not a second failure", () => {
  const dir = repo();
  place(dir, MISE, reporter);
  writeFileSync(join(dir, ".plane.json"), PLACEHOLDER);
  const finding = audit(dir);
  assert.equal(finding.status, "pass", JSON.stringify(finding));
  assert.equal(finding.fixable, false);
  assert.match(finding.summary, /placeholder \.plane\.json is present/);
  assert.match(finding.details.join("\n"), /project_id PLACEHOLDER/);
  assert.equal(migrate(dir).result.status, "noop");
  assert.equal(readFileSync(join(dir, ".plane.json"), "utf8"), PLACEHOLDER);
});

test("a real .plane.json (a real project id) is not called a placeholder", () => {
  const dir = repo();
  place(dir, SCRIPTS, LEGACY["scripts-era"].bytes);
  writeFileSync(join(dir, ".plane.json"), JSON.stringify({ workspace: "33god", project_id: "8ce8a36f-b87a-4a87-9377-93bf3cb38503", project_identifier: "CAST" }));
  const finding = audit(dir);
  assert.equal(finding.status, "fail");
  assert.equal(finding.details.some((d) => /placeholder/i.test(d.replace("legacy placeholder-writing script", ""))), false, JSON.stringify(finding));
  const existing = readFileSync(join(dir, ".plane.json"));
  assert.equal(migrate(dir).result.status, "applied");
  assert.deepEqual(readFileSync(join(dir, ".plane.json")), existing, "a real-id .plane.json is also outside this rule's ownership");
  assert.equal(existsSync(join(dir, ".plane.json.migrated-backup")), false);
  const alone = repo();
  writeFileSync(join(alone, ".plane.json"), JSON.stringify({ project_id: "8ce8a36f-b87a-4a87-9377-93bf3cb38503" }));
  assert.equal(audit(alone).status, "pass");
});

test("the replaced script, run the way `mise run setup` runs it, writes no .plane.json", () => {
  for (const [location, call] of [[MISE, ".mise/scripts/setup-plane.py"], [SCRIPTS, "./.scripts/setup-plane.py"]]) {
    const dir = repo();
    place(dir, location, LEGACY["mise-era"].bytes);
    assert.equal(migrate(dir).result.status, "applied");
    // no API key, so the OLD script would have written a PLACEHOLDER .plane.json here
    const run = spawnSync("python3", [call], { cwd: dir, env: hermeticEnv({ HTTPS_PROXY: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9" }), encoding: "utf8", timeout: 30_000 });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(existsSync(join(dir, ".plane.json")), false);
  }
});

test("the migrated setup entrypoint uses its original path, preserves setup tasks and manifests, and never requests Plane", () => {
  const linked = { project_name: "Demo", ticket_provider: { type: "plane", workspace: "33god", identifier: "DEMO", board_id: "18a79832-00fb-4146-b054-d88528f9fef3" } };
  const cases = [
    ["linked", JSON.stringify(linked), 0, 0, /33god\/DEMO \(18a79832-00fb-4146-b054-d88528f9fef3\)/],
    ["unlinked", JSON.stringify({ project_name: "Demo" }), 0, 1, /pj init/],
    ["invalid", "{not json", 0, 1, /not valid JSON/],
    ["missing", undefined, 0, 1, /pj init/],
  ];
  for (const [location, era] of [[MISE, "mise-era"], [SCRIPTS, "scripts-era"]]) {
    for (const [label, manifest, ordinaryStatus, checkStatus, message] of cases) {
      const dir = repo();
      const path = place(dir, location, LEGACY[era].bytes, 0o750);
      const project = join(dir, ".project.json");
      if (manifest !== undefined) writeFileSync(project, manifest);
      // A sitecustomize hook intercepts any urllib Plane call before it can leave the
      // fixture. The old writer would attempt this request when credentials exist.
      const stub = join(work, `network-stub-${++n}`);
      mkdirSync(stub);
      const calls = join(stub, "calls");
      writeFileSync(join(stub, "sitecustomize.py"), `import urllib.request\ndef blocked(*args, **kwargs):\n    with open(${JSON.stringify(calls)}, "a") as f: f.write("request\\n")\n    raise OSError("controlled Plane endpoint failure")\nurllib.request.urlopen = blocked\n`);
      const bin = join(stub, "bin");
      mkdirSync(bin);
      writeFileSync(join(bin, "mise"), "#!/bin/sh\n[ \"$1\" = trust ] || exit 9\n", { mode: 0o755 });
      const task = location === MISE
        ? "#!/bin/bash\nset -euo pipefail\nmise trust\npython3 .mise/scripts/setup-plane.py\nprintf 'Project ready.\\n'\n"
        : "#!/bin/bash\nset -euo pipefail\nmise trust\npython3 ./.scripts/setup-plane.py\nprintf 'Project ready.\\n'\n";
      const taskPath = place(dir, ".mise/tasks/setup", task);
      const beforeTask = readFileSync(taskPath);
      const beforeManifest = manifest === undefined ? undefined : readFileSync(project);
      assert.equal(migrate(dir).result.status, "applied", `${location} ${label}`);
      assert.deepEqual(readFileSync(taskPath), beforeTask, "migration must not change unrelated setup tasks");
      assert.deepEqual(readFileSync(path), reporter);
      for (const credentials of [false, true]) {
        const env = hermeticEnv({ PYTHONPATH: stub, ...(credentials ? { PLANE_33GOD_API_KEY: "fixture-not-a-key" } : {}), PATH: `${bin}:${process.env.PATH}` });
        const ordinary = spawnSync("bash", [taskPath], { cwd: dir, env, encoding: "utf8", timeout: 30_000 });
        assert.equal(ordinary.status, ordinaryStatus, `${location} ${label} credentials=${credentials}: ${ordinary.stdout}${ordinary.stderr}`);
        assert.match(ordinary.stdout, /Project ready\./);
        assert.match(ordinary.stdout + ordinary.stderr, message);
        const checked = spawnSync("python3", [location, "--check"], { cwd: dir, env, encoding: "utf8", timeout: 30_000 });
        assert.equal(checked.status, checkStatus, `${location} ${label} credentials=${credentials} --check: ${checked.stderr}`);
        assert.match(checked.stdout + checked.stderr, message);
        assert.equal(existsSync(calls), false, "an attempted Plane request must hit the controlled stub");
        assert.equal(existsSync(join(dir, ".plane.json")), false, "migrated setup must not create .plane.json");
        assert.deepEqual(manifest === undefined ? undefined : readFileSync(project), beforeManifest);
      }
      assert.equal(migrate(dir).result.status, "noop");
      assert.equal(audit(dir).status, "pass");
    }
  }
});

test("the reporter asset ships in the npm tarball, and the rule is documented", () => {
  const files = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).files;
  assert.ok(files.includes(".mise/scripts/setup-plane.py"), "package.json files must ship the reporter the rule copies");
  for (const doc of ["docs/component-inventory.md", "docs/architecture.md"]) {
    assert.match(readFileSync(join(root, doc), "utf8"), /scripts\.legacy-setup-plane/, `${doc} must list the rule`);
  }
});
