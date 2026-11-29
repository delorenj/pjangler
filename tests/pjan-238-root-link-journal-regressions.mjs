import "./helpers/hermetic-suite.mjs";
// PJAN-238: PJAN-138 restores replaced legacy skill-root links when the sync
// FAILS, but a process killed after the unlink and before the sync ends (Ctrl-C,
// SIGKILL, OOM) never reaches that code. A durable restore journal under the
// XDG state dir is written before each unlink and replayed by the next run.
//
// Real temp repo, the real bundled Skillex core against a real temp catalog, and
// real child `pj migrate` processes (dist/index.js). A --require preload patches
// fs.unlinkSync to SIGKILL the child right after it removes the Nth legacy
// link under .agents/skills (PJ_TEST_KILL_AFTER, default 1), which is exactly the
// window the ticket names.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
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
let unlinks = 0;
fs.unlinkSync = function (path, ...rest) {
  const result = real.call(this, path, ...rest);
  if (String(path).includes(".agents/skills/") && ++unlinks >= Number(process.env.PJ_TEST_KILL_AFTER || 1)) process.kill(process.pid, "SIGKILL");
  return result;
};
require("node:module").syncBuiltinESMExports();
`);
  const env = hermeticEnv({ HOME: home, XDG_STATE_HOME: state, PJ_SKILLS_REGISTRY_ROOT: catalog, NO_COLOR: "1", GIT_CEILING_DIRECTORIES: "/tmp" });
  // kill: SIGKILL the child after its Nth .agents/skills unlink. target: the repo path to hand pj (an alias, say).
  const pj = (args, { kill = 0, target = project } = {}) => spawnSync(process.execPath, [...(kill ? ["--require", killer] : []), cli, "migrate", ...args, target],
    { cwd: base, env: kill ? { ...env, PJ_TEST_KILL_AFTER: String(kill) } : env, encoding: "utf8", timeout: 120000 });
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
  const close = () => {
    for (const dir of [R, state, join(state, "skillex", "activations", "v2")]) { try { chmodSync(dir, 0o755); } catch {} }
    rmSync(base, { recursive: true, force: true });
  };
  return { base, project, home, state, R, outside, journal, pj, close };
}

const linkText = (path) => { try { return readlinkSync(path); } catch { return undefined; } };
const journalsLeft = (f) => { try { return readdirSync(dirname(f.journal)); } catch { return []; } };
const readJournal = (f) => JSON.parse(readFileSync(f.journal, "utf8"));
const out = (run) => run.stdout + run.stderr;
const catalogLink = (f, name) => realpathSync(join(f.base, "registry", "all-skills", name));
const walk = (dir, into = []) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    into.push(`${path} ${entry.isSymbolicLink() ? `-> ${readlinkSync(path)}` : entry.isDirectory() ? "dir" : readFileSync(path, "utf8")}`);
    if (entry.isDirectory()) walk(path, into);
  }
  return into.sort();
};
const unrootedJournalFiles = (f) => walk(f.project).filter((line) => /skill-root-restore|\.json\.tmp|\.pjan-restore-/.test(line));
const skipRoot = process.getuid?.() === 0 && "root ignores the read-only directory this failure needs";

test("a pj migrate killed after a legacy link was unlinked gets it back on the next run, exact text", async (t) => {
  const f = fixture(); t.after(f.close);
  const killed = f.pj(["skills.project-manifest"], { kill: 1 });
  assert.equal(killed.signal, "SIGKILL", `the child must die in the unlink window: ${killed.status} ${out(killed)}`);
  assert.equal(linkText(join(f.R, "alpha")), undefined, "the kill really did lose the first legacy link");
  assert.ok(existsSync(f.journal), "the journal was written before the unlink");
  assert.ok(!f.journal.startsWith(f.project), "the journal is host state, never inside the repo");
  assert.deepEqual(unrootedJournalFiles(f), [], "nothing journal-shaped in the working tree");

  // A dry run reports the pending restore and writes nothing: not the journal, not the repo.
  const journalBytes = readFileSync(f.journal, "utf8");
  const tree = walk(f.project);
  const dry = f.pj(["skills.project-manifest", "--dry-run"]);
  assert.match(out(dry), /would restore legacy link \.agents\/skills\/alpha -> .*earlier pjangler run was interrupted/, out(dry));
  assert.equal(readFileSync(f.journal, "utf8"), journalBytes, "a dry run leaves the journal byte for byte");
  assert.deepEqual(walk(f.project), tree, "a dry run writes nothing into the repo");
  assert.equal(linkText(join(f.R, "alpha")), undefined, "a dry run restores nothing");

  // The next real run replays the journal, then converges on the catalog skills.
  const next = f.pj(["skills.project-manifest"]);
  assert.equal(next.status, 0, out(next));
  assert.match(out(next), /restored legacy link \.agents\/skills\/alpha -> .*earlier pjangler run was interrupted/, out(next));
  assert.ok(!existsSync(f.journal), "a successful sync leaves no restore journal");
  assert.deepEqual(journalsLeft(f), []);
  assert.deepEqual(unrootedJournalFiles(f), []);
  assert.equal(realpathSync(join(f.R, "alpha")), catalogLink(f, "alpha"));
  assert.equal(realpathSync(join(f.R, "beta")), catalogLink(f, "beta"));
});

test("killed after the SECOND unlink, the journal holds both links and replay restores each with its exact text", async (t) => {
  const f = fixture(); t.after(f.close);
  assert.equal(f.pj(["skills.project-manifest"], { kill: 2 }).signal, "SIGKILL");
  assert.equal(linkText(join(f.R, "alpha")), undefined);
  assert.equal(linkText(join(f.R, "beta")), undefined, "both legacy links are gone");
  const journal = readJournal(f);
  assert.deepEqual(journal.links.map((entry) => [entry.path, entry.text]),
    [[join(".agents", "skills", "alpha"), f.outside], [join(".agents", "skills", "beta"), "../../../removed/beta"]],
    "the journal names every unlinked link with its link text, relative to the repo");
  // Deselect both skills: nothing collides any more, so the next sync replaces nothing and the
  // links that survive are exactly what the replay put back (a relative, dangling one included).
  put(join(f.project, ".agents", "skills.json"), `${JSON.stringify({ inherit_global: false, skills: [] })}\n`);
  const next = f.pj(["skills.project-manifest"]);
  assert.equal(next.status, 0, out(next));
  assert.equal(linkText(join(f.R, "alpha")), f.outside, "the outside legacy link is back, same text");
  assert.equal(linkText(join(f.R, "beta")), "../../../removed/beta", "the dangling relative legacy link is back, same text");
  assert.ok(!existsSync(f.journal), "the replayed journal is gone");
  assert.deepEqual(unrootedJournalFiles(f), []);
});

test("a run killed again after a replay re-journals the batch it was replacing, and the next run recovers", async (t) => {
  const f = fixture(); t.after(f.close);
  assert.equal(f.pj(["skills.project-manifest"], { kill: 2 }).signal, "SIGKILL");
  assert.equal(f.pj(["skills.project-manifest"], { kill: 1 }).signal, "SIGKILL");
  // The replay put both back; the new run journals its whole batch before the first unlink, then dies after alpha.
  assert.equal(linkText(join(f.R, "alpha")), undefined);
  assert.equal(linkText(join(f.R, "beta")), "../../../removed/beta", "the replayed link that was not yet unlinked is still there");
  assert.deepEqual(readJournal(f).links.map((entry) => [entry.path, entry.text]),
    [[join(".agents", "skills", "alpha"), f.outside], [join(".agents", "skills", "beta"), "../../../removed/beta"]],
    "the journal is the new run's batch, rewritten (not the old one appended to)");
  const ok = f.pj(["skills.project-manifest"]);
  assert.equal(ok.status, 0, out(ok));
  assert.ok(!existsSync(f.journal));
  assert.equal(realpathSync(join(f.R, "alpha")), catalogLink(f, "alpha"));
  assert.equal(realpathSync(join(f.R, "beta")), catalogLink(f, "beta"));
});

test("replay never removes a real file or directory and spends the entry", async (t) => {
  const f = fixture(); t.after(f.close);
  assert.equal(f.pj(["skills.project-manifest"], { kill: 1 }).signal, "SIGKILL");
  put(join(f.R, "alpha", "SKILL.md"), "operator wrote a real directory here\n");
  const next = f.pj(["skills.project-manifest"]);
  assert.match(out(next), /could not restore legacy link \.agents\/skills\/alpha -> .*real directory/, out(next));
  assert.ok(!existsSync(f.journal), "the refused entry is not kept forever");
  assert.ok(lstatSync(join(f.R, "alpha")).isDirectory() && !lstatSync(join(f.R, "alpha")).isSymbolicLink(), "still a real directory");
  assert.equal(readFileSync(join(f.R, "alpha", "SKILL.md"), "utf8"), "operator wrote a real directory here\n", "its content is untouched");
});

test("a sync that succeeds without interruption leaves no journal", async (t) => {
  const f = fixture(); t.after(f.close);
  const result = f.pj(["skills.project-manifest"]);
  assert.equal(result.status, 0, out(result));
  assert.ok(!existsSync(f.journal));
  assert.deepEqual(journalsLeft(f), []);
  assert.deepEqual(unrootedJournalFiles(f), []);
});

test("a journal that cannot be written stops the replacement: no journal, no unlink", async (t) => {
  const f = fixture(); t.after(f.close);
  // `state/pjangler` is a regular file, so the journal directory cannot be created.
  rmSync(join(f.state, "pjangler"), { recursive: true, force: true });
  writeFileSync(join(f.state, "pjangler"), "not a directory\n");
  const result = f.pj(["skills.project-manifest"], { kill: 1 });
  assert.notEqual(result.signal, "SIGKILL", "nothing was unlinked, so the kill hook never fired");
  assert.notEqual(result.status, 0, out(result));
  assert.match(out(result), /could not write the skill-root restore journal/, out(result));
  assert.equal(linkText(join(f.R, "alpha")), f.outside, "the legacy link is untouched");
  assert.equal(linkText(join(f.R, "beta")), "../../../removed/beta");
});

test("a replay that throws keeps its entries for the next run", { skip: skipRoot }, async (t) => {
  const f = fixture(); t.after(f.close);
  assert.equal(f.pj(["skills.project-manifest"], { kill: 2 }).signal, "SIGKILL");
  chmodSync(f.R, 0o555); // symlinkSync into it fails with EACCES
  const blocked = f.pj(["skills.project-manifest"]);
  assert.match(out(blocked), /could not restore legacy link \.agents\/skills\/alpha -> .*kept in the restore journal/, out(blocked));
  assert.ok(existsSync(f.journal), "a transient failure does not spend the journal");
  assert.deepEqual(readJournal(f).links.map((entry) => entry.path).sort(), [join(".agents", "skills", "alpha"), join(".agents", "skills", "beta")]);
  chmodSync(f.R, 0o755);
  // The blocked run left Skillex's own interrupted-activation state behind, so this sync may still
  // refuse further on; what matters here is that the replay now lands and the journal is spent.
  const next = f.pj(["skills.project-manifest"]);
  assert.match(out(next), /restored legacy link \.agents\/skills\/alpha/, out(next));
  assert.match(out(next), /restored legacy link \.agents\/skills\/beta/, out(next));
  assert.ok(!existsSync(f.journal));
  assert.equal(linkText(join(f.R, "alpha")), f.outside);
  assert.equal(linkText(join(f.R, "beta")), "../../../removed/beta");
});

test("a repo reached through a different path alias still replays its journal", async (t) => {
  const f = fixture(); t.after(f.close);
  const alias = join(f.base, "alias");
  symlinkSync(f.project, alias);
  assert.equal(f.pj(["skills.project-manifest"], { kill: 2, target: alias }).signal, "SIGKILL");
  assert.ok(existsSync(f.journal), "same repo, same journal, whichever path named it");
  const next = f.pj(["skills.project-manifest"]); // the real path this time
  assert.equal(next.status, 0, out(next));
  assert.match(out(next), /restored legacy link \.agents\/skills\/alpha -> .*earlier pjangler run was interrupted/, out(next));
  assert.match(out(next), /restored legacy link \.agents\/skills\/beta -> /, out(next));
  assert.ok(!existsSync(f.journal));
  assert.equal(realpathSync(join(f.R, "alpha")), catalogLink(f, "alpha"));
});

test("a journal owned by a sync still in flight is left alone; a dead or stale owner's is replayed", async (t) => {
  const f = fixture(); t.after(f.close);
  assert.equal(f.pj(["skills.project-manifest"], { kill: 1 }).signal, "SIGKILL");
  const original = readJournal(f);
  const own = (owner) => writeFileSync(f.journal, `${JSON.stringify({ ...original, owner })}\n`);

  own(process.pid); // this test process stands in for a live, other pjangler run
  const bytes = readFileSync(f.journal, "utf8");
  const held = f.pj(["skills.project-manifest"]);
  assert.notEqual(held.status, 0, out(held));
  assert.match(out(held), new RegExp(`another pjangler run \\(pid ${process.pid}\\)`), out(held));
  assert.equal(readFileSync(f.journal, "utf8"), bytes, "the live journal is neither replayed nor cleared");
  assert.equal(linkText(join(f.R, "alpha")), undefined);

  const hour = new Date(Date.now() - 3600 * 1000);
  utimesSync(f.journal, hour, hour); // live pid, but the journal has not moved in an hour: stale (a recycled pid)
  const stale = f.pj(["skills.project-manifest"]);
  assert.equal(stale.status, 0, out(stale));
  assert.match(out(stale), /restored legacy link \.agents\/skills\/alpha/, out(stale));
  assert.ok(!existsSync(f.journal));
});

test("journal entries that are not a link directly under .agents/skills are ignored and reported", async (t) => {
  const f = fixture(); t.after(f.close);
  const victim = join(f.base, "victim");
  mkdirSync(dirname(f.journal), { recursive: true });
  writeFileSync(f.journal, `${JSON.stringify({ links: [
    { path: "../victim", text: "/etc" }, { path: "src/evil", text: "/etc" }, { path: join(f.project, ".agents", "skills", "abs"), text: "/etc" },
  ] })}\n`);
  const result = f.pj(["skills.project-manifest"]);
  assert.equal(result.status, 0, out(result));
  assert.match(out(result), /ignored 3 skill-root restore journal entries/, out(result));
  assert.ok(!existsSync(victim) && !existsSync(join(f.project, "src", "evil")) && !existsSync(join(f.R, "abs")));
});

for (const [name, arm, expect] of [
  ["the activation receipt", (f) => {
    for (const dir of ["locks", join("activations", "v2")]) mkdirSync(join(f.state, "skillex", dir), { recursive: true });
    chmodSync(join(f.state, "skillex", "activations", "v2"), 0o555);
  }, /receipt/i],
]) {
  test(`a sync that fails at ${name} after the unlink restores the links and leaves no journal`, { skip: skipRoot }, async (t) => {
    const f = fixture(); t.after(f.close);
    arm(f);
    const result = f.pj(["skills.project-manifest"]);
    assert.notEqual(result.status, 0, out(result));
    assert.match(out(result), expect, out(result));
    assert.match(out(result), /restored legacy link \.agents\/skills\/alpha -> .*: the sync failed after it was replaced/, out(result));
    assert.equal(linkText(join(f.R, "alpha")), f.outside);
    assert.equal(linkText(join(f.R, "beta")), "../../../removed/beta");
    assert.ok(!existsSync(f.journal), "what failed() put back is out of the journal");
  });
}
