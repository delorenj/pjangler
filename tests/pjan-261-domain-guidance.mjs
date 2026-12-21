import "./helpers/hermetic-suite.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const scratch = mkdtempSync(join(process.env.TMPDIR, "pjan-261-domain-"));
try {
  const repo = join(scratch, "domain");
  mkdirSync(repo);
  const manifestPath = join(repo, ".project.json");
  const manifest = { project_id: "art", project_name: "Art", project_description: "Art", repo_path: repo, kind: "domain", domain: { specialist: null, about: "Art", aliases: [], projects: ["old"] } };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const registry = join(scratch, "registry.json");
  writeFileSync(registry, JSON.stringify({ schema_version: 1, projects: {}, domains: { art: { slug: "art", name: "Art", description: "Art", repo_path: repo, domain: manifest.domain } } }));
  const pj = (...args) => spawnSync(process.execPath, [join(root, "dist/index.js"), ...args], { cwd: scratch, encoding: "utf8", timeout: 30000, env: hermeticEnv({ HOME: scratch, NO_COLOR: "1" }) });
  const invalid = pj("domain", "--apply");
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /unknown option '--apply'/);
  assert.equal(invalid.stdout, "");
  for (const [action, project, extra] of [["link", "new", ["--allow-dangling"]], ["unlink", "old", []]]) {
    const result = pj("domain", action, "art", project, ...extra, "--apply", "--registry", registry, "--json");
    assert.equal(result.status, 1, result.stderr + result.stdout);
    const body = JSON.parse(result.stdout);
    assert.equal(body.code, "registry_unavailable");
    assert.equal(body.error, `pj domain ${action} --apply needs the project registry service, not a registry fixture file`);
    assert.equal(readFileSync(manifestPath, "utf8"), JSON.stringify(manifest));
  }
  const plan = pj("domain", "init", repo, "--id", "art", "--name", "Art", "--specialist", "none", "--about", "Art", "--allow-dangling", "--registry", registry, "--json");
  assert.equal(plan.status, 0, plan.stderr + plan.stdout);
  assert.equal(JSON.parse(plan.stdout).apply, false);
  assert.ok(existsSync(manifestPath));
  console.log("PASS domain unsupported group option and supported leaf apply guidance");
} finally { rmSync(scratch, { recursive: true, force: true }); }
