import "./helpers/hermetic-suite.mjs";
// PJAN-171: one versioning engine. pjangler ships the mise-versioning engine in
// three places -- the CommonProject template (what `pj migrate mise.versioning`
// writes into every project), pjangler's own .mise/scripts, and the repo-owned
// mise-versioning skill (which the Skillex catalog vendors from this repo) --
// and they must be the same bytes. The catalog had moved ahead (gittag tag
// prefix, the `readonly <reason>` manifest line) while pjangler kept the older
// engine, so a migrate silently downgraded a prefixed or read-only repo. Every
// engine behaviour below runs the REAL shipped script in a disposable git repo.
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const COPIES = [
  "templates/commonproject/template/.mise/scripts/versioning.sh",
  ".mise/scripts/versioning.sh",
  "skills/mise-versioning/assets/versioning.sh",
];
const engine = join(root, COPIES[0]);
const initScript = join(root, "skills", "mise-versioning", "scripts", "init.sh");

const bundle = join(root, "node_modules", ".cache", `pjan-171-${process.pid}.mjs`);
buildSync({
  stdin: { contents: 'export { unsupportedVersionTypes } from "./src/parity/rules";', resolveDir: root },
  outfile: bundle, bundle: true, packages: "external", platform: "node", format: "esm", logLevel: "warning",
});
const { unsupportedVersionTypes } = await import(pathToFileURL(bundle).href);
rmSync(bundle);

const gitEnv = hermeticEnv({
  GIT_AUTHOR_NAME: "pjan171", GIT_AUTHOR_EMAIL: "pjan171@example.invalid",
  GIT_COMMITTER_NAME: "pjan171", GIT_COMMITTER_EMAIL: "pjan171@example.invalid",
});

function repo(files) {
  const dir = realpathSync(mkdtempSync("/tmp/pjan-171-"));
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: dir, env: gitEnv, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git("init", "-q");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
  const run = (...args) => spawnSync("bash", [engine, ...args], { cwd: dir, env: gitEnv, encoding: "utf8" });
  const read = (path) => readFileSync(join(dir, path), "utf8");
  return { dir, git, run, read, close: () => rmSync(dir, { recursive: true, force: true }) };
}
const ok = (r, what) => { assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`); return r; };

test("one engine: the template, pjangler's own copy and the skill asset are the same executable bytes", () => {
  const [first, ...rest] = COPIES.map((path) => readFileSync(join(root, path), "utf8"));
  for (const [index, text] of rest.entries()) assert.equal(text, first, `${COPIES[index + 1]} differs from ${COPIES[0]}`);
  for (const path of COPIES) assert.ok(statSync(join(root, path)).mode & 0o100, `${path} must be executable`);
  // The engine every copy carries is the one with the obsidian type, the gittag prefix and readonly.
  for (const needle of ["obsidian)", 'local prefix="${arg:-v}"', "readonly_reason()", "indent=(--tab)"]) {
    assert.ok(first.includes(needle), `engine lacks ${needle}`);
  }
  // The skill's own docs describe that engine.
  const skill = readFileSync(join(root, "skills", "mise-versioning", "SKILL.md"), "utf8");
  const types = readFileSync(join(root, "skills", "mise-versioning", "references", "file-types.md"), "utf8");
  assert.match(skill, /`gittag` \(optional tag prefix\)/);
  assert.match(types, /obsidian/);
  assert.match(types, /readonly/);
});

test("obsidian: the manifest version is set, versions.json gains new -> minAppVersion once, tabs stay tabs", () => {
  const tab = (value) => `${JSON.stringify(value, null, "\t")}\n`;
  const r = repo({
    ".mise/version-files.conf": "json package.json\nobsidian manifest.json\n",
    "package.json": tab({ name: "plugin", version: "1.0.0" }),
    "manifest.json": tab({ id: "plugin", version: "1.0.0", minAppVersion: "0.15.0" }),
    "versions.json": tab({ "1.0.0": "0.15.0" }),
  });
  try {
    assert.equal(ok(r.run("current"), "current").stdout.trim(), "v1.0.0");
    ok(r.run("set", "1.2.0"), "set");
    assert.equal(JSON.parse(r.read("manifest.json")).version, "1.2.0");
    assert.equal(JSON.parse(r.read("package.json")).version, "1.2.0");
    assert.deepEqual(JSON.parse(r.read("versions.json")), { "1.0.0": "0.15.0", "1.2.0": "0.15.0" });
    for (const path of ["manifest.json", "versions.json", "package.json"]) {
      assert.match(r.read(path), /^\t"/m, `${path} must stay tab-indented`);
      assert.doesNotMatch(r.read(path), /^ {2}"/m, `${path} must not be rewritten with spaces`);
    }
    // repeated set/sync is safe, and an existing mapping is never replaced
    const manifest = JSON.parse(r.read("manifest.json"));
    writeFileSync(join(r.dir, "manifest.json"), tab({ ...manifest, minAppVersion: "0.16.0" }));
    ok(r.run("set", "1.2.0"), "set again");
    ok(r.run("sync"), "sync");
    assert.deepEqual(JSON.parse(r.read("versions.json")), { "1.0.0": "0.15.0", "1.2.0": "0.15.0" });
    ok(r.run("check"), "check");
  } finally { r.close(); }
});

test("a two-space JSON file keeps two-space indentation", () => {
  const r = repo({ ".mise/version-files.conf": "json package.json\n", "package.json": `${JSON.stringify({ name: "x", version: "0.1.0" }, null, 2)}\n` });
  try {
    ok(r.run("bump", "patch"), "bump");
    assert.equal(r.read("package.json"), `${JSON.stringify({ name: "x", version: "0.1.1" }, null, 2)}\n`);
  } finally { r.close(); }
});

test("gittag: vX.Y.Z annotated tags by default, an existing tag is skipped, current prints vX.Y.Z", () => {
  const r = repo({ ".mise/version-files.conf": "gittag .\n", "README.md": "x\n" });
  try {
    const first = ok(r.run("set", "1.0.0"), "set");
    assert.match(first.stderr, /created git tag v1\.0\.0/);
    assert.equal(r.git("cat-file", "-t", "v1.0.0"), "tag", "an annotated tag");
    const again = ok(r.run("set", "1.0.0"), "set again");
    assert.match(again.stderr, /git tag v1\.0\.0 already exists, skipping/);
    assert.equal(ok(r.run("current"), "current").stdout.trim(), "v1.0.0");
  } finally { r.close(); }
});

test("gittag prefix: `gittag . app-v` reads and writes app-vX.Y.Z (it read v0.0.0 before)", () => {
  const r = repo({ ".mise/version-files.conf": "gittag . app-v\n", "README.md": "x\n" });
  try {
    r.git("tag", "-a", "app-v2.3.4", "-m", "app-v2.3.4");
    r.git("tag", "-a", "v9.9.9", "-m", "an unrelated v tag");
    assert.equal(ok(r.run("current"), "current").stdout.trim(), "v2.3.4");
    ok(r.run("bump", "patch"), "bump");
    assert.equal(r.git("tag", "--list", "app-v2.3.5"), "app-v2.3.5");
    assert.equal(r.git("tag", "--list", "v2.3.5"), "", "the default v prefix is not used");
  } finally { r.close(); }
});

test("readonly: current and check still work, every write refuses with the reason and changes nothing", () => {
  const conf = "readonly the deploy hub owns this version\njson package.json\n";
  const pkg = `${JSON.stringify({ name: "x", version: "3.1.0" }, null, 2)}\n`;
  const r = repo({ ".mise/version-files.conf": conf, "package.json": pkg });
  try {
    assert.equal(ok(r.run("current"), "current").stdout.trim(), "v3.1.0");
    ok(r.run("check"), "check");
    for (const args of [["bump", "patch"], ["set", "4.0.0"], ["sync"]]) {
      const refused = r.run(...args);
      assert.equal(refused.status, 1, `${args.join(" ")} must refuse`);
      assert.match(refused.stderr, /this repo's version is read-only: the deploy hub owns this version/);
    }
    assert.equal(r.read("package.json"), pkg);
  } finally { r.close(); }
});

test("the skill's init.sh installs the engine into a plugin repo whose manifest names obsidian", () => {
  const tab = (value) => `${JSON.stringify(value, null, "\t")}\n`;
  const r = repo({
    ".mise/version-files.conf": "json package.json\nobsidian manifest.json\n",
    "package.json": tab({ name: "plugin", version: "1.0.0" }),
    "manifest.json": tab({ id: "plugin", version: "1.0.0", minAppVersion: "0.15.0" }),
    "versions.json": tab({ "1.0.0": "0.15.0" }),
  });
  try {
    const init = spawnSync("bash", [initScript], { cwd: r.dir, env: gitEnv, encoding: "utf8" });
    assert.equal(init.status, 0, init.stderr + init.stdout);
    assert.doesNotMatch(init.stderr + init.stdout, /unknown manifest type/);
    assert.equal(r.read(".mise/scripts/versioning.sh"), readFileSync(engine, "utf8"));
    assert.equal(r.read(".mise/version-files.conf"), "json package.json\nobsidian manifest.json\n", "an existing manifest is kept");
    chmodSync(join(r.dir, ".mise", "scripts", "versioning.sh"), 0o755);
    assert.equal(spawnSync(join(r.dir, ".mise", "scripts", "versioning.sh"), ["current"], { cwd: r.dir, env: gitEnv, encoding: "utf8" }).stdout.trim(), "v1.0.0");
  } finally { r.close(); }
});

test("the mise.versioning audit treats `readonly` as a directive, not an unknown type", () => {
  const current = readFileSync(engine, "utf8");
  assert.deepEqual(unsupportedVersionTypes("readonly the hub owns it\njson package.json\ngittag . app-v\n", current), []);
  assert.deepEqual(unsupportedVersionTypes("json package.json\nobsidian manifest.json\n", current), []);
  // An engine without the directive (or without a type) is still caught, so a
  // migrate that would install it is flagged rather than half-bumping.
  const old = current.replace("readonly_reason()", "no_directive()").replace("json|obsidian)", "json)").replace("    obsidian)\n", "    obsidian-gone)\n");
  assert.deepEqual(unsupportedVersionTypes("readonly the hub owns it\njson package.json\n", old), ["readonly"]);
  assert.deepEqual(unsupportedVersionTypes("obsidian manifest.json\n", old), ["obsidian"]);
});
