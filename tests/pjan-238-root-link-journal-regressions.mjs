import "./helpers/hermetic-suite.mjs";
// PJAN-238: PJAN-138 restores replaced legacy skill-root links when the sync
// FAILS, but a process killed after the unlink and before the sync ends (Ctrl-C,
// SIGKILL, OOM) never reaches that code. A durable restore journal under the
// XDG state dir is written before each unlink and replayed by the next run.
//
// Real temp repo, the real bundled Skillex core against a real temp catalog, and
// real child `pj migrate` processes (dist/index.js). A --require preload patches
// fs.unlinkSync to SIGKILL the child right after it removes the first legacy
// link under .agents/skills, which is exactly the window the ticket names.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "dist", "index.js");
const skill = (name, body = "") => `---\nname: ${name}\ndescription: Fixture ${name}\n---\n# ${name}\n${body}`;
function put(path, content) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); }

function fixture() {
  const base = realpathSync(hermeticScratch("pjan-238"));
  const project = join(base, "project"), home = join(base, "home"), catalog = join(base, "registry"), state = join(base, "state");
  for (const path of [project, home, state, join(catalog, "all-skills"), join(catalog, "sets"), join(catalog, "packs")]) mkdirSync(path, { recursive: true });
  for (const name of ["alpha", "beta"]) put(join(catalog, "all-skills", name, "SKILL.md"), skill(name));
  put(join(home, ".agents", "skills.json"), '{"inherit_global":false,"skills":[]}\n');
  put(join(project, ".agents", "skills.json"), `${JSON.stringify({ inherit_global: false, skills: ["alpha", "beta"] })}\n`);
  put(join(project, "mise.toml"), '[env]\n_.path = [".mise/scripts"]\n');
  const killer = join(base, "kill-after-unlink.cjs");
  writeFileSync(killer, `const fs = require("node:fs");
const real = fs.unlinkSync;
fs.unlinkSync = function (path, ...rest) {
  const result = real.call(this, path, ...rest);
  if (String(path).includes(".agents/skills/")) process.kill(process.pid, "SIGKILL");
  return result;
};
require("node:module").syncBuiltinESMExports();
`);
  const env = hermeticEnv({ HOME: home, XDG_STATE_HOME: state, PJ_SKILLS_REGISTRY_ROOT: catalog, NO_COLOR: "1", GIT_CEILING_DIRECTORIES: "/tmp" });
  const pj = (args, { kill = false } = {}) => spawnSync(process.execPath, [...(kill ? ["--require", killer] : []), cli, "migrate", ...args, project],
    { cwd: base, env, encoding: "utf8", timeout: 120000 });
  // As in PJAN-138's fixture: mise.config-root first, so the skill roots are in the shape skills.project-manifest expects.
  const setup = pj(["mise.config-root"]);
  assert.equal(setup.status, 0, `fixture setup failed: ${setup.stdout}${setup.stderr}`);
  const R = join(project, ".agents", "skills");
  mkdirSync(R, { recursive: true });
  const outside = join(base, "legacy-checkout", "skills", "alpha");
  put(join(outside, "SKILL.md"), skill("alpha", "older copy\n"));
  symlinkSync(outside, join(R, "alpha"));
  symlinkSync("../../../removed/beta", join(R, "beta"));
  const journal = join(state, "pjangler", "skill-root-restore", `${createHash("sha256").update(realpathSync(project)).digest("hex")}.json`);
  return { base, project, R, outside, journal, pj, close: () => rmSync(base, { recursive: true, force: true }) };
}

const linkText = (path) => { try { return readlinkSync(path); } catch { return undefined; } };
const journalsLeft = (f) => { try { return readdirSync(dirname(f.journal)); } catch { return []; } };

test("a pj migrate killed after a legacy link was unlinked gets it back on the next run, exact text", async (t) => {
  const f = fixture(); t.after(f.close);
  const killed = f.pj(["skills.project-manifest"], { kill: true });
  assert.equal(killed.signal, "SIGKILL", `the child must die in the unlink window: ${killed.status} ${killed.stdout}${killed.stderr}`);
  const gone = ["alpha", "beta"].filter((name) => linkText(join(f.R, name)) === undefined);
  assert.ok(gone.length >= 1, "the kill really did lose a legacy link");
  assert.ok(existsSync(f.journal), "the journal was written before the unlink");
  assert.ok(!f.journal.startsWith(f.project), "the journal is host state, never inside the repo");

  // A dry run reports the pending restore and writes nothing.
  const dry = f.pj(["skills.project-manifest", "--dry-run"]);
  assert.match(dry.stdout + dry.stderr, /would restore legacy link \.agents\/skills\/\w+ -> .*earlier pjangler run was interrupted/, dry.stdout + dry.stderr);
  assert.ok(existsSync(f.journal), "a dry run leaves the journal");
  for (const name of gone) assert.equal(linkText(join(f.R, name)), undefined, "a dry run restores nothing");

  // The next real run replays the journal, then converges on the catalog skills.
  const next = f.pj(["skills.project-manifest"]);
  const text = next.stdout + next.stderr;
  assert.equal(next.status, 0, text);
  assert.match(text, /restored legacy link \.agents\/skills\/\w+ -> .*earlier pjangler run was interrupted/, text);
  assert.ok(!existsSync(f.journal), "a successful sync leaves no restore journal");
  assert.deepEqual(journalsLeft(f), []);
  assert.equal(realpathSync(join(f.R, "alpha")), realpathSync(join(f.base, "registry", "all-skills", "alpha")));
  assert.equal(realpathSync(join(f.R, "beta")), realpathSync(join(f.base, "registry", "all-skills", "beta")));
});

test("replay recreates each unlinked link with its exact text, outside and dangling alike", async (t) => {
  const f = fixture(); t.after(f.close);
  assert.equal(f.pj(["skills.project-manifest"], { kill: true }).signal, "SIGKILL");
  // Deselect both skills: nothing collides any more, so the next sync replaces nothing and the
  // links that survive are exactly what the replay put back.
  put(join(f.project, ".agents", "skills.json"), `${JSON.stringify({ inherit_global: false, skills: [] })}\n`);
  const next = f.pj(["skills.project-manifest"]);
  assert.equal(next.status, 0, next.stdout + next.stderr);
  assert.equal(linkText(join(f.R, "alpha")), f.outside, "the outside legacy link is back, same text");
  assert.equal(linkText(join(f.R, "beta")), "../../../removed/beta", "the dangling legacy link is back, same text");
  assert.ok(!existsSync(f.journal), "the replayed journal is gone");
});

test("a run killed again after a replay keeps the links recoverable", async (t) => {
  const f = fixture(); t.after(f.close);
  assert.equal(f.pj(["skills.project-manifest"], { kill: true }).signal, "SIGKILL");
  assert.equal(f.pj(["skills.project-manifest"], { kill: true }).signal, "SIGKILL");
  assert.ok(existsSync(f.journal));
  const ok = f.pj(["skills.project-manifest"]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.ok(!existsSync(f.journal));
  assert.equal(realpathSync(join(f.R, "alpha")), realpathSync(join(f.base, "registry", "all-skills", "alpha")));
  assert.equal(realpathSync(join(f.R, "beta")), realpathSync(join(f.base, "registry", "all-skills", "beta")));
});

test("replay never removes a real file or directory and spends the entry", async (t) => {
  const f = fixture(); t.after(f.close);
  assert.equal(f.pj(["skills.project-manifest"], { kill: true }).signal, "SIGKILL");
  const gone = ["alpha", "beta"].find((name) => linkText(join(f.R, name)) === undefined);
  assert.ok(gone);
  put(join(f.R, gone, "SKILL.md"), "operator wrote a real directory here\n");
  const next = f.pj(["skills.project-manifest"]);
  assert.match(next.stdout + next.stderr, new RegExp(`could not restore legacy link \\.agents/skills/${gone} -> .*real directory`), next.stdout + next.stderr);
  assert.ok(!existsSync(f.journal), "the refused entry is not kept forever");
  assert.ok(lstatSync(join(f.R, gone)).isDirectory() || lstatSync(join(f.R, gone)).isSymbolicLink());
});

test("a sync that succeeds without interruption leaves no journal", async (t) => {
  const f = fixture(); t.after(f.close);
  const result = f.pj(["skills.project-manifest"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(!existsSync(f.journal));
  assert.deepEqual(journalsLeft(f), []);
});
