import "./helpers/hermetic-suite.mjs";
// PJAN-159: behavioural regressions for the residual src/parity coverage gaps
// (skill-roots, skills, rules, mise-toml) that stayed uncovered once bundled
// suites became visible to c8.
//
// Each test drives a function through the same entry a caller uses (the
// exported planners, the rule objects, the rewrite) against disposable
// fixtures and asserts what comes out, never that something was called.
import assert from "node:assert/strict";
import { chmodSync, existsSync, realpathSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { bundleSrc } from "./helpers/bundle-src.mjs";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";
import { skillFixture, skill as skillText } from "./helpers/skill-roots-harness.mjs";

const root = resolve(import.meta.dirname, "..");
const scratch = hermeticScratch("pjan-159-parity-");
after(() => {
  try { rmSync(scratch, { recursive: true, force: true }); } catch { /* best effort */ }
});

// The bundle lives in the scratch dir, not under node_modules/.cache: Node records
// no source map for a module whose path contains node_modules, so c8 saw the
// bundle (excluded) instead of src/ and credited nothing (measured, PJAN-159).
// Bare imports still resolve through a node_modules link beside the bundle.
mkdirSync(join(scratch, "bundle"), { recursive: true });
symlinkSync(join(root, "node_modules"), join(scratch, "bundle", "node_modules"));
const bundle = join(scratch, "bundle", "parity.mjs");
bundleSrc({
  stdin: {
    contents: [
      'export { scanToml, TomlScanError, shortCommand, rewriteMiseHooks } from "./src/parity/mise-toml";',
      'export { createMiseChecks, createAgentHooksChecks } from "./src/parity/rules";',
      'export * from "./src/parity/skill-roots";',
      'export { RecipeRegistry } from "./src/recipes/registry";',
      'export { createBmadChecks, createProjectChecks } from "./src/parity/rules";',
      'export { classifyRootCollision, dropLegacyRegistryField, handOffInstallerSkills, reconcileInstallerSkills, synchronizeProjectSkills } from "./src/parity/skills";',
    ].join("\n"),
    resolveDir: root,
  },
  outfile: bundle,
});
const sources = await import(pathToFileURL(bundle).href);
const { scanToml, TomlScanError, shortCommand, rewriteMiseHooks } = sources;

let counter = 0;
const dir = (tag) => {
  const path = join(scratch, `${tag}-${counter++}`);
  mkdirSync(path, { recursive: true });
  return path;
};
const put = (path, content) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); };
const ownsPrefix = (prefix) => ({ name: "pjan-159", renameLegacy: false, owns: (command) => command.startsWith(prefix) });

// ---------------------------------------------------------------------------
// mise-toml
// ---------------------------------------------------------------------------

test("scanToml rejects malformed mise.toml with the line it failed on", () => {
  const cases = [
    ["[tasks] junk\n", /^line 1: unexpected "j"/],
    ["# note\n[[tasks] x\n", /^line 2: expected \]\] after an array-of-tables name/],
    ["a = 'unterminated\n", /^line 1: newline inside a string/],
    ["a = 'unterminated", /^line 1: unterminated string/],
    ['a = "unterminated', /^line 1: unterminated string/],
    ['a = """never closed\nstill open\n', /^line 3: unterminated multi-line string/],
    ["ok = 1\nname = \"unterminated\n", /^line 2: newline inside a string/],
    ["[tasks\n", /^line 1: expected \] after a table name/],
    ["= 5\n", /^line 1: expected a key/],
    ["a b\n", /^line 1: expected = after a key/],
    ["a =\n", /^line 1: missing value/],
    ["a = [1, 2\n", /^line 2: unterminated array or inline table/],
  ];
  for (const [text, message] of cases) {
    assert.throws(() => scanToml(text), (error) => error instanceof TomlScanError && message.test(error.message), JSON.stringify(text));
  }
});

test("shortCommand flattens whitespace and elides a long command at 90 characters", () => {
  assert.equal(shortCommand("  echo   a\n\techo b  "), "echo a echo b");
  const long = `echo ${"x".repeat(200)}`;
  const short = shortCommand(long);
  assert.equal(short.length, 90);
  assert.equal(short, `${long.slice(0, 87)}...`);
  assert.equal(shortCommand("e".repeat(90)), "e".repeat(90), "exactly 90 stays whole");
  assert.equal(shortCommand("e".repeat(91)), `${"e".repeat(87)}...`, "one past 90 is elided");
});

test("a scripts array with some owned steps is reduced to a single run holding the kept steps", () => {
  const text = [
    "[[hooks.enter]]",
    '  scripts = ["owned-a", "keep-b", "owned-c"]  # keep this note',
    "",
  ].join("\n");
  const rewrite = rewriteMiseHooks(text, ownsPrefix("owned"));
  assert.equal(rewrite.refused, undefined);
  assert.match(rewrite.text, /^\s+run = "keep-b"  # keep this note$/m);
  assert.doesNotMatch(rewrite.text, /owned-/);
  assert.doesNotMatch(rewrite.text, /scripts/);
});

test("a multi-line scripts array keeps its comments above the single reduced run", () => {
  const text = [
    "[[hooks.enter]]",
    "scripts = [",
    '  "owned-a",',
    '  "keep-b",  # needed by codegen',
    "]",
    "",
  ].join("\n");
  const rewrite = rewriteMiseHooks(text, ownsPrefix("owned"));
  assert.equal(rewrite.refused, undefined);
  assert.equal(rewrite.text.trim().split("\n").at(-1), 'run = "keep-b"');
  assert.match(rewrite.text, /# needed by codegen/);
  assert.ok(rewrite.text.indexOf("# needed by codegen") < rewrite.text.indexOf('run = "keep-b"'), "the comment moves above the run line");
});

test("renameLegacy turns a kept legacy script / scripts table into run without touching its command", () => {
  const policy = { name: "pjan-159", renameLegacy: true, owns: () => false };
  const script = rewriteMiseHooks('[[hooks.enter]]\nscript = "echo hi"\n', policy);
  assert.equal(script.text, '[[hooks.enter]]\nrun = "echo hi"\n');
  const scripts = rewriteMiseHooks('[[hooks.enter]]\nscripts = ["echo a", "echo b"]\n', policy);
  assert.equal(scripts.text, '[[hooks.enter]]\nrun = "echo a\\necho b"\n');
});

test("scanToml keeps literal and multi-line strings whole, counts their lines, and tolerates a quoted key", () => {
  const text = [
    "pattern = 'C:\\path # not a comment'",
    'doc = """',
    "two # still the string",
    "lines \\",
    'continued"""  # trailing note',
    "after = 1",
    "\"quoted.key\" = 'v'",
    "multi = '''",
    "x",
    "'''",
    "tail = 2",
    "",
  ].join("\n");
  const statements = scanToml(text).filter((statement) => statement.type === "kv");
  assert.deepEqual(statements.map((statement) => statement.path), [["pattern"], ["doc"], ["after"], ["quoted.key"], ["multi"], ["tail"]]);
  assert.equal(statements[0].valueText, "'C:\\path # not a comment'");
  assert.deepEqual(statements[0].comments, []);
  assert.deepEqual(statements[1].comments, ["# trailing note"]);
  // The multi-line strings advance the line counter: later statements land on their own lines.
  assert.deepEqual(statements.map((statement) => statement.start), [0, 1, 5, 6, 7, 10]);
  assert.equal(statements[4].end, 10);
});

// ---------------------------------------------------------------------------
// skill-roots: comparing skills
// ---------------------------------------------------------------------------

const { skillContentIdentical, treeContainmentGap, treesIdentical } = sources;

function skillTree(tag, files) {
  const path = dir(tag);
  for (const [name, content] of Object.entries(files)) put(join(path, name), content);
  return path;
}
const SKILL_MD = "---\nname: alpha\ndescription: Fixture\n---\n# alpha\n";

test("skillContentIdentical ignores vendor provenance and bytecode but still compares every authored byte", () => {
  const authored = { "SKILL.md": SKILL_MD, "scripts/run.sh": "#!/bin/sh\necho hi\n" };
  const catalog = skillTree("catalog", { ...authored, ".source.yaml": "origin:\n  type: vendored\n" });
  const local = skillTree("local", {
    ...authored,
    "scripts/__pycache__/run.cpython-312.pyc": "bytecode",
    "scripts/helper.pyc": "bytecode",
    "scripts/helper.pyo": "bytecode",
  });
  assert.equal(skillContentIdentical(local, catalog), true, "provenance + bytecode never make a skill differ");
  assert.equal(skillContentIdentical(catalog, local), true, "and the comparison is symmetric");
  assert.equal(treesIdentical(local, catalog), false, "the lossless converter still sees every byte");

  const edited = skillTree("edited", { ...authored, "SKILL.md": `${SKILL_MD}local edit\n` });
  assert.equal(skillContentIdentical(edited, catalog), false, "an authored edit is a real difference");

  const nested = skillTree("nested", { ...authored, "docs/.source.yaml": "origin: nested\n" });
  assert.equal(skillContentIdentical(nested, catalog), false, ".source.yaml is provenance only at the skill root");

  const extra = skillTree("extra", { ...authored, "scripts/extra.sh": "echo new\n" });
  assert.equal(skillContentIdentical(extra, catalog), false, "an authored extra file is a real difference");

  const bytecodeOnly = skillTree("bytecode-dir", { ...authored, "tmp/__pycache__/x.pyc": "bytecode" });
  assert.equal(skillContentIdentical(bytecodeOnly, catalog), true, "a directory holding only bytecode was never authored");

  const cacheDir = skillTree("cache-dir", { ...authored, "scripts/__pycache__/cache.json": "{}" });
  assert.equal(skillContentIdentical(cacheDir, catalog), true, "a __pycache__ directory is bytecode whatever it holds");
  const notCache = skillTree("not-cache", { ...authored, "scripts/cache/cache.json": "{}" });
  assert.equal(skillContentIdentical(notCache, catalog), false, "an ordinary directory with the same file is authored content");

  assert.equal(skillContentIdentical(join(scratch, "does-not-exist"), catalog), false, "a missing side is never identical");
});

test("a mode difference names both modes, a size difference says content differs", () => {
  const a = skillTree("mode-a", { "run.sh": "#!/bin/sh\n" });
  const b = skillTree("mode-b", { "run.sh": "#!/bin/sh\n" });
  chmodSync(join(a, "run.sh"), 0o644);
  chmodSync(join(b, "run.sh"), 0o755);
  assert.equal(treeContainmentGap(a, b), "run.sh mode differs (0644 before, 0755 after)");
  assert.equal(treeContainmentGap(b, a), "run.sh mode differs (0755 before, 0644 after)");
  assert.equal(treesIdentical(a, b), false);
  const c = skillTree("mode-c", { "run.sh": "#!/bin/sh\necho more\n" });
  chmodSync(join(c, "run.sh"), 0o644);
  assert.equal(treeContainmentGap(a, c), "run.sh content differs");
});

// ---------------------------------------------------------------------------
// skill-roots: what the planner says about a leftover quarantine
// ---------------------------------------------------------------------------

const { planSkillRoots, applySkillRoots, SKILL_ROOTS_QUARANTINE } = sources;

function plainRepo(tag, { git = true } = {}) {
  const project = dir(tag);
  const env = hermeticEnv({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: scratch });
  const run = (...args) => {
    const result = spawnSync("git", args, { cwd: project, env, encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout;
  };
  if (git) run("init", "-q");
  return { project, git: run, quarantine: join(project, ".agents", SKILL_ROOTS_QUARANTINE), alias: (name = ".claude") => join(project, name, "skills") };
}

function blocksOf(plan) {
  assert.equal(plan.clean, false);
  assert.deepEqual(plan.operations, [], "a leftover quarantine blocks every operation");
  return plan.blocks;
}

test("a leftover quarantine blocks the plan and the reason says what state the earlier run left", async () => {
  const repo = plainRepo("quarantine");
  put(join(repo.alias(".claude"), "a", "SKILL.md"), SKILL_MD);
  const run = (name, files) => {
    for (const [file, content] of Object.entries(files)) put(join(repo.quarantine, name, file), content);
    mkdirSync(join(repo.quarantine, name), { recursive: true });
  };

  // Empty quarantine directory: nothing to restore, remove it.
  mkdirSync(repo.quarantine, { recursive: true });
  const emptyBlocks = blocksOf(await planSkillRoots(repo.project));
  assert.equal(emptyBlocks.length, 1);
  assert.match(emptyBlocks[0], /\.agents\/\.pjangler-quarantine is an empty leftover of an earlier conversion; remove it: rmdir '[^']+\.pjangler-quarantine'/);

  // Every run directory is judged on its own progress.log.
  run("100-committed", { "progress.log": "mkdir\nrename\ncommitted\n", "restore.sh": "#!/bin/sh\n" });
  run("200-rolled-back", { "progress.log": "mkdir\nundone 0\nrolled-back\n", "restore.sh": "#!/bin/sh\n" });
  run("300-no-journal", {});
  run("400-interrupted", { "progress.log": "mkdir\nrename\n", "restore.sh": "#!/bin/sh\n", "journal.json": "[]" });
  run("500-log-without-restore", { "progress.log": "mkdir\n" });
  rmSync(join(repo.quarantine, "400-interrupted", "items"), { recursive: true, force: true });
  const found = blocksOf(await planSkillRoots(repo.project));
  assert.equal(found.length, 5, "one reason per leftover run, in run-name order");
  const [committed, rolledBack, noJournal, interrupted, noRestore] = found;
  assert.match(committed, /^an earlier conversion completed and was verified, but its quarantine of proven duplicates remains at \.agents\/\.pjangler-quarantine\/100-committed; remove it: rm -rf '/);
  assert.match(rolledBack, /^an earlier conversion was rolled back, but \.agents\/\.pjangler-quarantine\/200-rolled-back\/items still holds entries nothing planned to put there; inspect them, then remove '/);
  assert.match(noJournal, /^an interrupted conversion left \.agents\/\.pjangler-quarantine\/300-no-journal before its first step \(no journal\), so nothing was changed; remove it: rm -rf '/);
  assert.match(interrupted, /^an interrupted CLI skills-root conversion left \.agents\/\.pjangler-quarantine\/400-interrupted; restore the repository exactly with: sh '[^']+400-interrupted\/restore\.sh' /);
  assert.match(noRestore, /^an interrupted conversion left \.agents\/\.pjangler-quarantine\/500-log-without-restore before its first step/);
  // The alias plans carry the same reasons, so no per-alias path can proceed.
  const plan = await planSkillRoots(repo.project);
  assert.ok(plan.aliases.length > 0);
  for (const alias of plan.aliases) assert.deepEqual(alias.blocks, plan.blocks);
  // And apply refuses without touching the alias copy it would have moved.
  const applied = await applySkillRoots(repo.project, { dryRun: false });
  assert.equal(applied.ok, false);
  assert.equal(readFileSync(join(repo.alias(".claude"), "a", "SKILL.md"), "utf8"), SKILL_MD);
});

test("a quarantine that cannot be listed is reported as unreadable, not as empty", { skip: process.getuid?.() === 0 && "root reads every directory" }, async () => {
  const repo = plainRepo("quarantine-unreadable");
  mkdirSync(repo.quarantine, { recursive: true });
  chmodSync(repo.quarantine, 0o000);
  try {
    const blocks = blocksOf(await planSkillRoots(repo.project));
    assert.equal(blocks.length, 1);
    assert.match(blocks[0], /^\.agents\/\.pjangler-quarantine exists but cannot be read; inspect it before converting any CLI skills root$/);
  } finally { chmodSync(repo.quarantine, 0o755); }
});

test("a repository that does not resolve, or whose .agents is a link, plans nothing and says why", async () => {
  const missing = join(scratch, "no-such-repo");
  const plan = await planSkillRoots(missing);
  assert.equal(plan.rootState, "unsafe");
  assert.equal(plan.clean, false);
  assert.deepEqual(plan.operations, []);
  assert.deepEqual(plan.blocks, [`${missing} does not resolve; refusing to plan any CLI skills root`]);
  assert.ok(plan.aliases.every((alias) => alias.state === "unsupported" && alias.blocks[0] === plan.blocks[0]));

  const repo = plainRepo("agents-link");
  mkdirSync(join(repo.project, "elsewhere"), { recursive: true });
  symlinkSync("elsewhere", join(repo.project, ".agents"));
  put(join(repo.alias(".claude"), "a", "SKILL.md"), SKILL_MD);
  const linked = await planSkillRoots(repo.project);
  assert.equal(linked.rootState, "unsafe");
  assert.match(linked.blocks[0], /^\.agents is a symlink \(to elsewhere\); the activation root must be a real \.agents\/skills directory/);
  const applied = await applySkillRoots(repo.project, { dryRun: false });
  assert.equal(applied.ok, false);
  assert.equal(existsSync(join(repo.project, "elsewhere", "skills")), false, "nothing is created through the link");
});

// ---------------------------------------------------------------------------
// rules: the pjangler install a script comes from
// ---------------------------------------------------------------------------

const miseCheck = sources.createMiseChecks().find((check) => check.id === "mise.config-root");

function miseRepo(tag, pjanglerRoot) {
  const repo = dir(tag);
  put(join(repo, "mise.toml"), '[env]\n_.path = [".mise/scripts"]\n');
  return { repo, ctx: { repoRoot: repo, targetDir: repo, homeDir: dir(`${tag}-home`), pjanglerRoot, dryRun: false, force: false } };
}

test("mise.config-root falls back to pjangler's own .mise/scripts copy when the CommonProject template is not checked out", async () => {
  const install = dir("install-fallback");
  put(join(install, ".mise", "scripts", "link-agentfiles.sh"), "#!/bin/sh\n# the shipped copy\n");
  const { repo, ctx } = miseRepo("fallback", install);
  const result = await miseCheck.migrate(ctx, await miseCheck.audit(ctx));
  assert.notEqual(result.status, "blocked", result.summary);
  const script = join(repo, ".mise", "scripts", "link-agentfiles.sh");
  assert.equal(readFileSync(script, "utf8"), "#!/bin/sh\n# the shipped copy\n");
  assert.equal(lstatSync(script).mode & 0o111, 0o111, "the script is installed executable");
  assert.ok(result.changedFiles.includes(script));
});

test("mise.config-root blocks, and writes nothing for the script, when the pjangler install carries no link-agentfiles.sh", async () => {
  const { repo, ctx } = miseRepo("broken-install", dir("install-empty"));
  const result = await miseCheck.migrate(ctx, await miseCheck.audit(ctx));
  assert.equal(result.status, "blocked");
  assert.match(result.summary, /^pjangler install is missing \.mise\/scripts\/link-agentfiles\.sh — update @delorenj\/pjangler \(broken package\)$/);
  assert.equal(existsSync(join(repo, ".mise", "scripts", "link-agentfiles.sh")), false);
});

test("a hook that dispatches a retired skills task is removed, and a compound skill command is left for the operator with its command spelled out", async () => {
  const long = `sync-skills.py --scope project && echo ${"x".repeat(120)}`;
  const { repo, ctx } = miseRepo("skill-hooks", root);
  put(join(repo, "mise.toml"), [
    "[env]", '_.path = [".mise/scripts"]', "",
    "[[hooks.enter]]", 'task = "skills-sync"', "",
    "[[hooks.leave]]", 'task = "echo-keep"', "",
    "[[hooks.enter]]", `run = ${JSON.stringify(long)}`, "",
  ].join("\n"));
  const audit = await miseCheck.audit(ctx);
  assert.equal(audit.status, "fail");
  const shown = `${long.slice(0, 87)}...`;
  const manualLine = `hooks.enter runs \`${shown}\`: it runs a retired skill writer or skill sync inside a larger command; migrate never splits a command, so remove that part by hand`;
  assert.ok(audit.details.includes(manualLine), audit.details.join("\n"));

  const result = await miseCheck.migrate(ctx, audit);
  assert.equal(result.status, "partial");
  assert.ok(result.details.includes(manualLine), "migrate reports the same line the audit did");
  const written = readFileSync(join(repo, "mise.toml"), "utf8");
  assert.doesNotMatch(written, /skills[:-]sync/, "the hook dispatching a retired skills task is gone, under either spelling");
  assert.match(written, /task = "echo-keep"/, "a task hook nobody owns stays");
  assert.ok(written.includes(JSON.stringify(long)), "the compound command is never split or rewritten");
});

// ---------------------------------------------------------------------------
// skills: what a colliding entry in .agents/skills means
// ---------------------------------------------------------------------------

const { classifyRootCollision } = sources;

function bmadManifest(project, names) {
  put(join(project, "_bmad", "_config", "skill-manifest.csv"),
    `canonicalId,name,description,module,path\n${names.map((id) => `"${id}","${id}","fixture","core","_bmad/core/${id}/SKILL.md"`).join("\n")}\n`);
}

test("classifyRootCollision: the BMAD installer's copy satisfies the selection; any other real entry is never touched", async () => {
  const f = await skillFixture(sources, { tag: "collide-real" });
  try {
    const alpha = join(f.R, "alpha");
    put(join(alpha, "SKILL.md"), skillText("alpha", "installer copy\n"));
    // alpha is selected explicitly by the project here: even the installer's copy is then a conflict.
    bmadManifest(f.project, ["alpha"]);
    const explicit = await classifyRootCollision(f.ctx, alpha);
    assert.equal(explicit.action, "block");
    assert.match(explicit.detail, /is the bmad-method installer's copy of alpha, which this project also selects explicitly; drop one of them$/);
    rmSync(join(f.project, "_bmad"), { recursive: true, force: true });
    // Inherited from the global selection (as the real bmad pack is), it is the installer's to keep.
    put(join(f.home, ".agents", "skills.json"), '{"skills":["alpha"]}\n');
    put(join(f.project, ".agents", "skills.json"), '{"inherit_global":true,"skills":[]}\n');
    const unlisted = await classifyRootCollision(f.ctx, alpha);
    assert.equal(unlisted.action, "block");
    assert.match(unlisted.detail, /^\.agents\/skills\/alpha is a real directory that collides with the selected catalog skill alpha; move or rename it, pjangler never removes real content$/);

    bmadManifest(f.project, ["alpha"]);
    const listed = await classifyRootCollision(f.ctx, alpha);
    assert.equal(listed.action, "exclude");
    assert.equal(listed.detail, ".agents/skills/alpha is the bmad-method installer's copy of alpha; the project selection excludes the inherited alpha");

    put(join(f.R, "beta"), "a plain file\n");
    const file = await classifyRootCollision(f.ctx, join(f.R, "beta"));
    assert.equal(file.action, "block");
    assert.match(file.detail, /^\.agents\/skills\/beta is a real entry that collides with the selected catalog skill beta/);

    assert.equal((await classifyRootCollision(f.ctx, join(f.R, "ghost"))).detail, ".agents/skills/ghost disappeared while resolving a root collision");
  } finally { f.close(); }
});

test("classifyRootCollision: a link into the repo is a local override unless it is the catalog skill itself", async () => {
  const f = await skillFixture(sources, { tag: "collide-link" });
  try {
    mkdirSync(f.R, { recursive: true });
    const catalogAlpha = join(f.catalog, "all-skills", "alpha");
    const twin = join(f.project, "skills-src", "alpha");
    for (const file of ["SKILL.md"]) put(join(twin, file), readFileSync(join(catalogAlpha, file), "utf8"));
    put(join(twin, ".source.yaml"), "origin: vendored\n");
    symlinkSync("../../skills-src/alpha", join(f.R, "alpha"));
    const same = await classifyRootCollision(f.ctx, join(f.R, "alpha"));
    assert.equal(same.action, "unlink");
    assert.match(same.detail, /^replaced link \.agents\/skills\/alpha -> \.\.\/\.\.\/skills-src\/alpha: its repo-owned content is identical to the catalog skill$/);

    put(join(twin, "SKILL.md"), skillText("alpha", "locally edited\n"));
    const edited = await classifyRootCollision(f.ctx, join(f.R, "alpha"));
    assert.equal(edited.action, "block");
    assert.match(edited.detail, /^repo-owned skill alpha shadows a selected catalog skill \(\.agents\/skills\/alpha -> \.\.\/\.\.\/skills-src\/alpha\); rename it or make it identical to the catalog copy$/);

    symlinkSync("../../skills-src/missing", join(f.R, "beta"));
    const dangling = await classifyRootCollision(f.ctx, join(f.R, "beta"));
    assert.equal(dangling.action, "unlink");
    assert.match(dangling.detail, /\(dangling\)$/);

    symlinkSync(catalogAlpha, join(f.R, "gamma"));
    const foreign = await classifyRootCollision(f.ctx, join(f.R, "gamma"));
    assert.equal(foreign.action, "unlink");
    assert.equal(foreign.detail, `replaced legacy link .agents/skills/gamma -> ${catalogAlpha}`);
  } finally { f.close(); }
});

// ---------------------------------------------------------------------------
// skills: dropping the legacy registry field
// ---------------------------------------------------------------------------

const { dropLegacyRegistryField } = sources;

test("dropLegacyRegistryField drops the field only when the project still resolves without it, and a dry run writes nothing", async () => {
  const f = await skillFixture(sources, { tag: "registry-drop" });
  try {
    const manifest = join(f.project, ".agents", "skills.json");
    const original = `${JSON.stringify({ $schema: "s", registry: "https://example.invalid/skillex.git", inherit_global: false, skills: ["alpha", "beta"] }, null, 2)}\n`;
    put(manifest, original);

    const planned = await dropLegacyRegistryField({ ...f.ctx, dryRun: true });
    assert.equal(planned.pending, true);
    assert.deepEqual(planned.changedFiles, [manifest]);
    assert.match(planned.details[0], /^would drop the legacy registry field \("https:\/\/example\.invalid\/skillex\.git"\) from /);
    assert.equal(readFileSync(manifest, "utf8"), original, "a dry run writes nothing");

    const applied = await dropLegacyRegistryField(f.ctx);
    assert.equal(applied.blocked, undefined, JSON.stringify(applied));
    assert.deepEqual(applied.changedFiles, [manifest]);
    const written = JSON.parse(readFileSync(manifest, "utf8"));
    assert.deepEqual(Object.keys(written), ["$schema", "inherit_global", "skills"], "every other key survives, in order");
    assert.deepEqual(await dropLegacyRegistryField(f.ctx), { changedFiles: [], details: [] }, "with the field gone there is nothing left to drop");

    // A selection the catalog checkout cannot resolve keeps the field: dropping it would strand the project.
    put(manifest, `${JSON.stringify({ registry: "https://example.invalid/skillex.git", inherit_global: false, skills: ["alpha", "only-in-the-cache-clone"] }, null, 2)}\n`);
    const before = readFileSync(manifest, "utf8");
    const kept = await dropLegacyRegistryField(f.ctx);
    assert.match(kept.blocked, /^kept the legacy registry field \("https:\/\/example\.invalid\/skillex\.git"\): without it the project does not resolve from the catalog checkout \(.*only-in-the-cache-clone/);
    assert.deepEqual(kept.changedFiles, []);
    assert.equal(readFileSync(manifest, "utf8"), before);
  } finally { f.close(); }
});

// ---------------------------------------------------------------------------
// skill-roots: apply, failure and rollback
// ---------------------------------------------------------------------------

function snapshot(project) {
  const walk = (path) => readdirSync(path).sort().filter((name) => !(path === project && name === ".git")).map((name) => {
    const full = join(path, name);
    const stat = lstatSync(full);
    return [name, stat.mode, stat.isSymbolicLink() ? `-> ${readlinkSync(full)}` : stat.isDirectory() ? walk(full) : readFileSync(full, "utf8")];
  });
  return walk(project);
}
const notRoot = process.getuid?.() === 0 ? "root ignores directory permissions" : false;

test("apply that cannot create its quarantine reports why and leaves the repository exactly as it was", { skip: notRoot }, async () => {
  const repo = plainRepo("apply-no-quarantine");
  put(join(repo.alias(".claude"), "a", "SKILL.md"), SKILL_MD);
  mkdirSync(join(repo.project, ".agents"), { recursive: true });
  chmodSync(join(repo.project, ".agents"), 0o555);
  try {
    const before = snapshot(repo.project);
    const result = await applySkillRoots(repo.project, { dryRun: false, aliases: [".claude/skills"] });
    assert.equal(result.ok, false);
    assert.deepEqual(result.changedFiles, []);
    assert.match(result.blocks.join("\n"), /could not create the quarantine .*\.agents\/\.pjangler-quarantine: EACCES/);
    assert.deepEqual(snapshot(repo.project), before);
  } finally { chmodSync(join(repo.project, ".agents"), 0o755); }
});

test("a step that fails part way is undone in reverse order, whatever kind of step it was", { skip: notRoot }, async () => {
  const repo = plainRepo("apply-rollback");
  // a, b move into .agents/skills; the read-only b cannot be renamed (its ".." must change), after a already moved.
  put(join(repo.alias(".claude"), "a", "SKILL.md"), SKILL_MD);
  put(join(repo.alias(".claude"), "b", "SKILL.md"), SKILL_MD.replace("alpha", "bravo"));
  chmodSync(join(repo.alias(".claude"), "b"), 0o555);
  try {
    const before = snapshot(repo.project);
    const result = await applySkillRoots(repo.project, { dryRun: false, aliases: [".claude/skills"] });
    assert.equal(result.ok, false);
    assert.match(result.blocks.join("\n"), /^rolled back: step \d+ \(rename .*\/b -> .*\) failed: /m);
    assert.deepEqual(snapshot(repo.project), before, "the earlier moves and the created directories are all undone");
    assert.equal(existsSync(join(repo.project, ".agents")), false, "even the .agents directory the plan created");
  } finally { chmodSync(join(repo.alias(".claude"), "b"), 0o755); }
});

test("a post-apply mismatch reverses a converted alias, its link and its moved entries, and names the mismatch", async () => {
  const repo = plainRepo("apply-mismatch");
  put(join(repo.alias(".claude"), "a", "run.sh"), "#!/bin/sh\n");
  chmodSync(join(repo.alias(".claude"), "a", "run.sh"), 0o644);
  put(join(repo.alias(".codex"), "a", "run.sh"), "#!/bin/sh\n");
  chmodSync(join(repo.alias(".codex"), "a", "run.sh"), 0o644);
  const before = snapshot(repo.project);
  const result = await applySkillRoots(repo.project, { dryRun: false, aliases: [".claude/skills", ".codex/skills"],
    hooks: { beforeVerify: () => chmodSync(join(repo.project, ".agents", "skills", "a", "run.sh"), 0o755) } });
  assert.equal(result.ok, false);
  assert.match(result.blocks.join("\n"), /\.claude\/skills\/a.*run\.sh.*mode/);
  chmodSync(join(repo.alias(".claude"), "a", "run.sh"), 0o644);
  assert.deepEqual(snapshot(repo.project), before, "links, parked duplicates and moved entries are all back");
  assert.equal(lstatSync(repo.alias(".claude")).isDirectory(), true, "the alias is a real directory again, not a link");
});

for (const [style, replace] of [
  // A concurrent writer replaces the link this run created with a real directory, or with a different link.
  ["a real directory", (link) => { rmSync(link, { recursive: true, force: true }); mkdirSync(link, { recursive: true }); }],
  ["a different link", (link) => { rmSync(link, { recursive: true, force: true }); symlinkSync("../elsewhere", link); }],
]) {
  test(`when an undo itself cannot run (the created link became ${style}), the result names the step and the exact restore command`, { skip: notRoot }, async () => {
    const repo = plainRepo(`apply-rollback-stuck-${style.replace(/\W+/g, "-")}`);
    put(join(repo.alias(".claude"), "a", "SKILL.md"), SKILL_MD);
    const result = await applySkillRoots(repo.project, { dryRun: false, aliases: [".claude/skills"],
      // Verification no longer finds the alias resolving to .agents/skills, so the rollback starts; undoing
      // the link step then refuses to unlink something this run did not create.
      hooks: { beforeVerify: () => replace(repo.alias(".claude")) } });
    assert.equal(result.ok, false);
    const text = result.blocks.join("\n");
    assert.match(text, /rollback stopped at step \d+ \(.*is not the link this run created\): finish it exactly with: sh '[^']+restore\.sh'/);
    const restore = text.match(/sh '([^']+restore\.sh)'/)[1];
    assert.equal(existsSync(restore), true, "the named restore script exists");
    assert.ok(lstatSync(repo.alias(".claude")), "the replaced entry is left for the operator, not removed");
  });
}

// ---------------------------------------------------------------------------
// skills: handing a selected skill to the BMAD installer
// ---------------------------------------------------------------------------

const { handOffInstallerSkills } = sources;

/** A project that inherits `alpha` from the global selection while bmad-method installed its own alpha. */
async function installerFixture(tag) {
  const f = await skillFixture(sources, { tag });
  put(join(f.home, ".agents", "skills.json"), '{"skills":["alpha"]}\n');
  put(join(f.project, ".agents", "skills.json"), '{"inherit_global":true,"skills":[]}\n');
  put(join(f.R, "alpha", "SKILL.md"), skillText("alpha", "installer copy\n"));
  bmadManifest(f.project, ["alpha"]);
  return { ...f, manifest: () => readFileSync(join(f.project, ".agents", "skills.json"), "utf8") };
}

test("handOffInstallerSkills excludes the inherited skill, previews without writing, and is idempotent", async () => {
  const f = await installerFixture("handoff");
  try {
    const before = f.manifest();
    const preview = await handOffInstallerSkills({ ...f.ctx, dryRun: true });
    assert.deepEqual(preview.excluded, ["alpha"]);
    assert.equal(preview.skipped, undefined);
    assert.equal(f.manifest(), before, "a dry run writes nothing");

    const applied = await handOffInstallerSkills(f.ctx);
    assert.deepEqual(applied.excluded, ["alpha"]);
    assert.deepEqual(JSON.parse(f.manifest()).exclude, ["alpha"]);
    const again = await handOffInstallerSkills(f.ctx);
    assert.deepEqual([again.excluded, again.restored, again.changedFiles], [[], [], []], "nothing left to hand off");

    // The installer stops providing alpha: the exclusion pjangler wrote is withdrawn, an operator's would stay.
    rmSync(join(f.project, "_bmad"), { recursive: true, force: true });
    rmSync(join(f.R, "alpha"), { recursive: true, force: true });
    const withdrawn = await handOffInstallerSkills(f.ctx);
    assert.deepEqual(withdrawn.restored, ["alpha"]);
    assert.equal("exclude" in JSON.parse(f.manifest()), false);
  } finally { f.close(); }
});

test("handOffInstallerSkills explains why it did nothing instead of rewriting a manifest it cannot honour", async () => {
  const f = await installerFixture("handoff-skip");
  try {
    const manifest = join(f.project, ".agents", "skills.json");
    put(manifest, '{"inherit_global":true,"skills":[],"set":"everything"}\n');
    const setBefore = f.manifest();
    const set = await handOffInstallerSkills(f.ctx);
    assert.equal(set.skipped, "a set replaces the project skills root, so installer-provided skills cannot be excluded beside it");
    assert.deepEqual([set.excluded, set.changedFiles], [[], []]);
    assert.equal(f.manifest(), setBefore);

    rmSync(manifest);
    const absent = await handOffInstallerSkills(f.ctx);
    assert.deepEqual([absent.excluded, absent.restored, absent.released, absent.changedFiles, absent.skipped], [[], [], [], [], undefined], "no project manifest: nothing to hand off, and nothing to explain");
    assert.equal(existsSync(manifest), false, "and none is created");

    put(manifest, "{ this is not json");
    const broken = await handOffInstallerSkills(f.ctx);
    assert.match(broken.skipped, /^the project skills manifest is invalid \(/);
    assert.deepEqual([broken.excluded, broken.changedFiles], [[], []]);
    assert.equal(readFileSync(manifest, "utf8"), "{ this is not json", "an unreadable manifest is skillex's finding to report, never rewritten here");
  } finally { f.close(); }
});

// ---------------------------------------------------------------------------
// skill-roots: links that point into a CLI skills root being converted
// ---------------------------------------------------------------------------

test("a link spelled through its own CLI skills root is recreated with the text that works from .agents/skills", async () => {
  const repo = plainRepo("plan-recreate");
  put(join(repo.alias(".claude"), "y", "SKILL.md"), SKILL_MD);
  symlinkSync("../skills/y", join(repo.alias(".claude"), "x"));
  const plan = await planSkillRoots(repo.project, { aliases: [".claude/skills"] });
  assert.deepEqual(plan.blocks, []);
  const kinds = Object.fromEntries(plan.operations.filter((operation) => operation.kind !== "create-root" && operation.kind !== "convert-alias").map((operation) => [operation.path.split("/").pop(), operation]));
  assert.equal(kinds.y.kind, "move-entry");
  assert.equal(kinds.x.kind, "recreate-link");
  assert.equal(kinds.x.target, "y", "../skills/y named the alias directory; from .agents/skills the sibling is plain y");
  assert.match(kinds.x.detail, /^recreate link \.claude\/skills\/x -> \.\.\/skills\/y as \.agents\/skills\/x -> y$/);

  const applied = await applySkillRoots(repo.project, { dryRun: false, aliases: [".claude/skills"] });
  assert.equal(applied.ok, true, JSON.stringify(applied.blocks));
  const moved = join(repo.project, ".agents", "skills", "x");
  assert.equal(readlinkSync(moved), "y");
  assert.equal(readFileSync(join(moved, "SKILL.md"), "utf8"), SKILL_MD, "the recreated link resolves to the moved skill");
});

test("a link that resolves into another CLI skills root being converted is never a duplicate of the counterpart", async () => {
  const repo = plainRepo("plan-hazard");
  put(join(repo.alias(".codex"), "y", "SKILL.md"), SKILL_MD);
  mkdirSync(repo.alias(".claude"), { recursive: true });
  symlinkSync("../../.codex/skills/y", join(repo.alias(".claude"), "x"));
  put(join(repo.project, ".agents", "skills", "x", "SKILL.md"), SKILL_MD);
  const before = snapshot(repo.project);
  const plan = await planSkillRoots(repo.project, { aliases: [".claude/skills", ".codex/skills"] });
  const claude = plan.aliases.find((alias) => alias.alias === ".claude/skills");
  assert.match(claude.blocks.join("\n"), /^\.claude\/skills\/x -> \.\.\/\.\.\/\.codex\/skills\/y resolves into \.codex\/skills\/y, a CLI skills root being converted; it is not an independent copy$/m);
  assert.deepEqual(snapshot(repo.project), before, "planning never writes");
});

test("tracked skills convert only when BMAD's own file manifest attests every tracked file, and are then untracked", async () => {
  const repo = plainRepo("plan-tracked");
  const attested = { "bmad-attested/SKILL.md": SKILL_MD, "bmad-attested/data/table.csv": "a,b\n" };
  for (const [rel, content] of Object.entries(attested)) put(join(repo.alias(".claude"), rel), content);
  const rows = Object.entries(attested).map(([rel, content]) => {
    const [id, ...rest] = rel.split("/");
    return `"file","${rest.join("/")}","core","core/${id}/${rest.join("/")}","${createHash("sha256").update(content).digest("hex")}"`;
  });
  put(join(repo.project, "_bmad", "_config", "files-manifest.csv"), `type,name,module,path,hash\n${rows.join("\n")}\n`);
  put(join(repo.project, "_bmad", "_config", "skill-manifest.csv"), 'canonicalId,name,description,module,path\n"bmad-attested","bmad-attested","fixture","core","_bmad/core/bmad-attested/SKILL.md"\n');
  put(join(repo.alias(".claude"), "hand-authored", "SKILL.md"), SKILL_MD.replace("alpha", "hand"));
  repo.git("add", "-f", ".claude/skills", "_bmad");

  const blocked = await planSkillRoots(repo.project, { aliases: [".claude/skills"] });
  assert.equal(blocked.clean, false);
  assert.match(blocked.blocks.join("\n"), /^\.claude\/skills\/hand-authored is tracked in git and not attested BMAD installer output: \.claude\/skills\/hand-authored\/SKILL\.md is outside the BMAD generated inventory/m);
  assert.deepEqual(blocked.operations, [], "one unattested tracked skill blocks the whole root");

  repo.git("rm", "-r", "-q", "--cached", ".claude/skills/hand-authored");
  rmSync(join(repo.alias(".claude"), "hand-authored"), { recursive: true });
  const converted = await applySkillRoots(repo.project, { dryRun: false, aliases: [".claude/skills"] });
  assert.equal(converted.ok, true, JSON.stringify(converted.blocks));
  assert.match(converted.details.join("\n"), /untrack 2 paths under \.claude\/skills/);
  assert.equal(repo.git("ls-files", "--", ".claude"), "", "generated output no longer tracked");
  assert.equal(readFileSync(join(repo.project, ".agents", "skills", "bmad-attested", "data", "table.csv"), "utf8"), "a,b\n");
});

// ---------------------------------------------------------------------------
// rules: a Copier answers file that Copier itself could not read
// ---------------------------------------------------------------------------

test("provenance.copier names the first line of the YAML error for an answers file Copier cannot read", async () => {
  const check = sources.createProjectChecks().find((candidate) => candidate.id === "provenance.copier");
  assert.ok(check, "the provenance rule is part of the project checks");
  const repo = dir("copier-invalid");
  // The old migrate wrote descriptions unquoted: `Flume: the workforce` made a nested mapping where a scalar was meant.
  put(join(repo, ".copier-answers.yml"), "# Changes here will be overwritten by Copier; NEVER EDIT MANUALLY\n_src_path: gh:example/template\nproject_description: Flume: the workforce\n");
  const ctx = { repoRoot: repo, targetDir: repo, homeDir: dir("copier-home"), pjanglerRoot: root, dryRun: false, force: false };
  const audit = await check.audit(ctx);
  assert.equal(audit.status, "fail");
  const line = audit.details.find((detail) => detail.startsWith(".copier-answers.yml is not valid YAML ("));
  assert.ok(line, audit.details.join("\n"));
  assert.doesNotMatch(line, /\n/, "only the first line of the parser's multi-line message is reported");
  assert.match(line, /\)$/);
  assert.match(line, /\(Nested mappings are not allowed in compact mappings at line 3, column \d+:\)$/, "the message names the parser's own first line, not the Error class or its follow-up lines");

  put(join(repo, ".copier-answers.yml"), "- just\n- a list\n");
  assert.ok((await check.audit(ctx)).details.includes(".copier-answers.yml is not a YAML mapping"));
});

// ---------------------------------------------------------------------------
// skills: the restore journal of an interrupted sync
// ---------------------------------------------------------------------------

const { synchronizeProjectSkills } = sources;

/** The journal a sync killed mid-run leaves in host state, keyed by the resolved repo root. */
function writeJournal(f, owner, links) {
  const key = createHash("sha256").update(realpathSync(f.project)).digest("hex");
  // skillFixture points XDG_STATE_HOME at <base>/state for the run; build the path from the fixture, not the env.
  const path = join(f.base, "state", "pjangler", "skill-root-restore", `${key}.json`);
  put(path, `${JSON.stringify({ project: realpathSync(f.project), owner, links }, null, 2)}\n`);
  return path;
}

test("a journal owned by a pjangler run that is still alive is left alone; one whose owner is gone is replayed", async () => {
  const f = await skillFixture(sources, { tag: "journal" });
  const alive = spawn("sleep", ["60"], { env: hermeticEnv(), stdio: "ignore" });
  try {
    const link = join(f.project, ".agents", "skills", "legacy");
    const journal = writeJournal(f, alive.pid, [{ path: ".agents/skills/legacy", text: "../../elsewhere/legacy" }]);
    const before = readFileSync(journal, "utf8");

    const refused = await synchronizeProjectSkills(f.ctx);
    assert.equal(refused.ok, false);
    assert.ok(refused.details.some((line) => line === `another pjangler run (pid ${alive.pid}) is replacing skill-root links in this repo; its restore journal is left alone. Wait for it to finish, then run again.`), refused.details.join("\n"));
    assert.equal(lstatSync(link, { throwIfNoEntry: false }), undefined, "nothing was restored under the live run");
    assert.equal(readFileSync(journal, "utf8"), before, "and its journal is untouched");

    // The same journal, owned by a process that has exited, is an interrupted run: replay it.
    const gone = spawnSync(process.execPath, ["-e", ""], { env: hermeticEnv() });
    writeJournal(f, gone.pid, [{ path: ".agents/skills/legacy", text: "../../elsewhere/legacy" }, { path: "../outside", text: "x" }]);
    const replayed = await synchronizeProjectSkills(f.ctx);
    const text = replayed.details.join("\n");
    assert.match(text, /^restored legacy link \.agents\/skills\/legacy -> \.\.\/\.\.\/elsewhere\/legacy: an earlier pjangler run was interrupted after it was replaced/m);
    assert.match(text, /^ignored 1 skill-root restore journal entry that did not name a link directly under \.agents\/skills$/m);
    assert.equal(readlinkSync(link), "../../elsewhere/legacy");
    assert.equal(existsSync(journal), false, "a replayed journal is cleared");
  } finally { alive.kill(); f.close(); }
});
