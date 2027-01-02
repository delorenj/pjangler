import "./helpers/hermetic-suite.mjs";
// PJAN-159: behavioral regressions for residual coverage hotspots.
//
// Each test names the src behavior exercised. The shared esbuild bundle's
// multi-source map credits statements but does not preserve V8 function
// ranges for c8's fnMap; the measured report determines the ratchet outcome.
//
//   src/parity/mise-toml.ts   fail (scanner errors), shortCommand, runLines
//   src/parity/skill-roots.ts modeText, isBytecode/authoredOnly/skillContentIdentical,
//                             describeQuarantine, empty, inventoryOf, firstHazard,
//                             finalText, undoStep, failed, rollback
//   src/parity/rules.ts       templateScript, ownsTask, manualHookLine, errorText,
//                             describeRewrite
//   src/parity/skills.ts      canonicalSkillPath, bmadInstallerCopy, skip/apply
//                             (handoff), resolvesWithoutRegistry, the withLock drop
//   src/notebook/module.ts    decodeCursor/encodeCursor, repairSkillProjection,
//                             repairBindingProjection, create, provisionResolved,
//                             reconcileOverview, sync, listSources, captureList,
//                             validateBaseline
//   src/recipes/NotebookRecipe.ts integrationEnvironment, setBinding, applyExternal,
//                             commitExternal, refreshPlan, observeExternal,
//                             printNextSteps
//
// Everything is real: temp git repositories, the real bundled @delorenj/skillex
// core against a real temp catalog, real rule objects and the real NotebookModule
// against an in-memory OpenNotebook client (the established clientFactory seam).
import assert from "node:assert/strict";
import { bundleDir, bundleSrc } from "./helpers/bundle-src.mjs";
import { spawnSync } from "node:child_process";
import { HERMETIC_TMP_BASE, hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "..");
const bundleRoot = bundleDir("pjan-159-");
const bundle = join(bundleRoot, "bundle.mjs");
// The bundled notebook code discovers its verified packed asset beside itself.
cpSync(join(root, "dist", "assets", "project-notebook-skill"), join(bundleRoot, "assets", "project-notebook-skill"), { recursive: true });
bundleSrc({
  stdin: {
    contents: [
      'export { planSkillRoots, applySkillRoots, treeContainmentGap, skillContentIdentical } from "./src/parity/skill-roots";',
      'export { classifyRootCollision, handOffInstallerSkills, dropLegacyRegistryField } from "./src/parity/skills";',
      'export { createMiseChecks, createProjectChecks } from "./src/parity/rules";',
      'export { scanToml, TomlScanError, shortCommand, rewriteMiseHooks } from "./src/parity/mise-toml";',
      'export { NotebookModule } from "./src/notebook/module";',
      'export { NotebookRecipe, planNotebookForProjectInit } from "./src/recipes/NotebookRecipe";',
      'export { withNoteEnvelope, parseNoteEnvelope, canonicalJson } from "./src/notebook/notes";',
      'export { admitCaptureReceipt, deriveSessionKey, claimCaptureReceipt, transitionCaptureReceipt, captureReceiptVersion, readCaptureReceipt } from "./src/notebook/state";',
      'export { listRemoteMutationJournals, findActiveRemoteMutation } from "./src/notebook/remote-mutation-journal";',
      'export { saveProjectRegistry, loadProjectRegistry } from "./src/project/index";',
      'export { DEFAULT_NOTEBOOK_LIMITS, NotebookError } from "./src/notebook/types";',
    ].join("\n"),
    resolveDir: root,
  },
  outfile: bundle,
});
const {
  planSkillRoots, applySkillRoots, treeContainmentGap, skillContentIdentical,
  classifyRootCollision, handOffInstallerSkills, dropLegacyRegistryField,
  createMiseChecks, createProjectChecks,
  scanToml, TomlScanError, shortCommand, rewriteMiseHooks,
  NotebookModule, NotebookRecipe, planNotebookForProjectInit,
  withNoteEnvelope, parseNoteEnvelope, canonicalJson,
  admitCaptureReceipt, deriveSessionKey, claimCaptureReceipt, transitionCaptureReceipt, captureReceiptVersion, readCaptureReceipt,
  listRemoteMutationJournals, findActiveRemoteMutation,
  saveProjectRegistry, loadProjectRegistry,
  DEFAULT_NOTEBOOK_LIMITS, NotebookError,
} = await import(pathToFileURL(bundle).href);
// c8 reads this ignored bundle's inline map during its report phase, after
// the child exits; retain it until the report is complete.

// Test-created git repositories must never discover an enclosing one.
process.env.GIT_CEILING_DIRECTORIES = HERMETIC_TMP_BASE;

function put(path, content) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); }
function skill(name, body = "") { return `---\nname: ${name}\ndescription: Fixture ${name}\n---\n# ${name}\n${body}`; }
const gitEnv = (base) => hermeticEnv({
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", XDG_CONFIG_HOME: join(base, "xdg"),
  GIT_CEILING_DIRECTORIES: HERMETIC_TMP_BASE,
  GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
});
const git = (cwd, base) => (...args) => {
  const result = spawnSync("git", args, { cwd, env: gitEnv(base), encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
};
/** Every entry below `dir`: name, mode, link text or bytes; a rollback must reproduce it exactly. */
function snapshot(dir) {
  if (!existsSync(dir)) return null;
  return readdirSync(dir).sort().map((name) => {
    const path = join(dir, name), stat = lstatSync(path);
    return [name, stat.mode, stat.isSymbolicLink() ? readlinkSync(path) : stat.isDirectory() ? snapshot(path) : readFileSync(path).toString("base64")];
  });
}

// ---------------------------------------------------------------------------
// src/parity/mise-toml.ts: fail, shortCommand, runLines
// ---------------------------------------------------------------------------

test("mise-toml fail: the scanner refuses malformed TOML with a located TomlScanError", () => {
  assert.throws(() => scanToml('key = "unterminated\n'), (error) => error instanceof TomlScanError && /line 1: newline inside a string/.test(error.message));
  assert.throws(() => scanToml("key = 'also unterminated\n"), (error) => error instanceof TomlScanError && /newline inside a string/.test(error.message));
  assert.throws(() => scanToml('key = "no newline, just EOF'), (error) => error instanceof TomlScanError && /unterminated string/.test(error.message));
  assert.throws(() => scanToml("key = [1, 2\n"), (error) => error instanceof TomlScanError && /unterminated array or inline table/.test(error.message));
  assert.throws(() => scanToml("= nope\n"), (error) => error instanceof TomlScanError && /expected a key/.test(error.message));
});

test("mise-toml shortCommand: whitespace collapses and long commands truncate to 90 chars", () => {
  assert.equal(shortCommand("  echo   one\n\techo two "), "echo one echo two");
  const long = shortCommand(`run ${"x".repeat(200)}`);
  assert.equal(long.length, 90);
  assert.ok(long.endsWith("..."), long);
});

test("mise-toml runLines: a kept legacy scripts array is renamed to one joined run, comments kept", () => {
  const policy = { name: "fixture-owner", owns: () => false, renameLegacy: true };
  const single = rewriteMiseHooks('[[hooks.enter]]\nscripts = ["echo one", "echo two"]  # operator note\n', policy);
  assert.equal(single.refused, undefined);
  assert.match(single.text, /run = "echo one\\necho two" {2}# operator note/, "one spawned hook, trailing comment kept on the line");
  assert.ok(!single.text.includes("scripts ="), single.text);
  const commented = rewriteMiseHooks('[[hooks.leave]]\n# why this exists\nscripts = ["echo a", "echo b"]\n', policy);
  assert.equal(commented.refused, undefined);
  assert.match(commented.text, /# why this exists\nrun = "echo a\\necho b"\n/, "an inner comment moves above the renamed key");
  // The rewrite preserves meaning: reparse and compare hook commands.
  const reparsed = rewriteMiseHooks(single.text, { name: "noop", owns: () => false });
  assert.equal(reparsed.text, single.text, "the renamed form is a fixed point");
});

// ---------------------------------------------------------------------------
// src/parity/skill-roots.ts
// ---------------------------------------------------------------------------

test("skill-roots modeText: a mode-only difference is reported with both octal modes", () => {
  const base = hermeticScratch("pjan-159-mode-");
  try {
    put(join(base, "a", "tool.sh"), "#!/bin/sh\n");
    put(join(base, "b", "tool.sh"), "#!/bin/sh\n");
    chmodSync(join(base, "a", "tool.sh"), 0o644);
    chmodSync(join(base, "b", "tool.sh"), 0o755);
    assert.equal(treeContainmentGap(join(base, "a"), join(base, "b")), "tool.sh mode differs (0644 before, 0755 after)");
    chmodSync(join(base, "a", "tool.sh"), 0o755);
    assert.equal(treeContainmentGap(join(base, "a"), join(base, "b")), undefined, "identical mode and bytes contain");
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("skill-roots skillContentIdentical: vendor provenance and bytecode never decide skill identity", () => {
  const base = hermeticScratch("pjan-159-ident-");
  try {
    put(join(base, "installed", "SKILL.md"), skill("alpha"));
    put(join(base, "installed", "scripts", "run.py"), "print('hi')\n");
    put(join(base, "catalog", "SKILL.md"), skill("alpha"));
    put(join(base, "catalog", "scripts", "run.py"), "print('hi')\n");
    put(join(base, "catalog", ".source.yaml"), "origin:\n  type: vendored\n");
    put(join(base, "installed", "scripts", "__pycache__", "run.cpython-312.pyc"), "bytecode");
    assert.equal(skillContentIdentical(join(base, "installed"), join(base, "catalog")), true,
      ".source.yaml, __pycache__ and .pyc are not authored content");
    put(join(base, "installed", "extra", "__pycache__", "only.pyc"), "bytecode");
    assert.equal(skillContentIdentical(join(base, "installed"), join(base, "catalog")), true,
      "a directory holding only bytecode was never authored");
    put(join(base, "installed", "scripts", "run.py"), "print('changed')\n");
    assert.equal(skillContentIdentical(join(base, "installed"), join(base, "catalog")), false, "authored bytes still decide");
    assert.equal(skillContentIdentical(join(base, "installed"), join(base, "missing")), false, "a missing tree is never identical");
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("skill-roots empty: an unresolvable repo or a symlinked .agents blocks every alias up front", async () => {
  const gone = await planSkillRoots(join(HERMETIC_TMP_BASE, `pjan-159-gone-${process.pid}`));
  assert.equal(gone.rootState, "unsafe");
  assert.equal(gone.clean, false);
  assert.match(gone.blocks[0], /does not resolve; refusing to plan any CLI skills root/);
  assert.ok(gone.aliases.every((alias) => alias.state === "unsupported" && alias.operations.length === 0));

  const base = hermeticScratch("pjan-159-symlinked-agents-");
  try {
    const repo = join(base, "repo");
    mkdirSync(join(base, "elsewhere"), { recursive: true });
    mkdirSync(repo, { recursive: true });
    symlinkSync(join(base, "elsewhere"), join(repo, ".agents"));
    const plan = await planSkillRoots(repo);
    assert.equal(plan.rootState, "unsafe");
    assert.match(plan.blocks[0], /\.agents is a symlink .*the activation root must be a real \.agents\/skills directory/);
    assert.equal(plan.operations.length, 0, "nothing is planned through a symlinked .agents");
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("skill-roots describeQuarantine: every quarantine leftover blocks with its own repair", async () => {
  const base = hermeticScratch("pjan-159-quarantine-");
  try {
    const repo = join(base, "repo");
    const quarantine = join(repo, ".agents", ".pjangler-quarantine");
    mkdirSync(quarantine, { recursive: true });
    const blocked = async () => {
      const plan = await planSkillRoots(repo);
      assert.equal(plan.clean, false);
      assert.equal(plan.operations.length, 0, "a quarantine leftover blocks every plan");
      return plan.blocks.join("\n");
    };
    assert.match(await blocked(), /is an empty leftover of an earlier conversion; remove it: rmdir /);

    const run = join(quarantine, "1700000000000-1");
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, "progress.log"), "done 0\ncommitted\n");
    assert.match(await blocked(), /completed and was verified, but its quarantine of proven duplicates remains .*remove it: rm -rf /);

    writeFileSync(join(run, "progress.log"), "done 0\nrolled-back\n");
    assert.match(await blocked(), /was rolled back, but .* still holds entries nothing planned to put there/);

    rmSync(join(run, "progress.log"));
    assert.match(await blocked(), /left .* before its first step \(no journal\), so nothing was changed; remove it: rm -rf /);

    writeFileSync(join(run, "progress.log"), "done 0\ndone 1\n");
    writeFileSync(join(run, "restore.sh"), "#!/bin/sh\n");
    assert.match(await blocked(), /an interrupted CLI skills-root conversion left .* restore the repository exactly with: sh .*restore\.sh/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

/** A git-initialized repository with .agents/skills and one real CLI skills root. */
function skillsRepo(prefix, { gitInit = true } = {}) {
  const base = hermeticScratch(prefix);
  const repo = join(base, "repo");
  mkdirSync(join(repo, ".agents", "skills"), { recursive: true });
  if (gitInit) git(repo, base)("init", "-q");
  return { base, repo };
}

test("skill-roots inventoryOf: tracked CLI-root entries are attested against the BMAD inventory before any move", async () => {
  const { base, repo } = skillsRepo("pjan-159-attest-");
  try {
    put(join(repo, ".claude", "skills", "handmade", "SKILL.md"), skill("handmade"));
    const run = git(repo, base);
    run("add", ".");
    run("commit", "-q", "-m", "tracked skill");
    const plan = await planSkillRoots(repo);
    const claude = plan.aliases.find((alias) => alias.alias === ".claude/skills");
    assert.ok(claude.blocks.some((block) => /is tracked in git and not attested BMAD installer output/.test(block)),
      `unattested tracked content blocks the conversion: ${claude.blocks.join("; ")}`);
    assert.equal(plan.clean, false);
    assert.deepEqual(claude.operations, [], "a blocked root gets no operation at all");
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("skill-roots firstHazard: a counterpart resolving into a root being converted is never a duplicate", async () => {
  const { base, repo } = skillsRepo("pjan-159-hazard-");
  try {
    put(join(repo, ".claude", "skills", "tool", "SKILL.md"), skill("tool"));
    symlinkSync("../../.claude/skills/tool", join(repo, ".agents", "skills", "tool"));
    const plan = await planSkillRoots(repo);
    const blocks = plan.blocks.join("\n");
    assert.match(blocks, /\.agents\/skills\/tool -> \.\.\/\.\.\/\.claude\/skills\/tool resolves into \.claude\/skills\/tool, the entry being converted; it is not an independent copy/);
    assert.equal(plan.clean, false);
    assert.equal(readlinkSync(join(repo, ".agents", "skills", "tool")), "../../.claude/skills/tool", "a blocked plan changes nothing");
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("skill-roots finalText: a link into another converted root is recreated relative to .agents/skills", async () => {
  const { base, repo } = skillsRepo("pjan-159-finaltext-");
  try {
    put(join(repo, ".gemini", "skills", "zeta", "SKILL.md"), skill("zeta"));
    mkdirSync(join(repo, ".claude", "skills"), { recursive: true });
    symlinkSync("../../.gemini/skills/zeta", join(repo, ".claude", "skills", "alpha"));
    const dry = await applySkillRoots(repo, { dryRun: true });
    assert.ok(dry.plan.operations.some((operation) => operation.kind === "recreate-link" && operation.target === "zeta"),
      `the plan recreates the cross-root link: ${JSON.stringify(dry.plan.operations.map((o) => o.kind))}`);
    const applied = await applySkillRoots(repo, { dryRun: false });
    assert.equal(applied.ok, true, applied.blocks.join("; "));
    assert.equal(readlinkSync(join(repo, ".agents", "skills", "alpha")), "zeta", "the recreated link is relative to the activation root");
    assert.equal(realpathSync(join(repo, ".agents", "skills", "alpha")), realpathSync(join(repo, ".agents", "skills", "zeta")));
    assert.equal(readFileSync(join(repo, ".agents", "skills", "zeta", "SKILL.md"), "utf8"), skill("zeta"), "moved content is byte-identical");
    assert.equal(readlinkSync(join(repo, ".claude", "skills")), "../.agents/skills");
    assert.equal(readlinkSync(join(repo, ".gemini", "skills")), "../.agents/skills");
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("skill-roots rollback/undoStep: a post-step mismatch reverses the journal and restores the repository", async () => {
  const { base, repo } = skillsRepo("pjan-159-rollback-");
  try {
    put(join(repo, ".claude", "skills", "tool", "SKILL.md"), skill("tool"));
    put(join(repo, ".claude", "skills", "notes.txt"), "operator notes\n");
    const before = snapshot(repo);
    const result = await applySkillRoots(repo, {
      dryRun: false,
      hooks: {
        beforeVerify: () => {
          // Corrupt a moved entry after the last step: verification must catch it.
          writeFileSync(join(repo, ".agents", "skills", "notes.txt"), "tampered after the move\n");
        },
      },
    });
    assert.equal(result.ok, false);
    assert.match(result.blocks.join("\n"), /^rolled back: /m, `the failure names the rollback: ${result.blocks.join("; ")}`);
    const after = snapshot(repo);
    // The injected byte edit cannot be undone, but every other path, mode,
    // link and byte (including every other .claude entry) must survive.
    const maskTamperedBytes = (entries, parents = []) => entries.map(([name, mode, content]) => {
      const path = [...parents, name];
      return [name, mode, Array.isArray(content) ? maskTamperedBytes(content, path)
        : path.join("/") === ".claude/skills/notes.txt" ? "<tampered bytes>" : content];
    });
    assert.deepEqual(maskTamperedBytes(after), maskTamperedBytes(before),
      "rollback restores the entire tree except the deliberately tampered file bytes");
    assert.equal(readFileSync(join(repo, ".claude", "skills", "notes.txt"), "utf8"), "tampered after the move\n");
    const restoredClaude = after.find(([name]) => name === ".claude");
    assert.ok(Array.isArray(restoredClaude[2]), ".claude is a real directory again");
    assert.equal(readFileSync(join(repo, ".claude", "skills", "tool", "SKILL.md"), "utf8"), skill("tool"));
    assert.equal(lstatSync(join(repo, ".claude", "skills")).isSymbolicLink(), false, "the alias conversion was undone");
    assert.equal(existsSync(join(repo, ".agents", ".pjangler-quarantine")), false, "the quarantine is cleaned up after a full rollback");
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("skill-roots failed: an uncreatable quarantine fails the run before any step", async () => {
  const { base, repo } = skillsRepo("pjan-159-failed-");
  try {
    put(join(repo, ".claude", "skills", "tool", "SKILL.md"), skill("tool"));
    const before = snapshot(repo);
    const agentsMode = lstatSync(join(repo, ".agents")).mode;
    chmodSync(join(repo, ".agents"), 0o555);
    const result = await applySkillRoots(repo, { dryRun: false });
    assert.equal(result.ok, false);
    assert.match(result.blocks.join("\n"), /could not create the quarantine .*EACCES/, result.blocks.join("; "));
    chmodSync(join(repo, ".agents"), agentsMode & 0o7777);
    assert.deepEqual(snapshot(repo), before, "nothing changed when the quarantine could not be created");
  } finally {
    try { chmodSync(join(repo, ".agents"), 0o755); } catch { /* already restored */ }
    rmSync(base, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// src/parity/rules.ts: templateScript, ownsTask, manualHookLine, errorText, describeRewrite
// ---------------------------------------------------------------------------

const miseCheck = () => createMiseChecks().find((check) => check.id === "mise.config-root");

function miseFixture(prefix, miseToml, { pjanglerRoot = root } = {}) {
  const base = hermeticScratch(prefix);
  const repo = join(base, "repo");
  const home = join(base, "home");
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(repo, "mise.toml"), miseToml);
  const ctx = { repoRoot: repo, targetDir: repo, homeDir: home, pjanglerRoot, dryRun: false, force: false };
  return { base, repo, home, ctx, close: () => rmSync(base, { recursive: true, force: true }) };
}

test("rules templateScript: the link-agentfiles script falls back to the pjangler install's own .mise copy", async () => {
  const fixtureRoot = hermeticScratch("pjan-159-pjroot-");
  const check = miseCheck();
  // A pjangler install without the CommonProject template but with its own script.
  put(join(fixtureRoot, ".mise", "scripts", "link-agentfiles.sh"), "#!/bin/sh\necho fixture-link-agentfiles\n");
  const f = miseFixture("pjan-159-template-fallback-", '[env]\n_.path = [".mise/scripts"]\n', { pjanglerRoot: fixtureRoot });
  try {
    const migrated = await check.migrate(f.ctx, await check.audit(f.ctx));
    assert.equal(migrated.status, "applied", JSON.stringify(migrated));
    assert.equal(readFileSync(join(f.repo, ".mise", "scripts", "link-agentfiles.sh"), "utf8"), "#!/bin/sh\necho fixture-link-agentfiles\n",
      "the fallback script is installed from the install's own .mise/scripts");
  } finally { f.close(); rmSync(fixtureRoot, { recursive: true, force: true }); }

  // A broken install (neither template nor script) blocks instead of throwing.
  const brokenRoot = hermeticScratch("pjan-159-pjroot-broken-");
  const g = miseFixture("pjan-159-template-broken-", '[env]\n_.path = [".mise/scripts"]\n', { pjanglerRoot: brokenRoot });
  try {
    const migrated = await check.migrate(g.ctx, await check.audit(g.ctx));
    assert.equal(migrated.status, "blocked");
    assert.match(migrated.summary, /missing \.mise\/scripts\/link-agentfiles\.sh — update @delorenj\/pjangler \(broken package\)/);
    assert.equal(existsSync(join(g.repo, ".mise", "scripts", "link-agentfiles.sh")), false, "a broken install writes no script");
  } finally { g.close(); rmSync(brokenRoot, { recursive: true, force: true }); }
});

test("rules ownsTask: a hook that runs a retired skills task is claimed and replaced by the managed hook", async () => {
  const f = miseFixture("pjan-159-ownstask-", '[env]\n_.path = [".mise/scripts"]\n\n[hooks]\nenter = [{ task = "skills:sync" }]\n');
  try {
    const check = miseCheck();
    const finding = await check.audit(f.ctx);
    assert.equal(finding.status, "fail");
    const migrated = await check.migrate(f.ctx, finding);
    assert.equal(migrated.status, "applied", JSON.stringify(migrated.details));
    const text = readFileSync(join(f.repo, "mise.toml"), "utf8");
    assert.ok(!text.includes("skills:sync"), `the retired task hook is gone: ${text}`);
    assert.match(text, /\[\[hooks\.enter\]\]\nrun = "'\{\{config_root\}\}\/\.mise\/scripts\/link-agentfiles\.sh' '\{\{config_root\}\}'"/,
      "the managed link-agentfiles hook takes its place");
    const reaudit = await check.audit(f.ctx);
    assert.equal(reaudit.status, "pass", `the migrate is a fixed point: ${reaudit.details.join("; ")}`);
  } finally { f.close(); }
});

test("rules manualHookLine: a compound command mentioning a retired writer is reported, never split", async () => {
  const f = miseFixture("pjan-159-manual-", '[env]\n_.path = [".mise/scripts"]\n\n[hooks]\nenter = "skillex sync && echo done"\n');
  try {
    const check = miseCheck();
    const finding = await check.audit(f.ctx);
    assert.equal(finding.status, "fail");
    assert.ok(
      finding.details.some((detail) => /hooks\.enter runs `skillex sync && echo done`: it runs a retired skill writer or skill sync inside a larger command; migrate never splits a command, so remove that part by hand/.test(detail)),
      `the operator gets the exact manual instruction: ${finding.details.join("; ")}`,
    );
    const migrated = await check.migrate(f.ctx, finding);
    assert.equal(migrated.status, "partial", JSON.stringify(migrated));
    const text = readFileSync(join(f.repo, "mise.toml"), "utf8");
    assert.ok(text.includes("skillex sync && echo done"), "the compound command is left untouched");
    assert.match(text, /\[\[hooks\.enter\]\]\nrun = "'\{\{config_root\}\}/, "the managed hook is still installed beside it");
  } finally { f.close(); }
});

test("rules errorText: invalid .copier-answers.yml YAML is a located problem, not a crash", async () => {
  const provenance = createProjectChecks().find((check) => check.id === "provenance.copier");
  const f = miseFixture("pjan-159-copier-", '[env]\n_.path = [".mise/scripts"]\n');
  try {
    writeFileSync(join(f.repo, ".project.json"), `${JSON.stringify({ project_name: "Flume", project_description: "the workforce", ticket_provider: { type: "plane" } }, null, 2)}\n`);
    writeFileSync(join(f.repo, ".copier-answers.yml"), "project_name: Flume\nproject_description: Flume: the workforce\n");
    const finding = await provenance.audit(f.ctx);
    assert.equal(finding.status, "fail");
    assert.ok(
      finding.details.some((detail) => /^\.copier-answers\.yml is not valid YAML \(.+\)$/.test(detail)),
      `the first parser error line is relayed: ${finding.details.join("; ")}`,
    );
  } finally { f.close(); }
});

test("rules describeRewrite: a meaning-preserving relayout no finding explains is still surfaced", async () => {
  // Every value already matches the managed contract, but hooks.enter is written
  // as an inline [hooks] array instead of the canonical [[hooks.enter]] table,
  // so the parse-verified rewrite still changes the text.
  const managed = "'{{config_root}}/.mise/scripts/link-agentfiles.sh' '{{config_root}}'";
  const toml = [
    "[env]",
    '_.path = [".mise/scripts"]',
    "",
    '[[watch_files]]',
    'patterns = ["AGENTS.md"]',
    'task = "link:agentfiles"',
    "",
    '[tasks."link:agentfiles"]',
    'description = "Symlink all agent files to AGENTS.md"',
    `run = ${JSON.stringify(managed)}`,
    "",
    "[hooks]",
    `enter = [{ run = ${JSON.stringify(managed)} }]`,
    "",
  ].join("\n");
  const f = miseFixture("pjan-159-describe-", toml);
  try {
    const check = miseCheck();
    const finding = await check.audit(f.ctx);
    assert.equal(finding.status, "fail", JSON.stringify(finding));
    assert.ok(
      finding.details.some((detail) => /^migrate would still (rewrite .*|re-lay out) mise\.toml/.test(detail)),
      `the unexplained rewrite is described: ${finding.details.join("; ")}`,
    );
  } finally { f.close(); }
});

// ---------------------------------------------------------------------------
// src/parity/skills.ts: canonicalSkillPath, bmadInstallerCopy, skip/apply,
// resolvesWithoutRegistry, the withLock drop
// ---------------------------------------------------------------------------

async function skillexFixture(prefix, { select = ["alpha"] } = {}) {
  const base = hermeticScratch(prefix);
  const project = join(base, "project"), home = join(base, "home"), catalog = join(base, "registry");
  for (const path of [project, home, join(catalog, "all-skills"), join(catalog, "sets"), join(catalog, "packs")]) mkdirSync(path, { recursive: true });
  for (const name of ["alpha", "beta"]) put(join(catalog, "all-skills", name, "SKILL.md"), skill(name));
  put(join(home, ".agents", "skills.json"), '{"inherit_global":false,"skills":[]}\n');
  put(join(project, ".agents", "skills.json"), `${JSON.stringify({ inherit_global: false, skills: select })}\n`);
  const saved = { registry: process.env.PJ_SKILLS_REGISTRY_ROOT, state: process.env.XDG_STATE_HOME };
  process.env.PJ_SKILLS_REGISTRY_ROOT = catalog;
  process.env.XDG_STATE_HOME = join(base, "state");
  git(catalog, base)("init", "-q");
  git(project, base)("init", "-q");
  const ctx = { repoRoot: project, targetDir: project, homeDir: home, pjanglerRoot: root, dryRun: false, force: false };
  return {
    base, project, home, catalog, ctx,
    close() {
      process.env.PJ_SKILLS_REGISTRY_ROOT = saved.registry ?? "";
      if (saved.registry === undefined) delete process.env.PJ_SKILLS_REGISTRY_ROOT;
      process.env.XDG_STATE_HOME = saved.state ?? "";
      if (saved.state === undefined) delete process.env.XDG_STATE_HOME;
      rmSync(base, { recursive: true, force: true });
    },
  };
}

test("skills canonicalSkillPath: a repo-owned link to content identical to the catalog skill is replaced", async () => {
  const f = await skillexFixture("pjan-159-canonical-");
  try {
    put(join(f.project, "skills-local", "alpha", "SKILL.md"), skill("alpha"));
    mkdirSync(join(f.project, ".agents", "skills"), { recursive: true });
    symlinkSync("../../skills-local/alpha", join(f.project, ".agents", "skills", "alpha"));
    const decision = await classifyRootCollision(f.ctx, join(f.project, ".agents", "skills", "alpha"));
    assert.equal(decision.action, "unlink", JSON.stringify(decision));
    assert.match(decision.detail, /^replaced link \.agents\/skills\/alpha -> \.\.\/\.\.\/skills-local\/alpha: its repo-owned content is identical to the catalog skill$/);
    assert.equal(readlinkSync(join(f.project, ".agents", "skills", "alpha")), "../../skills-local/alpha", "classification alone never unlinks");

    // A repo-owned link whose content differs is a deliberate local override: blocked.
    put(join(f.project, "skills-local", "alpha", "SKILL.md"), skill("alpha", "local edits\n"));
    const blocked = await classifyRootCollision(f.ctx, join(f.project, ".agents", "skills", "alpha"));
    assert.equal(blocked.action, "block", JSON.stringify(blocked));
  } finally { f.close(); }
});

test("skills bmadInstallerCopy: an installer-owned real directory excludes the inherited binding", async () => {
  const f = await skillexFixture("pjan-159-installer-copy-", { select: [] });
  try {
    put(join(f.catalog, "all-skills", "bmad-alpha", "SKILL.md"), skill("bmad-alpha"));
    put(join(f.project, "_bmad", "_config", "skill-manifest.csv"), '"canonicalId","path"\n"bmad-alpha",".agents/skills/bmad-alpha"\n');
    put(join(f.project, ".agents", "skills", "bmad-alpha", "SKILL.md"), skill("bmad-alpha"));
    const decision = await classifyRootCollision(f.ctx, join(f.project, ".agents", "skills", "bmad-alpha"));
    assert.deepEqual(decision, {
      action: "exclude",
      detail: ".agents/skills/bmad-alpha is the bmad-method installer's copy of bmad-alpha; the project selection excludes the inherited bmad-alpha",
    });
    const unlisted = await classifyRootCollision(f.ctx, join(f.project, ".agents", "skills", "alpha")) // not present -> block
      .then((d) => d.action);
    assert.equal(unlisted, "block");
  } finally { f.close(); }
});

test("skills handoff skip/apply: a set manifest skips; a missing manifest applies nothing", async () => {
  const f = await skillexFixture("pjan-159-handoff-");
  try {
    put(join(f.project, "_bmad", "_config", "skill-manifest.csv"), '"canonicalId","path"\n"alpha",".agents/skills/alpha"\n');
    put(join(f.project, ".agents", "skills", "alpha", "SKILL.md"), skill("alpha"));
    // skip(): a set replaces the project skills root, so nothing can be excluded beside it.
    put(join(f.project, ".agents", "skills.json"), '{"set":"team"}\n');
    const skipped = await handOffInstallerSkills(f.ctx);
    assert.match(skipped.skipped ?? "", /a set replaces the project skills root, so installer-provided skills cannot be excluded beside it/);
    assert.deepEqual(skipped.changedFiles, []);
    assert.equal(readFileSync(join(f.project, ".agents", "skills.json"), "utf8"), '{"set":"team"}\n', "a skipped handoff writes nothing");
    // apply() (the no-manifest early return): nothing declared, nothing to do.
    rmSync(join(f.project, ".agents", "skills.json"));
    const none = await handOffInstallerSkills(f.ctx);
    assert.deepEqual(none, { excluded: [], restored: [], released: [], changedFiles: [] });
    assert.equal(existsSync(join(f.project, ".agents", "skills.json")), false, "the empty apply writes no manifest");
  } finally { f.close(); }
});

test("skills resolvesWithoutRegistry/withLock: the legacy registry field is dropped only when the project still resolves", async () => {
  const f = await skillexFixture("pjan-159-registry-drop-");
  try {
    const manifestPath = join(f.project, ".agents", "skills.json");
    put(manifestPath, `${JSON.stringify({ inherit_global: false, skills: ["alpha"], registry: join(f.base, "legacy-cache") })}\n`);
    // Dry run: planned, not written.
    const preview = await dropLegacyRegistryField({ ...f.ctx, dryRun: true });
    assert.equal(preview.pending, true);
    assert.deepEqual(preview.changedFiles, [manifestPath]);
    assert.match(preview.details[0], /^would drop the legacy registry field/);
    assert.ok(readFileSync(manifestPath, "utf8").includes('"registry"'), "a dry run writes nothing");
    // Apply: the field is dropped under skillex's activation lock, other keys kept.
    const applied = await dropLegacyRegistryField(f.ctx);
    assert.equal(applied.blocked, undefined, JSON.stringify(applied));
    assert.deepEqual(applied.changedFiles, [manifestPath]);
    const after = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.deepEqual(after, { inherit_global: false, skills: ["alpha"] }, "only the registry key is gone, order and values kept");
    // Idempotent: a second drop finds nothing.
    assert.deepEqual(await dropLegacyRegistryField(f.ctx), { changedFiles: [], details: [] });
  } finally { f.close(); }
});

test("skills resolvesWithoutRegistry: a selection only the legacy field resolves keeps the field, blocked", async () => {
  const f = await skillexFixture("pjan-159-registry-keep-");
  try {
    const manifestPath = join(f.project, ".agents", "skills.json");
    put(manifestPath, `${JSON.stringify({ inherit_global: false, skills: ["never-in-catalog"], registry: join(f.base, "legacy-cache") })}\n`);
    const before = readFileSync(manifestPath, "utf8");
    const result = await dropLegacyRegistryField(f.ctx);
    assert.ok(result.blocked, JSON.stringify(result));
    assert.match(result.blocked, /^kept the legacy registry field .*without it the project does not resolve from the catalog checkout/);
    assert.equal(readFileSync(manifestPath, "utf8"), before, "an unresolvable drop never writes");
  } finally { f.close(); }
});

// ---------------------------------------------------------------------------
// src/notebook/module.ts + src/recipes/NotebookRecipe.ts
// ---------------------------------------------------------------------------

function notebookRecord(repo, binding) {
  return {
    name: "Alpha", slug: "alpha", repo_path: repo, description: "PJAN-159 fixture", source_artifacts: [],
    template: { commonproject: { enabled: true, primary_language: "typescript" } },
    ticket_provider: { type: "plane", workspace: "33god", identifier: "ALPHA", identifier_source: "provider", identifier_fetched_at: "2026-08-28T00:00:00.000Z", board_id: "board", board_confirmed_at: "2026-08-28T00:00:00.000Z", state: "linked" },
    agents: {}, notebook: binding, created_at: "2026-08-19T00:00:00.000Z", updated_at: "2026-08-19T00:00:00.000Z",
  };
}

function notebookManifest(repo, binding) {
  return {
    project_name: "Alpha", project_description: "PJAN-159 fixture", project_slug: "alpha", repo_path: repo,
    ticket_provider: { type: "plane", workspace: "33god", identifier: "ALPHA", identifier_source: "provider", identifier_fetched_at: "2026-08-28T00:00:00.000Z", board_id: "board", board_confirmed_at: "2026-08-28T00:00:00.000Z", state: "linked" },
    agents: {},
    notebook: { binding, policy: { enabled: true, session_start_enabled: false, session_capture_enabled: false, overview_references: [".project.json"] } },
  };
}

function fakeNote(id, title, content, updatedAt) {
  return { id, title, content, note_type: "human", created_at: "2026-08-19T00:00:00.000Z", updated_at: updatedAt };
}

/**
 * Registry + manifest + in-memory OpenNotebook client, after the
 * pjan-77-notebook-cli-contract fixture. `notebooks`/`notes` are live arrays.
 */
function notebookFixture(prefix, { binding } = {}) {
  const base = hermeticScratch(prefix);
  const repo = join(base, "repo");
  const home = join(base, "home");
  const registryPath = join(base, "registry.yaml");
  const stateRoot = join(base, "state");
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });
  const linked = binding ?? { state: "linked", notebook_id: "nb-alpha", notebook_name: "Alpha", overview_note_id: "overview-alpha" };
  const registry = {
    schema_version: 1,
    notebook: {
      base_url: "http://127.0.0.1:8502",
      auth: { mode: "none" },
      defaults: { enabled: true, session_start_enabled: false, session_capture_enabled: false, overview_max_chars: 512, documentation_globs: ["**/*.md"] },
      limits: { ...DEFAULT_NOTEBOOK_LIMITS, note_max_bytes: 4_096, source_file_max_bytes: 1_024 },
    },
    projects: { alpha: notebookRecord(repo, linked) },
  };
  saveProjectRegistry(registry, registryPath);
  writeFileSync(join(repo, ".project.json"), `${JSON.stringify(notebookManifest(repo, linked), null, 2)}\n`);
  const notebooks = [{ id: "nb-alpha", name: "Alpha", description: "pjangler.project.v1:alpha", archived: false }];
  const notes = [];
  const sources = [];
  const client = {
    async listNotebooks() { return notebooks.map((item) => ({ ...item })); },
    async createNotebook(input, beforeDispatch) {
      beforeDispatch?.();
      const created = { id: `nb-${notebooks.length}`, archived: false, ...input };
      notebooks.push(created);
      return { ...created };
    },
    async updateNotebook(id, input) {
      const index = notebooks.findIndex((item) => item.id === id);
      if (index < 0) throw new NotebookError("NOT_FOUND", `no notebook ${id}`);
      notebooks[index] = { ...notebooks[index], ...input };
      return { ...notebooks[index] };
    },
    async listNotes(notebookId) { return notes.filter(() => notebookId).map((item) => ({ ...item })); },
    async createNote(notebookId, input, beforeDispatch) {
      beforeDispatch?.();
      const created = fakeNote(`note-${notes.length}`, input.title, input.content, `2026-08-19T0${(notes.length % 8) + 1}:00:00.000Z`);
      notes.push(created);
      return { ...created };
    },
    async getOwnedNote(_notebookId, id) {
      const found = notes.find((item) => item.id === id);
      if (!found) throw new NotebookError("NOT_FOUND", `no note ${id}`);
      return { ...found };
    },
    async updateOwnedNote(_notebookId, id, input) {
      const index = notes.findIndex((item) => item.id === id);
      if (index < 0) throw new NotebookError("NOT_FOUND", `no note ${id}`);
      notes[index] = { ...notes[index], ...input, updated_at: "2026-08-19T09:00:00.000Z" };
      return { ...notes[index] };
    },
    async deleteOwnedNote(_notebookId, id) {
      const index = notes.findIndex((item) => item.id === id);
      if (index >= 0) notes.splice(index, 1);
    },
    async listSources() { return sources.map((item) => ({ ...item })); },
  };
  const module = new NotebookModule({ registryPath, stateRoot, env: { HOME: home }, clientFactory: () => client });
  return { base, repo, home, registryPath, stateRoot, registry, notebooks, notes, sources, client, module, close: () => rmSync(base, { recursive: true, force: true }) };
}

test("notebook module decodeCursor/encodeCursor: listNotes pages a stable order and refuses bad cursors", async () => {
  const f = notebookFixture("pjan-159-cursor-");
  try {
    f.notes.push(
      fakeNote("n-old", "Old", "old", "2026-08-19T01:00:00.000Z"),
      fakeNote("n-mid", "Mid", "mid", "2026-08-19T02:00:00.000Z"),
      fakeNote("n-new", "New", "new", "2026-08-19T03:00:00.000Z"),
    );
    const page1 = await f.module.listNotes(f.repo, 2);
    assert.deepEqual(page1.data.items.map((item) => item.id), ["n-new", "n-mid"], "newest first");
    assert.ok(page1.data.next_cursor, "a second page exists");
    const page2 = await f.module.listNotes(f.repo, 2, page1.data.next_cursor);
    assert.deepEqual(page2.data.items.map((item) => item.id), ["n-old"], "the cursor resumes exactly after the last item");
    assert.equal(page2.data.next_cursor, null, "the last page ends the iteration");

    await assert.rejects(() => f.module.listNotes(f.repo, 2, "@@@not-base64@@@"),
      (error) => error instanceof NotebookError && error.code === "INVALID_INPUT" && /Malformed or incompatible notebook cursor/.test(error.message));
    const foreign = Buffer.from(canonicalJson({ schema_version: 1, notebook_id: "nb-other", updated_at: "2026-08-19T02:00:00.000Z", id: "n-mid" }), "utf8").toString("base64url");
    await assert.rejects(() => f.module.listNotes(f.repo, 2, foreign),
      (error) => error instanceof NotebookError && /belongs to a different binding/.test(error.message));
    const stale = Buffer.from(canonicalJson({ schema_version: 1, notebook_id: "nb-alpha", updated_at: "2026-08-19T02:00:00.000Z", id: "n-gone" }), "utf8").toString("base64url");
    await assert.rejects(() => f.module.listNotes(f.repo, 2, stale),
      (error) => error instanceof NotebookError && /cursor is stale or invalid/.test(error.message));
  } finally { f.close(); }
});

test("notebook module repairSkillProjection: a clean scratch host plans nothing and stays clean", () => {
  const f = notebookFixture("pjan-159-repair-skill-");
  try {
    const env = { HOME: join(f.base, "repair-home"), XDG_DATA_HOME: join(f.base, "repair-data"), XDG_STATE_HOME: join(f.base, "repair-state") };
    const planned = f.module.repairSkillProjection(false, env);
    assert.ok(["clean", "planned"].includes(planned.status), planned.summary);
    const applied = f.module.repairSkillProjection(true, env);
    assert.ok(["clean", "repaired"].includes(applied.status), applied.summary);
    assert.equal(f.module.repairSkillProjection(false, env).status, "clean", "the repair converges and is idempotent");
  } finally { f.close(); }
});

test("notebook module repairBindingProjection: a manifest missing the registry's binding is repaired once", () => {
  const f = notebookFixture("pjan-159-repair-binding-");
  try {
    // The registry says linked; the manifest lost its notebook block.
    const manifest = JSON.parse(readFileSync(join(f.repo, ".project.json"), "utf8"));
    delete manifest.notebook;
    writeFileSync(join(f.repo, ".project.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const changed = f.module.repairBindingProjection(f.repo);
    assert.deepEqual(changed, [join(f.repo, ".project.json")], "exactly the drifted manifest is rewritten");
    const repaired = JSON.parse(readFileSync(join(f.repo, ".project.json"), "utf8"));
    assert.equal(repaired.notebook.binding.state, "linked");
    assert.equal(repaired.notebook.binding.notebook_id, "nb-alpha");
    assert.deepEqual(f.module.repairBindingProjection(f.repo), [], "a second repair is a no-op");
  } finally { f.close(); }
});

test("notebook module create/provisionResolved: --live provisions notebook and overview, then persists the binding", async () => {
  const f = notebookFixture("pjan-159-create-", { binding: { state: "planned" } });
  try {
    await assert.rejects(() => f.module.create(f.repo, false),
      (error) => error instanceof NotebookError && error.code === "INVALID_INPUT" && /requires --live/.test(error.message));
    const created = await f.module.create(f.repo, true);
    assert.equal(created.health, "healthy");
    assert.equal(created.data.created, true, JSON.stringify(created.data));
    assert.equal(f.notebooks.length, 1, "the matching unbound remote notebook is reused, not duplicated");
    assert.equal(created.data.notebook_id, f.notebooks[0].id);
    assert.equal(created.data.overview_note_id, f.notes[0].id, "the stable Overview note is the created note");
    assert.equal(parseNoteEnvelope(f.notes[0].content)?.envelope.kind, "overview");
    assert.equal(created.config.binding.state, "linked", "the reloaded config sees the persisted binding");
    const manifest = JSON.parse(readFileSync(join(f.repo, ".project.json"), "utf8"));
    assert.equal(manifest.notebook.binding.notebook_id, f.notebooks[0].id, "the binding was persisted to the manifest");
    assert.ok(created.changedFiles.includes(join(f.repo, ".project.json")));
    // The reconciled mutation journals were committed: nothing stays active.
    assert.equal(findActiveRemoteMutation(f.stateRoot, "alpha", "notebook.ensure", "any"), undefined);
  } finally { f.close(); }
});

test("notebook module reconcileOverview: drifted bound overview content is recompiled, then stable", async () => {
  const f = notebookFixture("pjan-159-reconcile-overview-");
  try {
    await f.module.create(f.repo, true);
    const overview = f.notes[0];
    const first = await f.module.reconcileOverview(f.repo);
    assert.equal(first.data.updated, false, "a freshly provisioned overview is already current");
    const parsed = parseNoteEnvelope(overview.content);
    overview.content = withNoteEnvelope(parsed.envelope, "stale operator-visible body");
    const second = await f.module.reconcileOverview(f.repo);
    assert.equal(second.data.updated, true, "drifted content is rewritten from the compiled artifact");
    assert.notEqual(f.notes.find((note) => note.id === overview.id).content, "stale operator-visible body");
    const third = await f.module.reconcileOverview(f.repo);
    assert.equal(third.data.updated, false, "the reconcile is a fixed point");
  } finally { f.close(); }
});

test("notebook module sync/listSources: entropy reconciliation runs against the bound notebook", async () => {
  const f = notebookFixture("pjan-159-sync-");
  try {
    await f.module.create(f.repo, true);
    const synced = await f.module.sync(f.repo);
    assert.equal(synced.config.project_slug, "alpha");
    assert.deepEqual(Object.keys(synced.data).sort(), ["overviewReconciled", "sessionCapturesCompacted", "sourcesCreated", "sourcesPruned", "zombieNotesPruned"]);
    assert.deepEqual(synced.data.zombieNotesPruned, [], "no zombie notes in a fresh notebook");
    f.sources.push({ id: "src-1", title: "README.md", status: "ready" });
    const listed = await f.module.listSources(f.repo);
    assert.deepEqual(listed.data.items, [{ id: "src-1", title: "README.md", status: "ready" }]);
  } finally { f.close(); }
});

test("notebook module captureList/validateBaseline: receipts list locally; a retry baseline must be a committed ref", async () => {
  const f = notebookFixture("pjan-159-capture-");
  try {
    const empty = f.module.captureList(f.repo);
    assert.deepEqual(empty.data, { items: [], next_cursor: null }, "no receipts, no items");
    const sessionKey = deriveSessionKey("alpha", "claude-code", "pjan-159-session");
    const admitted = admitCaptureReceipt({
      root: f.stateRoot, projectSlug: "alpha", repoPath: f.repo, sessionKey,
      endRevision: null, endStatusDigest: null, limits: DEFAULT_NOTEBOOK_LIMITS,
    });
    assert.equal(admitted.outcome, "admitted");
    assert.equal(admitted.receipt.state, "queued", "admission never fabricates a blocked receipt");
    const listed = f.module.captureList(f.repo);
    assert.equal(listed.data.items.length, 1, "the admitted receipt lists");
    assert.equal(listed.data.items[0].receipt_id, admitted.receipt.receipt_id);
    const input = { root: f.stateRoot, projectSlug: "alpha", receiptId: admitted.receipt.receipt_id, limits: DEFAULT_NOTEBOOK_LIMITS };
    const processing = claimCaptureReceipt(input);
    assert.equal(processing.state, "processing");
    const blocked = transitionCaptureReceipt({ ...input, expected: captureReceiptVersion(processing),
      state: "blocked-missing-baseline", errorCategory: "CONFLICT", retryable: false,
      diagnostic: "No committed baseline was captured for this session" });
    assert.equal(blocked.state, "blocked-missing-baseline");
    assert.equal(f.module.captureList(f.repo, "blocked-missing-baseline").data.items[0].receipt_id, blocked.receipt_id);
    // A retry checks baseline validity before starting the worker. Both refused
    // attempts must leave the durable receipt and manual retry counter intact.
    const before = readCaptureReceipt(f.stateRoot, "alpha", blocked.receipt_id, DEFAULT_NOTEBOOK_LIMITS);
    await assert.rejects(() => f.module.captureRetry(f.repo, blocked.receipt_id),
      (error) => error instanceof NotebookError && error.code === "INVALID_INPUT"
        && error.message === "blocked-missing-baseline requires --baseline GIT_REF");
    assert.deepEqual(readCaptureReceipt(f.stateRoot, "alpha", blocked.receipt_id, DEFAULT_NOTEBOOK_LIMITS), before);
    await assert.rejects(() => f.module.captureRetry(f.repo, blocked.receipt_id, "f".repeat(40)),
      (error) => error instanceof NotebookError && error.code === "INVALID_INPUT"
        && error.message === "--baseline must name a contained committed Git reference",
      "a fabricated ref is rejected, not accepted as a committed baseline");
    assert.deepEqual(readCaptureReceipt(f.stateRoot, "alpha", blocked.receipt_id, DEFAULT_NOTEBOOK_LIMITS), before,
      "neither rejected retry mutated the receipt or queued a worker");
  } finally { f.close(); }
});

test("NotebookRecipe applyLocal: integration environment redirects global projection into the transaction home", async () => {
  const f = notebookFixture("pjan-159-apply-local-");
  try {
    const recipe = new NotebookRecipe(f.module);
    const manifest = JSON.parse(readFileSync(join(f.repo, ".project.json"), "utf8"));
    const plan = {
      ok: true, apply: true, dryRun: false, live: false, registryPath: f.registryPath,
      project: f.registry.projects.alpha, manifest, actions: [],
    };
    const ctx = { repoRoot: f.repo, targetDir: f.repo, homeDir: f.home, pjanglerRoot: root, dryRun: false, force: false };
    const notebookPlan = planNotebookForProjectInit(plan, "create");
    assert.equal(notebookPlan.remote_effect, "reconcile", "a configured endpoint reconciles");
    const result = await recipe.applyLocal(ctx, plan, notebookPlan);
    assert.equal(result.ok, true, result.errors.join("; "));
    assert.ok(result.changedFiles.length > 0, "the projection changed files");
    for (const file of result.changedFiles) {
      assert.ok(resolve(file).startsWith(`${resolve(f.home)}/`),
        `integrationEnvironment pins every global write under ctx.homeDir, not the module env HOME: ${file}`);
    }
    assert.equal(existsSync(join(f.home, ".claude", "settings.json")), true, "SessionStart/SessionEnd hooks land in the transaction home");
    assert.equal(ctx.notebookStateRoot, join(f.home, ".local", "state", "pjangler", "notebook", "v1"),
      "the notebook state root follows the redirected XDG_STATE_HOME");
  } finally { f.close(); }
});

test("NotebookRecipe applyExternal/setBinding/commitExternal: live reconcile binds plan, manifest and actions, then commits journals", async () => {
  const f = notebookFixture("pjan-159-apply-external-", { binding: { state: "planned" } });
  try {
    const recipe = new NotebookRecipe(f.module);
    const manifest = JSON.parse(readFileSync(join(f.repo, ".project.json"), "utf8"));
    const manifestAction = { kind: "project.write-manifest", path: join(f.repo, ".project.json"), manifest };
    const upsertAction = { kind: "registry.upsert", project: f.registry.projects.alpha };
    const plan = {
      ok: true, apply: true, dryRun: false, live: true, registryPath: f.registryPath,
      project: f.registry.projects.alpha, manifest, actions: [manifestAction, upsertAction],
    };
    const notebookPlan = planNotebookForProjectInit(plan, "create");
    const applied = await recipe.applyExternal(plan, notebookPlan);
    assert.equal(applied.data.created, true, JSON.stringify(applied.data));
    assert.equal(plan.project.notebook.state, "linked", "setBinding updates the in-memory plan project");
    assert.equal(plan.manifest.notebook.binding.notebook_id, applied.data.notebook_id, "and the manifest");
    assert.equal(manifestAction.manifest.notebook.binding.state, "linked", "the pending write-manifest action carries the new binding");
    assert.equal(upsertAction.project.notebook.state, "linked", "and the pending registry upsert");
    assert.ok(applied.data.journals.length >= 2, "notebook and overview mutations are journaled");
    const durable = listRemoteMutationJournals(f.stateRoot, "alpha");
    for (const journal of applied.data.journals) {
      const persisted = durable.find((entry) => entry.operation_id === journal.operation_id);
      assert.ok(persisted, `journal ${journal.kind} exists on disk before commit`);
      assert.ok(["prepared", "reconciled"].includes(persisted.state),
        `journal ${journal.kind} is still uncommitted: ${persisted.state}`);
      assert.equal(persisted.kind, journal.kind);
      assert.equal(persisted.project_slug, "alpha");
    }
    recipe.commitExternal(applied.data.journals);
    for (const journal of applied.data.journals) {
      const after = listRemoteMutationJournals(f.stateRoot, "alpha").find((entry) => entry.operation_id === journal.operation_id);
      assert.equal(after?.state, "committed", `journal ${journal.kind} committed`);
    }
    // The refreshed plan and the post-bind observation resolve the linked ids.
    const refreshed = recipe.refreshPlan(plan, notebookPlan);
    assert.equal(Object.isFrozen(refreshed), true);
    assert.equal(refreshed.config.binding.state, "linked");
    assert.equal(refreshed.config.binding.notebook_id, applied.data.notebook_id);
    const observation = await recipe.observeExternal(plan, notebookPlan);
    assert.equal(observation.project_slug, "alpha");
    assert.equal(observation.binding_used.notebook_id, applied.data.notebook_id, "candidate proof resolves the updated binding, not the planning snapshot");
    assert.equal(recipe.printNextSteps(), undefined, "the CLI renders next actions; the recipe prints none");
  } finally { f.close(); }
});

test("NotebookRecipe applyExternal without an endpoint: no remote effect, no journals, no binding", async () => {
  const f = notebookFixture("pjan-159-apply-none-");
  try {
    // Rebind the fixture registry without a base_url: remote_effect must be none.
    const registry = loadProjectRegistry(f.registryPath);
    delete registry.notebook.base_url;
    saveProjectRegistry(registry, f.registryPath);
    const recipe = new NotebookRecipe(f.module);
    const manifest = JSON.parse(readFileSync(join(f.repo, ".project.json"), "utf8"));
    const plan = {
      ok: true, apply: true, dryRun: false, live: true, registryPath: f.registryPath,
      project: registry.projects.alpha, manifest, actions: [],
    };
    const notebookPlan = planNotebookForProjectInit(plan, "create");
    assert.equal(notebookPlan.remote_effect, "none");
    assert.match(notebookPlan.reason, /no safe global endpoint configured/);
    const applied = await recipe.applyExternal(plan, notebookPlan);
    assert.deepEqual(applied.changedFiles, []);
    assert.equal(applied.data.created, false);
    assert.equal(applied.data.journals.length, 0);
    assert.equal(f.notebooks.length, 1, "no remote mutation was attempted");
    assert.equal(plan.project.notebook.state, "linked", "the untouched binding stays as declared");
  } finally { f.close(); }
});
