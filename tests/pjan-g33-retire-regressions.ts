import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { createG33RetireCheck, planG33Retirement } from "../src/bmad/g33-retire";
import { createBmadIntegrityCheck, inspectBmadIntegrity } from "../src/bmad/bmad-integrity";
import { createBmadChecks, type AuditFinding, type Context, type MigrationRuleResult, type RecipeOwnedCheck } from "../src/parity/rules";

// g33 is retired. bmad.g33-retire removes every footprint the g33 installer wrote; bmad.integrity compares
// installed BMAD skill files with files-manifest.csv. Everything runs over temp dirs: the real skillex core
// over a scratch catalog (for the deselect), a stub scaffold check (for the integrity repair), no real repo.
const scratch = realpathSync(mkdtempSync("/tmp/pjan-g33-retire-"));
const home = join(scratch, "home");
const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
// Skillex refuses receipts under any ancestor holding a .git, and TMPDIR can sit inside a repo: scratch in /tmp.
process.env.GIT_CEILING_DIRECTORIES = "/tmp";
process.env.HOME = home;
process.env.XDG_STATE_HOME = join(scratch, "state");
put(join(home, ".agents", "skills.json"), '{"inherit_global":false,"skills":[]}');

const SKILL = "g33-33god-integration";
const catalog = join(scratch, "catalog");
for (const name of ["all-skills", "sets", "packs"]) mkdirSync(join(catalog, name), { recursive: true });
put(join(catalog, "all-skills", SKILL, "SKILL.md"), `---\nname: ${SKILL}\ndescription: Scratch g33 fixture\n---\n# g33\n`);
process.env.PJ_SKILLS_REGISTRY_ROOT = catalog;

const retire = createG33RetireCheck();
let counter = 0;
const ctxFor = (repoRoot: string, dryRun = false): Context => ({ repoRoot, dryRun, pjanglerRoot: scratch, homeDir: home });
const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

// The g33 installer's own override template (g33_install.py), rendered independently of src.
const override = (skill: string, prepend: string, fact: string): string => `# g33 team override for ${skill} (supported customize.toml keys only).
# Sparse: scalars would replace defaults; arrays append in order.

[workflow]

activation_steps_prepend = [
  "${prepend}",
]

activation_steps_append = []

persistent_facts = [
  "${fact}",
]
`;
const artifact = (kind: string): [string, string] => [
  `Consult the g33 ecosystem owner map (assets/ecosystem-map.toml) before producing ${kind} artifacts; route ownership via g33 ecosystem-route.`,
  `33GOD: ${kind} artifacts belong to the owning BMAD workflow; the g33 module map (modules.g33 in _bmad/custom/config.toml) records the ecosystem routing and doctrine pointer.`,
];
const OVERRIDES: Record<string, [string, string]> = {
  "bmad-build": [
    "Consult the g33 33GOD Integration module: run its preflight and ecosystem-route before planning the build.",
    "33GOD: run g33 preflight before build; route via g33 ecosystem-route; see modules.g33 in _bmad/custom/config.toml.",
  ],
  "bmad-code-review": [
    "Consult the g33 evidence-to-handoff separation (implemented/tested/installed/deployed/outstanding) when reviewing claims.",
    "33GOD: reviewer must not be the implementer; check evidence paths in the handoff, see modules.g33 in _bmad/custom/config.toml.",
  ],
  "bmad-prd": artifact("PRD"),
  "bmad-spec": artifact("spec"),
  "bmad-architecture": artifact("architecture"),
};
const EXPECTED_SHA: Record<string, string> = {
  "bmad-build": "424a53e9625159d24ed75b463ace87a3e800f5cc51ffdd4aa988ede2ff70f719",
  "bmad-code-review": "f68f66c04b95a532f36f9aa4d0ca4fd16a10968b3db1989784a5bd1615c05606",
  "bmad-prd": "a13123fa6803d3fa035560464dfb2347185d30002340df62f5e5dcdf21fda3ae",
  "bmad-spec": "7c50e1ad82452fbe5ece26c8d192de634374a3c4076439c801f617a32dbba0a4",
  "bmad-architecture": "a2726c0a6f11293dd73e9c12ada63fba1a7e75ca1771c6d38f55fdb12f7e9dfc",
};
for (const [skill, [prepend, fact]] of Object.entries(OVERRIDES)) {
  assert.equal(sha(override(skill, prepend, fact)), EXPECTED_SHA[skill], `the test template reproduces the installer bytes for ${skill}`);
}

const CORE_TOML = `[core]\ncommunication_language = "English"\n\n[modules.bmm]\nuser_skill_level = "intermediate"\n`;
const G33_TOML = `\n# g33 managed table — rerun replaces only this table
[modules.g33]
code = "g33"
name = "33GOD Integration"
version = "1.1.0"
ecosystem_root = "."
g33_output_folder = "{project-root}/_bmad-output/implementation-artifacts"
`;
const CORE_YAML = `document_output_language: "English"\noutput_folder: "{project-root}/_bmad-output"\nbmad-loop:\n  enabled: true\n`;
const G33_YAML = `g33:
  # managed by g33 installer; rerun replaces only this section
  name: "33GOD Integration"
  description: "Routes 33GOD ecosystem work to owner components and turns worker evidence into BMAD implementation handoffs."
  version: "1.1.0"
  ecosystem_root: "."
  g33_output_folder: "{project-root}/_bmad-output/implementation-artifacts"
`;
const MANIFEST_BEFORE = `installation:\n  version: 6.12.1\nmodules:\n  - name: core\n    version: 6.12.1\n    source: built-in\n  - name: g33\n    version: 1.1.0\n    source: external\n  # kept: annotates bmm\n  - name: bmm\n    version: 6.12.1\n    source: built-in\nides:\n  - claude-code\n`;
const MANIFEST_AFTER = `installation:\n  version: 6.12.1\nmodules:\n  - name: core\n    version: 6.12.1\n    source: built-in\n  # kept: annotates bmm\n  - name: bmm\n    version: 6.12.1\n    source: built-in\nides:\n  - claude-code\n`;
const CSV_HEAD = "module,skill,display-name,menu-code,description,action,args,phase,preceded-by,followed-by,required,output-location,outputs\n";
const CSV_BMM = `bmm,bmad-help,Help,BH,"Get help, any time",,,anytime,,,false,,\n`;
const CSV_G33 = `33GOD Integration,${SKILL},Preflight,PF,"Validate project bindings, tool availability, and Krebs enrollment before build.",preflight,{--project-root PATH}|{--json},anytime,,,false,g33_output_folder,preflight report
33GOD Integration,${SKILL},Ecosystem Route,ER,Route a 33GOD work request to owner components.,ecosystem-route,{--json},anytime,,,false,g33_output_folder,routing result
33GOD Integration,${SKILL},Evidence to Handoff,EH,Turn an evidence bundle into a handoff.,evidence-to-handoff,{--json},anytime,${SKILL}:preflight,,false,g33_output_folder,handoff markdown
33GOD Integration,${SKILL},Setup Module,SU,"Install or reconfigure the g33 module (safe, idempotent, dry-run capable).",configure,{--dry-run},anytime,,,false,{project-root}/_bmad,config.yaml and bmad-help.csv
`;
const PROJECT_BEFORE = { project_id: "p", project_name: "p", bmad: { companion: { adapter: { module: `./.agents/skills/${SKILL}/scripts/g33_pjangler_bridge.mjs`, exportName: "g33Companion" } } }, custom_key: { keep: ["me"] } };
const PROJECT_AFTER = { project_id: "p", project_name: "p", custom_key: { keep: ["me"] } };

interface Fixture { overrides?: Record<string, string>; skipLink?: boolean }
function g33Repo(name: string, fixture: Fixture = {}): string {
  const repo = join(scratch, `${name}-${counter++}`);
  mkdirSync(join(repo, ".git"), { recursive: true });
  for (const [skill, [prepend, fact]] of Object.entries(OVERRIDES)) put(join(repo, "_bmad", "custom", `${skill}.toml`), fixture.overrides?.[skill] ?? override(skill, prepend, fact));
  put(join(repo, "_bmad", "custom", "config.toml"), CORE_TOML + G33_TOML);
  put(join(repo, "_bmad", "config.yaml"), CORE_YAML + G33_YAML);
  put(join(repo, "_bmad", "g33", "companion.md"), "g33 companion state\n");
  put(join(repo, "_bmad", "_config", "g33-mapping.json"), "{}\n");
  put(join(repo, "_bmad", "_config", "manifest.yaml"), MANIFEST_BEFORE);
  put(join(repo, "_bmad", "_config", "bmad-help.csv"), CSV_HEAD + CSV_BMM + CSV_G33);
  put(join(repo, ".project.json"), `${JSON.stringify(PROJECT_BEFORE, null, 2)}\n`);
  put(join(repo, ".agents", "skills.json"), `${JSON.stringify({ inherit_global: false, skills: ["keep-me", SKILL] }, null, 2)}\n`);
  put(join(catalog, "all-skills", "keep-me", "SKILL.md"), "---\nname: keep-me\ndescription: kept\n---\n");
  mkdirSync(join(repo, ".agents", "skills"), { recursive: true });
  if (!fixture.skipLink) symlinkSync(join(catalog, "all-skills", SKILL), join(repo, ".agents", "skills", SKILL));
  mkdirSync(join(repo, ".claude"), { recursive: true });
  symlinkSync("../.agents/skills", join(repo, ".claude", "skills"), "dir");
  return repo;
}

/** Every entry under a tree: file bytes, symlink targets and directories, for exact before/after comparison. */
function snapshot(root: string, current = root, out: Record<string, string> = {}): Record<string, string> {
  for (const name of readdirSync(current).sort()) {
    const path = join(current, name);
    const key = relative(root, path);
    if (key === ".git") continue;
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) out[key] = `-> ${readlinkSync(path)}`;
    else if (stat.isDirectory()) { out[key] = "dir"; snapshot(root, path, out); }
    else out[key] = `sha:${sha(readFileSync(path))}`;
  }
  return out;
}
const rmTree = (path: string) => rmSync(path, { recursive: true, force: true });
const text = (repo: string, rel: string) => readFileSync(join(repo, rel), "utf8");
const auditOf = async (check: RecipeOwnedCheck, repo: string) => check.audit(ctxFor(repo));
const migrateOf = async (check: RecipeOwnedCheck, repo: string, dryRun = false): Promise<MigrationRuleResult> => {
  const ctx = ctxFor(repo, dryRun);
  return check.migrate(ctx, await check.audit(ctx));
};

// ---- full footprint removed ------------------------------------------------------------------------------------
{
  const repo = g33Repo("full");
  const finding = await auditOf(retire, repo);
  assert.equal(finding.status, "warn");
  assert.equal(finding.fixable, true);
  for (const needle of ["bmad-build.toml", "bmad-code-review.toml", "bmad-prd.toml", "bmad-spec.toml", "bmad-architecture.toml", "custom/config.toml", "config.yaml",
    "manifest.yaml", "bmad-help.csv", "g33-mapping.json", "_bmad/g33", ".project.json", "skills.json", `skills/${SKILL}`]) {
    assert.ok(finding.details.some((line) => line.includes(needle)), `the audit lists ${needle}: ${finding.details.join(" | ")}`);
  }
  const result = await migrateOf(retire, repo);
  assert.equal(result.status, "applied", JSON.stringify(result));
  for (const skill of Object.keys(OVERRIDES)) assert.equal(existsSync(join(repo, "_bmad", "custom", `${skill}.toml`)), false, `${skill} override deleted`);
  assert.equal(text(repo, "_bmad/custom/config.toml"), CORE_TOML, "only the g33 table, its comment and the separating blank line go");
  assert.equal(text(repo, "_bmad/config.yaml"), CORE_YAML, "only the g33 section goes");
  assert.equal(existsSync(join(repo, "_bmad", "g33")), false);
  assert.equal(existsSync(join(repo, "_bmad", "_config", "g33-mapping.json")), false);
  assert.equal(text(repo, "_bmad/_config/manifest.yaml"), MANIFEST_AFTER, "the module entry goes, a neighbouring comment stays");
  assert.equal(text(repo, "_bmad/_config/bmad-help.csv"), CSV_HEAD + CSV_BMM, "the four g33 rows go, other rows are byte-identical");
  assert.equal(text(repo, ".project.json"), `${JSON.stringify(PROJECT_AFTER, null, 2)}\n`, "bmad.companion goes, the empty bmad block goes, formatting convention kept");
  const skills = JSON.parse(text(repo, ".agents/skills.json")) as { skills: string[] };
  assert.deepEqual(skills.skills, ["keep-me"], "skillex deselected the g33 skill and kept the rest");
  assert.equal(lstatSyncOrNull(join(repo, ".agents", "skills", SKILL)), null, "the skill link is gone");
  assert.ok(result.changedFiles.some((path) => path.endsWith(".agents/skills.json")), "skills.json is reported changed");
  assert.equal((await auditOf(retire, repo)).status, "pass", "the re-audit passes");
  console.log("PASS full footprint removed");
}
function lstatSyncOrNull(path: string) { try { return lstatSync(path); } catch { return null; } }

// ---- bmad (non-empty) keeps the rest of the block --------------------------------------------------------------
{
  const repo = g33Repo("bmad-block");
  put(join(repo, ".project.json"), `${JSON.stringify({ ...PROJECT_BEFORE, bmad: { ...PROJECT_BEFORE.bmad, other: 1 } }, null, 2)}\n`);
  const result = await migrateOf(retire, repo);
  assert.equal(result.status, "applied", JSON.stringify(result));
  assert.deepEqual(JSON.parse(text(repo, ".project.json")), { ...PROJECT_AFTER, bmad: { other: 1 } }, "a bmad block with other keys keeps them");
  console.log("PASS bmad block with other keys is kept");
}

// ---- a hand-edited override: stripped when unambiguous, a conflict otherwise --------------------------------------
{
  const [prepend, fact] = OVERRIDES["bmad-build"]!;
  const userEdited = `# g33 team override for bmad-build (supported customize.toml keys only).
# Sparse: scalars would replace defaults; arrays append in order.

[workflow]

activation_steps_prepend = [
  "${prepend}",
  "Read docs/RUNBOOK.md first.",
]

activation_steps_append = []

persistent_facts = [
  "${fact}",
]
`;
  const reworded = override("bmad-prd", "Consult the g33 owner map and also my own notes before producing PRD artifacts.", OVERRIDES["bmad-prd"]![1]);
  const repo = g33Repo("edited", { overrides: { "bmad-build": userEdited, "bmad-prd": reworded } });
  const before = snapshot(repo);
  const plan = planG33Retirement(repo);
  assert.equal(plan.conflicts.length, 1);
  assert.match(plan.conflicts[0]!, /_bmad\/custom\/bmad-prd\.toml/, "the conflict names the file");

  const result = await migrateOf(retire, repo);
  assert.equal(result.status, "partial", JSON.stringify(result));
  assert.ok(result.details.some((line) => line.startsWith("conflict:") && line.includes("bmad-prd.toml")), result.details.join("\n"));
  assert.equal(text(repo, "_bmad/custom/bmad-prd.toml"), reworded, "the conflicting file is left byte-identical");
  const kept = text(repo, "_bmad/custom/bmad-build.toml");
  assert.ok(kept.includes("Read docs/RUNBOOK.md first."), "the hand-written line survives");
  assert.ok(!/g33/.test(kept), "every g33 line is stripped");
  assert.equal(existsSync(join(repo, "_bmad", "custom", "bmad-spec.toml")), false, "an untouched g33 override is still deleted");
  assert.notDeepEqual(snapshot(repo), before);
  const again = await auditOf(retire, repo);
  assert.equal(again.status, "warn");
  assert.equal(again.fixable, false, "only the conflict is left, and a rerun cannot fix it");
  assert.ok(again.details.some((line) => line.includes("bmad-prd.toml")));

  // Only conflicts: nothing is written and the result says so.
  const frozen = snapshot(repo);
  const blocked = await migrateOf(retire, repo);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.wroteNothing, true);
  assert.deepEqual(snapshot(repo), frozen, "a conflict-only run writes nothing");
  console.log("PASS hand-edited override: stripped when unambiguous, conflict (partial, file named) otherwise");
}

// ---- config.toml: a [modules.g33.*] subtable or a foreign table is a conflict, never guessed at ------------------
{
  const repo = g33Repo("foreign");
  put(join(repo, "_bmad", "custom", "config.toml"), `${CORE_TOML}\n[modules.g33]\ncode = "someone-else"\n`);
  const plan = planG33Retirement(repo);
  assert.ok(plan.conflicts.some((line) => line.includes("custom/config.toml") && line.includes("not the g33 installer's table")), plan.conflicts.join("\n"));
  const sub = g33Repo("subtable");
  put(join(sub, "_bmad", "custom", "config.toml"), `${CORE_TOML}${G33_TOML}\n[modules.g33.extra]\nx = 1\n`);
  assert.ok(planG33Retirement(sub).conflicts.some((line) => line.includes("subtable")));
  console.log("PASS foreign or sub g33 tables are conflicts");
}

// ---- config.toml: the operator's comments after the g33 table stay ------------------------------------------------
{
  const repo = g33Repo("toml-comments");
  const path = join(repo, "_bmad", "custom", "config.toml");
  put(path, `${CORE_TOML}${G33_TOML}\n# my note about the next table\n[modules.extra]\nkeep = 1\n`);
  const edit = planG33Retirement(repo).edits.find((item) => item.path === path);
  assert.equal(edit?.text, `${CORE_TOML}\n# my note about the next table\n[modules.extra]\nkeep = 1\n`);
  const tail = g33Repo("toml-tail-comment");
  const tailPath = join(tail, "_bmad", "custom", "config.toml");
  put(tailPath, `${CORE_TOML}${G33_TOML}# operator trailer\n`);
  assert.equal(planG33Retirement(tail).edits.find((item) => item.path === tailPath)?.text, `${CORE_TOML}\n# operator trailer\n`);
  console.log("PASS config.toml comments around the g33 table are kept");
}

// ---- idempotent ---------------------------------------------------------------------------------------------------
{
  const repo = g33Repo("idem");
  assert.equal((await migrateOf(retire, repo)).status, "applied");
  const settled = snapshot(repo);
  const second = await migrateOf(retire, repo);
  assert.equal(second.status, "noop", JSON.stringify(second));
  assert.deepEqual(second.changedFiles, []);
  assert.deepEqual(snapshot(repo), settled, "a second run changes nothing");
  assert.equal((await auditOf(retire, repo)).status, "pass");
  console.log("PASS idempotent");
}

// ---- dry run writes nothing -------------------------------------------------------------------------------------
{
  const repo = g33Repo("dry");
  const before = snapshot(repo);
  const result = await migrateOf(retire, repo, true);
  assert.equal(result.status, "applied", JSON.stringify(result));
  assert.ok(result.changedFiles.length >= 10, `the plan lists what it would change: ${result.changedFiles.join(", ")}`);
  assert.ok(result.details.some((line) => line.includes("bmad-help.csv")));
  assert.deepEqual(snapshot(repo), before, "a dry run writes nothing, not even through skillex");
  assert.equal((await auditOf(retire, repo)).status, "warn");
  console.log("PASS dry run writes nothing");
}

// ---- a repo with no footprint passes -------------------------------------------------------------------------
{
  const repo = join(scratch, "clean");
  put(join(repo, "_bmad", "custom", "config.toml"), CORE_TOML);
  put(join(repo, "_bmad", "custom", "bmad-build.toml"), "[workflow]\nactivation_steps_prepend = [\"mine\"]\n");
  put(join(repo, "_bmad", "config.yaml"), CORE_YAML);
  put(join(repo, ".project.json"), `${JSON.stringify({ project_id: "c", bmad: { companion: undefined } }, null, 2)}\n`);
  const before = snapshot(repo);
  const finding = await auditOf(retire, repo);
  assert.equal(finding.status, "pass");
  assert.equal(finding.summary, "No g33 footprint");
  assert.equal((await migrateOf(retire, repo)).status, "noop");
  assert.deepEqual(snapshot(repo), before);
  const bare = join(scratch, "bare");
  mkdirSync(bare, { recursive: true });
  assert.equal((await auditOf(retire, bare)).status, "pass", "a directory with no BMAD at all passes");
  console.log("PASS no-footprint repo passes; a user override without g33 is left alone");
}

// ---- skillex refusal is partial, never a raw edit of skills.json ---------------------------------------------------
{
  const repo = g33Repo("noskillex");
  const kept = process.env.PJ_SKILLS_REGISTRY_ROOT;
  process.env.PJ_SKILLS_REGISTRY_ROOT = join(scratch, "no-such-catalog");
  try {
    const result = await migrateOf(retire, repo);
    assert.equal(result.status, "partial", JSON.stringify(result));
    assert.ok(result.details.some((line) => line.includes(`pj skills disable skill ${SKILL}`)), result.details.join("\n"));
    assert.ok((JSON.parse(text(repo, ".agents/skills.json")) as { skills: string[] }).skills.includes(SKILL), "skills.json is not edited behind skillex's back");
    assert.equal(existsSync(join(repo, "_bmad", "g33")), false, "the rest of the footprint is still removed");
    assert.equal((await auditOf(retire, repo)).status, "warn", "the unfinished deselect stays visible");
  } finally { process.env.PJ_SKILLS_REGISTRY_ROOT = kept; }
  console.log("PASS a skillex refusal is partial with the exact remedy");
}

// ---- a real skill directory or a foreign link is a conflict -----------------------------------------------------
{
  const real = g33Repo("realdir", { skipLink: true });
  put(join(real, ".agents", "skills", SKILL, "SKILL.md"), "mine\n");
  assert.ok(planG33Retirement(real).conflicts.some((line) => line.includes(`skills/${SKILL}`) && line.includes("real directory")));
  const foreign = g33Repo("foreignlink", { skipLink: true });
  put(join(scratch, "elsewhere", "thing", "SKILL.md"), "x\n");
  symlinkSync(join(scratch, "elsewhere", "thing"), join(foreign, ".agents", "skills", SKILL));
  assert.ok(planG33Retirement(foreign).conflicts.some((line) => line.includes("does not point into the skill catalog")));
  console.log("PASS non-catalog skill entries are conflicts");
}

// ---- bmad.integrity -------------------------------------------------------------------------------------------------
function installedRepo(name: string): { repo: string; files: Record<string, string> } {
  const repo = join(scratch, `${name}-${counter++}`);
  const files: Record<string, string> = {
    "skills/bmad-alpha/SKILL.md": "# alpha\n",
    "skills/bmad-alpha/scripts/run.py": "print('alpha')\n",
    "skills/bmad-beta/SKILL.md": "# beta\n",
    "skills/bmad-beta/templates/t.md": "template\n",
  };
  const csvq = (value: string) => `"${value}"`;
  const manifestRows = Object.entries(files).map(([path, body]) => `${csvq("file")},${csvq(path)},${csvq("core")},${csvq(`core/${path.replace(/^skills\//, "")}`)},${csvq(sha(body))}`);
  // A compiled file the manifest lists but Python rewrites: never judged.
  manifestRows.push(`${csvq("file")},${csvq("x")},${csvq("core")},${csvq("core/bmad-alpha/scripts/__pycache__/run.cpython-312.pyc")},${csvq(sha("pyc"))}`);
  put(join(repo, "_bmad", "_config", "files-manifest.csv"), `type,name,module,path,hash\n${manifestRows.join("\n")}\n`);
  put(join(repo, "_bmad", "_config", "skill-manifest.csv"), `canonicalId,name,description,module,path\n${["bmad-alpha", "bmad-beta"].map((id) => `${csvq(id)},${csvq(id)},${csvq("d")},${csvq("core")},${csvq(`_bmad/core/${id}/SKILL.md`)}`).join("\n")}\n`);
  for (const [path, body] of Object.entries(files)) put(join(repo, ".agents", path), body);
  mkdirSync(join(repo, ".agents", "skills", "bmad-alpha", "scripts", "__pycache__"), { recursive: true });
  writeFileSync(join(repo, ".agents", "skills", "bmad-alpha", "scripts", "__pycache__", "run.cpython-312.pyc"), "different bytes");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  symlinkSync("../.agents/skills", join(repo, ".claude", "skills"), "dir");
  return { repo, files };
}
const stubScaffold = (calls: Array<{ dryRun: boolean; id: string; version?: string }>, effect: (ctx: Context) => void, status: MigrationRuleResult["status"] = "noop"): RecipeOwnedCheck => ({
  id: "bmad.scaffold", title: "BMAD modules/docs scaffold",
  audit: () => ({ id: "bmad.scaffold", title: "BMAD modules/docs scaffold", status: "pass", summary: "ok", details: [], fixable: true }),
  migrate: (ctx: Context, finding: AuditFinding) => {
    calls.push({ dryRun: ctx.dryRun, id: finding.id, version: ctx.bmadInstallerVersion });
    if (!ctx.dryRun) effect(ctx);
    return { id: finding.id, title: finding.title, status, summary: "ran the pinned installer", changedFiles: [], details: ["Would run: npx bmad-method@6.12.1 install"] };
  },
});
const semver = (a: string, b: string): number => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let index = 0; index < 3; index++) if (x![index] !== y![index]) return x![index]! - y![index]!;
  return 0;
};
const integrityOf = (scaffold: RecipeOwnedCheck, installed = "6.12.1") =>
  createBmadIntegrityCheck(scaffold, { pin: "6.12.1", installedVersion: () => installed, verifiedVersions: ["6.12.1", "6.12.4"], compareVersions: semver });

{
  const { repo } = installedRepo("integrity-clean");
  const before = snapshot(repo);
  const report = inspectBmadIntegrity(repo);
  assert.deepEqual([report.mismatched, report.missing, report.checked], [[], [], 4], "compiled bytecode is not judged; the four installed files are checked once despite the .claude alias");
  const finding = await auditOf(integrityOf(stubScaffold([], () => {})), repo);
  assert.equal(finding.status, "pass");
  assert.deepEqual(snapshot(repo), before, "the audit is read-only");

  // A mismatched file and a missing file are flagged, with a count and the paths.
  const drifted = installedRepo("integrity-drift");
  writeFileSync(join(drifted.repo, ".agents", "skills", "bmad-alpha", "SKILL.md"), "# alpha, edited\n");
  writeFileSync(join(drifted.repo, ".agents", "skills", "bmad-beta", "templates", "t.md"), "tampered\n");
  const bad = await auditOf(integrityOf(stubScaffold([], () => {})), drifted.repo);
  assert.equal(bad.status, "warn");
  assert.equal(bad.fixable, true);
  assert.match(bad.summary, /^2 installed BMAD skill file\(s\) differ from files-manifest\.csv \(2 changed, 0 missing\) in 2 skill\(s\)$/);
  assert.ok(bad.details.includes(".agents/skills/bmad-alpha/SKILL.md"), bad.details.join("\n"));
  assert.ok(bad.details.includes(".agents/skills/bmad-beta/templates/t.md"));
  const gone = installedRepo("integrity-missing");
  unlinkSync(join(gone.repo, ".agents", "skills", "bmad-alpha", "scripts", "run.py"));
  const missing = inspectBmadIntegrity(gone.repo);
  assert.deepEqual(missing.missing, [".agents/skills/bmad-alpha/scripts/run.py"]);

  // PJAN-39: a skill no root holds at all is drift too (a deleted copy, a fresh clone), not a silent pass.
  const deleted = installedRepo("integrity-deleted");
  rmTree(join(deleted.repo, ".agents", "skills", "bmad-beta"));
  assert.deepEqual(inspectBmadIntegrity(deleted.repo).absent, [".agents/skills/bmad-beta"]);
  const deletedFinding = await auditOf(integrityOf(stubScaffold([], () => {})), deleted.repo);
  assert.equal(deletedFinding.status, "warn");
  assert.equal(deletedFinding.summary, "1 BMAD skill(s) the install lists are not installed here");
  const cloned = installedRepo("integrity-cloned");
  rmTree(join(cloned.repo, ".agents"));
  assert.deepEqual(inspectBmadIntegrity(cloned.repo).absent, [".agents/skills/bmad-alpha", ".agents/skills/bmad-beta"]);

  // A skill that is a link (skillex-owned) is not the installer's to judge.
  const linked = installedRepo("integrity-linked");
  rmTree(join(linked.repo, ".agents", "skills", "bmad-beta"));
  symlinkSync(join(catalog, "all-skills", "keep-me"), join(linked.repo, ".agents", "skills", "bmad-beta"));
  assert.deepEqual(inspectBmadIntegrity(linked.repo).mismatched, []);
  assert.deepEqual(inspectBmadIntegrity(linked.repo).absent, []);

  // PJAN-39: a root that cannot be read is unknown, so nothing in it is called absent or offered a repair.
  const cyclic = installedRepo("integrity-cyclic");
  rmTree(join(cyclic.repo, ".agents", "skills"));
  symlinkSync("skills", join(cyclic.repo, ".agents", "skills"));
  assert.deepEqual(inspectBmadIntegrity(cyclic.repo).absent, []);
  const cyclicFinding = await auditOf(integrityOf(stubScaffold([], () => {})), cyclic.repo);
  assert.equal(cyclicFinding.status, "warn");
  assert.equal(cyclicFinding.fixable, false);
  assert.match(cyclicFinding.summary, /cannot read \.agents\/skills \(ELOOP\)/);

  // No install record: nothing to compare.
  const none = join(scratch, "integrity-none");
  mkdirSync(none, { recursive: true });
  assert.equal((await auditOf(integrityOf(stubScaffold([], () => {})), none)).status, "skip");
  console.log("PASS integrity audit: clean passes, byte-mismatched and missing files are flagged, links and bytecode are not judged");
}
{
  // The repair is bmad.scaffold's own migrate (one pinned installer invocation), relabeled.
  const { repo, files } = installedRepo("integrity-fix");
  writeFileSync(join(repo, ".agents", "skills", "bmad-alpha", "SKILL.md"), "stale\n");
  const calls: Array<{ dryRun: boolean; id: string; version?: string }> = [];
  const fixes = integrityOf(stubScaffold(calls, (ctx) => writeFileSync(join(ctx.repoRoot, ".agents", "skills", "bmad-alpha", "SKILL.md"), files["skills/bmad-alpha/SKILL.md"]!)));

  const dry = await migrateOf(fixes, repo, true);
  assert.deepEqual(calls, [{ dryRun: true, id: "bmad.scaffold", version: "6.12.1" }], "the dry run asks the scaffold repair for its plan, at the pin");
  assert.equal(dry.id, "bmad.integrity");
  assert.equal(dry.status, "applied");
  assert.ok(dry.changedFiles.some((path) => path.endsWith(".agents/skills/bmad-alpha/SKILL.md")));
  assert.equal(text(repo, ".agents/skills/bmad-alpha/SKILL.md"), "stale\n", "a dry run restores nothing");

  const real = await migrateOf(fixes, repo);
  assert.deepEqual(calls.at(-1), { dryRun: false, id: "bmad.scaffold", version: "6.12.1" });
  assert.equal(real.status, "applied", JSON.stringify(real));
  assert.equal(real.id, "bmad.integrity");
  assert.equal((await auditOf(fixes, repo)).status, "pass");
  const again = await migrateOf(fixes, repo);
  assert.equal(again.status, "noop", "nothing left to repair: the installer is not run again");
  assert.equal(calls.length, 2);

  // An installer that leaves the drift behind is partial, never claimed fixed.
  const stuck = installedRepo("integrity-stuck");
  writeFileSync(join(stuck.repo, ".agents", "skills", "bmad-alpha", "SKILL.md"), "stale\n");
  const partial = await migrateOf(integrityOf(stubScaffold([], () => {})), stuck.repo);
  assert.equal(partial.status, "partial");
  assert.match(partial.summary, /still differ after the installer ran/);
  console.log("PASS integrity migrate: reuses scaffold's pinned installer path, dry run restores nothing, a no-op repair is partial");
}
{
  // The repair runs the version that wrote files-manifest.csv, never a silent downgrade to the pin.
  const stale = (name: string) => {
    const made = installedRepo(name);
    writeFileSync(join(made.repo, ".agents", "skills", "bmad-alpha", "SKILL.md"), "stale\n");
    return made;
  };

  // Newer than the pin but verified (gruvato: 6.12.4 over pin 6.12.1): repaired at 6.12.4.
  const verified = stale("integrity-verified-newer");
  const calls: Array<{ dryRun: boolean; id: string; version?: string }> = [];
  const atInstalled = integrityOf(stubScaffold(calls, (ctx) => writeFileSync(join(ctx.repoRoot, ".agents", "skills", "bmad-alpha", "SKILL.md"), verified.files["skills/bmad-alpha/SKILL.md"]!)), "6.12.4");
  const finding = await auditOf(atInstalled, verified.repo);
  assert.equal(finding.fixable, true);
  assert.ok(finding.details.some((line) => /repairs with the installed BMAD 6\.12\.4/.test(line)), finding.details.join("\n"));
  assert.ok(finding.details.some((line) => /bmad-method@6\.12\.4 installer/.test(line)), finding.details.join("\n"));
  const dry = await migrateOf(atInstalled, verified.repo, true);
  assert.equal(dry.status, "applied");
  assert.match(dry.summary, /bmad-method@6\.12\.4/);
  const fixed = await migrateOf(atInstalled, verified.repo);
  assert.equal(fixed.status, "applied", JSON.stringify(fixed));
  assert.deepEqual(calls.map((call) => call.version), ["6.12.4", "6.12.4"], "the installer runs at the installed version, dry and real");

  // Newer than the pin and unverified: refused before any write, and not fixable, so --all leaves it.
  const unverified = stale("integrity-unverified-newer");
  const none: Array<{ dryRun: boolean; id: string; version?: string }> = [];
  const refuses = integrityOf(stubScaffold(none, () => assert.fail("the installer must not run")), "6.13.0");
  const warn = await auditOf(refuses, unverified.repo);
  assert.equal(warn.status, "warn");
  assert.equal(warn.fixable, false);
  assert.ok(warn.details.some((line) => /newer than the pinned installer 6\.12\.1 .* would downgrade it/.test(line)), warn.details.join("\n"));
  const before = snapshot(unverified.repo);
  const blocked = await migrateOf(refuses, unverified.repo);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.wroteNothing, true);
  assert.deepEqual(none, [], "no installer call");
  assert.deepEqual(snapshot(unverified.repo), before);

  // Behind the pin and unverified: the pin (an upgrade, bmad.version's own direction), said out loud.
  const older = stale("integrity-unverified-older");
  const upCalls: Array<{ dryRun: boolean; id: string; version?: string }> = [];
  const upgrades = integrityOf(stubScaffold(upCalls, () => {}), "6.11.0");
  const up = await auditOf(upgrades, older.repo);
  assert.equal(up.fixable, true);
  assert.ok(up.details.some((line) => /behind the pinned installer 6\.12\.1 .* upgrades it to the pin/.test(line)), up.details.join("\n"));
  await migrateOf(upgrades, older.repo, true);
  assert.deepEqual(upCalls.map((call) => call.version), ["6.12.1"]);
  console.log("PASS integrity repair version: the installed verified version, never a downgrade to the pin");
}

// ---- wiring: retire runs before scaffold/version, integrity after version --------------------------------------
{
  const ids = createBmadChecks().map((check) => check.id);
  const at = (id: string) => ids.indexOf(id);
  assert.equal(ids[0], "bmad.g33-retire", "retire is first");
  assert.ok(at("bmad.g33-retire") < at("bmad.scaffold") && at("bmad.g33-retire") < at("bmad.version"));
  assert.ok(at("bmad.integrity") > at("bmad.version") && at("bmad.integrity") > at("bmad.scaffold"), ids.join(","));
  assert.equal(new Set(ids).size, ids.length, "every rule id is unique");
  console.log("PASS wiring order");
}
{
  // The real bmad.scaffold plans its installer at ctx.bmadInstallerVersion, and at the pin without it.
  const scaffold = createBmadChecks().find((check) => check.id === "bmad.scaffold")!;
  const repo = join(scratch, `scaffold-version-${counter++}`);
  mkdirSync(repo, { recursive: true });
  const saved = process.env.PJ_BMAD_INSTALLER;
  delete process.env.PJ_BMAD_INSTALLER;
  try {
    const finding = await scaffold.audit(ctxFor(repo, true));
    const planned = async (version?: string) =>
      (await scaffold.migrate({ ...ctxFor(repo, true), ...(version ? { bmadInstallerVersion: version } : {}) }, finding)).details.find((line) => line.startsWith("Would run: "));
    assert.match((await planned("6.12.4")) ?? "", /bmad-method@6\.12\.4 install/);
    assert.match((await planned()) ?? "", /bmad-method@6\.12\.1 install/);

    // PJAN-39: an install with a gap is repaired at the version it records, never downgraded to the pin.
    const recorded = async (version: string) => {
      const made = join(scratch, `scaffold-recorded-${counter++}`);
      mkdirSync(join(made, "_bmad", "_config"), { recursive: true });
      writeFileSync(join(made, "_bmad", "_config", "manifest.yaml"), `installation:\n  version: ${version}\nmodules:\n  - name: core\n    version: ${version}\n    source: built-in\n`);
      const before = snapshot(made);
      const real = await scaffold.migrate(ctxFor(made, true), await scaffold.audit(ctxFor(made, true)));
      assert.deepEqual(snapshot(made), before, "a dry run writes nothing");
      return { made, before, real };
    };
    const newer = await recorded("6.12.4");
    assert.ok(newer.real.details.some((line) => /^Would run: .*bmad-method@6\.12\.4 install/.test(line)), newer.real.details.join("\n"));
    const older = await recorded("6.11.0");
    assert.ok(older.real.details.some((line) => /^Would run: .*bmad-method@6\.12\.1 install/.test(line)), older.real.details.join("\n"));
    const unverified = await recorded("6.99.0");
    assert.equal(unverified.real.status, "blocked");
    assert.match(unverified.real.summary, /newer than the pinned installer/);
    const refused = await scaffold.migrate(ctxFor(unverified.made), await scaffold.audit(ctxFor(unverified.made)));
    assert.equal(refused.status, "blocked");
    assert.equal(refused.wroteNothing, true);
    assert.deepEqual(snapshot(unverified.made), unverified.before, "a refused repair writes nothing");

    // PJAN-39: a healthy scaffold never launches the installer (it used to rewrite the tree and report a noop).
    const healthy = join(scratch, `scaffold-healthy-${counter++}`);
    const put = (rel: string, body: string) => { mkdirSync(dirname(join(healthy, rel)), { recursive: true }); writeFileSync(join(healthy, rel), body); };
    put("_bmad/_config/manifest.yaml", "installation:\n  version: 6.12.4\nmodules:\n  - name: core\n    version: 6.12.4\n    source: built-in\n");
    put("_bmad/config.toml", `[core]\nproject_name = ${JSON.stringify(basename(healthy))}\n`);
    put("_bmad/core/config.yaml", `project_name: ${basename(healthy)}\n`);
    put("_bmad/scripts/resolve_config.py", "# resolver\n");
    put("_bmad/scripts/config_utils.py", "# utils\n");
    const ran = join(scratch, `installer-ran-${counter++}`);
    const fake = join(scratch, `fake-installer-${counter++}.sh`);
    writeFileSync(fake, `#!/bin/sh\ntouch ${JSON.stringify(ran)}\n`, { mode: 0o755 });
    process.env.PJ_BMAD_INSTALLER = fake;
    const clean = await scaffold.audit(ctxFor(healthy));
    assert.equal(clean.status, "pass", clean.details.join("\n"));
    const untouched = snapshot(healthy);
    assert.equal((await scaffold.migrate(ctxFor(healthy), clean)).status, "noop");
    assert.equal(existsSync(ran), false, "the installer is not launched");
    assert.deepEqual(snapshot(healthy), untouched);
    // Positive control: a version bmad.integrity names still runs it.
    await scaffold.migrate({ ...ctxFor(healthy), bmadInstallerVersion: "6.12.4" }, clean);
    assert.equal(existsSync(ran), true, "a named version still runs the installer");
  } finally {
    if (saved === undefined) delete process.env.PJ_BMAD_INSTALLER; else process.env.PJ_BMAD_INSTALLER = saved;
  }
  console.log("PASS bmad.scaffold installs at ctx.bmadInstallerVersion, else the recorded version, else the pin");
}
