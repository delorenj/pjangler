import "./helpers/hermetic-suite.mjs";
// PJAN-138: skills.project-manifest replaces legacy root links that collide with
// a selected catalog skill, then re-runs the Skillex sync. If that sync then
// fails, the links it removed must come back exactly as they were: same link
// text, same target, nothing else touched. A sync that succeeds still completes
// the replacement.
//
// Real temp repositories, the real bundled @delorenj/skillex core against a real
// temp catalog, and the real rule from src/. The failures are real too, at two
// points after the links are replaced: Skillex cannot take its activation lock
// (the state directory is read-only), or it cannot write its activation receipt
// (the receipt directory is read-only). The planning round only refuses at the
// root collision, so it is unaffected either way.
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "..");
const bundle = join(root, "node_modules", ".cache", `pjan-138-${process.pid}.mjs`);
buildSync({
  stdin: { contents: 'export { createAgentHooksChecks, createMiseChecks } from "./src/parity/rules";', resolveDir: root },
  outfile: bundle, bundle: true, packages: "external", platform: "node", format: "esm", logLevel: "warning",
});
const { createAgentHooksChecks, createMiseChecks } = await import(pathToFileURL(bundle).href);
rmSync(bundle);
const skills = createAgentHooksChecks().find((check) => check.id === "skills.project-manifest");
const mise = createMiseChecks().find((check) => check.id === "mise.config-root");

process.env.GIT_CEILING_DIRECTORIES = "/tmp";
function put(path, content) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); }
const skill = (name, body = "") => `---\nname: ${name}\ndescription: Fixture ${name}\n---\n# ${name}\n${body}`;
const lstatSafe = (path) => { try { return lstatSync(path); } catch { return undefined; } };

async function fixture() {
  const base = realpathSync(mkdtempSync("/tmp/pjan-138-"));
  const project = join(base, "project"), home = join(base, "home"), catalog = join(base, "registry"), state = join(base, "state");
  for (const path of [project, home, state, join(catalog, "all-skills"), join(catalog, "sets"), join(catalog, "packs")]) mkdirSync(path, { recursive: true });
  for (const name of ["alpha", "beta"]) put(join(catalog, "all-skills", name, "SKILL.md"), skill(name));
  put(join(home, ".agents", "skills.json"), '{"inherit_global":false,"skills":[]}\n');
  put(join(project, ".agents", "skills.json"), `${JSON.stringify({ inherit_global: false, skills: ["alpha", "beta"] })}\n`);
  put(join(project, "mise.toml"), '[env]\n_.path = [".mise/scripts"]\n');
  const saved = { registry: process.env.PJ_SKILLS_REGISTRY_ROOT, state: process.env.XDG_STATE_HOME };
  process.env.PJ_SKILLS_REGISTRY_ROOT = catalog;
  process.env.XDG_STATE_HOME = state;
  const ctx = { repoRoot: project, targetDir: project, homeDir: home, pjanglerRoot: root, dryRun: false, force: false };
  await mise.migrate(ctx, await mise.audit(ctx));
  // Two legacy links that collide with selected skills: one to a checkout
  // outside the repo, one dangling. Both are "unlink" decisions.
  const R = join(project, ".agents", "skills");
  mkdirSync(R, { recursive: true });
  const outside = join(base, "legacy-checkout", "skills", "alpha");
  put(join(outside, "SKILL.md"), skill("alpha", "older copy\n"));
  symlinkSync(outside, join(R, "alpha"));
  symlinkSync("../../../removed/beta", join(R, "beta"));
  return {
    base, R, state, outside, ctx,
    migrate: async () => skills.migrate(ctx, await skills.audit(ctx)),
    close() {
      for (const dir of [state, join(state, "skillex", "activations", "v2")]) { try { chmodSync(dir, 0o755); } catch {} }
      for (const [key, value] of [["PJ_SKILLS_REGISTRY_ROOT", saved.registry], ["XDG_STATE_HOME", saved.state]]) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      rmSync(base, { recursive: true, force: true });
    },
  };
}

const FAILURES = [
  {
    name: "the activation lock",
    expect: /lock/i,
    arm: (f) => {
      // PJAN-238: pjangler's own restore journal lives under the same state dir and a link is
      // never replaced without it, so keep that one subdirectory writable. The state dir itself
      // stays read-only, which is what Skillex's lock needs.
      mkdirSync(join(f.state, "pjangler", "skill-root-restore"), { recursive: true });
      chmodSync(f.state, 0o555);
    },
  },
  {
    name: "the activation receipt",
    expect: /receipt/i,
    arm: (f) => {
      for (const dir of ["locks", join("activations", "v2")]) mkdirSync(join(f.state, "skillex", dir), { recursive: true });
      chmodSync(join(f.state, "skillex", "activations", "v2"), 0o555);
    },
  },
];

for (const failure of FAILURES) {
  test(`a sync that fails at ${failure.name} after legacy links were replaced restores every one of them`, { skip: process.getuid?.() === 0 && "root ignores the read-only directory this failure needs" }, async () => {
    const f = await fixture(); try {
      const finding = await skills.audit(f.ctx);
      assert.equal(finding.fixable, true, JSON.stringify(finding.details));
      failure.arm(f);
      const result = await skills.migrate(f.ctx, finding);
      const text = result.details.join("\n");
      assert.notEqual(result.status, "applied", `the sync must fail for this test to mean anything: ${JSON.stringify(result, null, 2)}`);
      assert.match(text, failure.expect, `the sync failed somewhere other than ${failure.name}: ${text}`);
      assert.match(text, /replaced legacy link \.agents\/skills\/alpha -> /, "the link really was replaced first");
      assert.equal(readlinkSync(join(f.R, "alpha")), f.outside, "the outside legacy link is back, same text");
      assert.equal(readlinkSync(join(f.R, "beta")), "../../../removed/beta", "the dangling legacy link is back, same text");
      assert.equal(readFileSync(join(f.outside, "SKILL.md"), "utf8"), skill("alpha", "older copy\n"), "the link target is never touched");
      assert.match(text, /restored legacy link \.agents\/skills\/alpha -> .*: the sync failed after it was replaced/, text);
      assert.match(text, /restored legacy link \.agents\/skills\/beta -> /, text);
      for (const name of ["alpha", "beta"]) assert.ok(!result.changedFiles.includes(join(f.R, name)), `restored ${name} is not reported as changed`);
      // With the failure gone, the next run converges on the catalog skills.
      for (const dir of [f.state, join(f.state, "skillex", "activations", "v2")]) { try { chmodSync(dir, 0o755); } catch {} }
      const retry = await f.migrate();
      assert.equal(retry.status, "applied", JSON.stringify(retry, null, 2));
      assert.equal(realpathSync(join(f.R, "alpha")), realpathSync(join(f.base, "registry", "all-skills", "alpha")));
    } finally { f.close(); }
  });
}

test("a sync that succeeds still replaces the legacy links", async () => {
  const f = await fixture(); try {
    const result = await f.migrate();
    assert.equal(result.status, "applied", JSON.stringify(result, null, 2));
    assert.equal(realpathSync(join(f.R, "alpha")), realpathSync(join(f.base, "registry", "all-skills", "alpha")));
    assert.equal(realpathSync(join(f.R, "beta")), realpathSync(join(f.base, "registry", "all-skills", "beta")));
    assert.ok(!result.details.some((line) => line.startsWith("restored")), result.details.join("\n"));
    assert.equal(lstatSafe(f.outside)?.isDirectory(), true);
  } finally { f.close(); }
});
