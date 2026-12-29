import "./helpers/hermetic-suite.mjs";
// What a person reads about a domain, and the refusals behind it, as plain functions: the list,
// show, link/unlink and init text in each state, the manifest problems the registry names, and
// the doctor findings. The registry service itself is covered by domain-registry-regressions.

import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hermeticScratch } from "./helpers/hermetic-env.mjs";
import { bundleSrcCli } from "./helpers/bundle-src.mjs";

const root = resolve(import.meta.dirname, "..");
const tmp = hermeticScratch("domain-views");
symlinkSync(join(root, "node_modules"), join(tmp, "node_modules"), "dir");
writeFileSync(join(tmp, "entry.ts"), ["domain", "domainRender"].map((name) => `export * from ${JSON.stringify(join(root, `src/project/${name}.ts`))};`).join("\n"));
const outfile = join(tmp, "kit.mjs");
const built = bundleSrcCli(join(tmp, "entry.ts"), { outfile });
assert.equal(built.status, 0, built.stderr);
const kit = await import(outfile);
const plain = (text) => text.replace(/\x1b\[[0-9;]*m/g, "");

console.log("list: an empty registry, a hired and an unhired domain, a manifest the index could not read");
{
  assert.match(kit.formatDomainList({ projects: {} }), /No domains registered/);
  const text = plain(kit.formatDomainList({
    projects: {},
    domains: {
      kids: { slug: "kids", domain: { specialist: "bluey", about: "a", projects: ["mumbli", "tower"] } },
      audio: { slug: "audio", domain: { about: "b" } },
      video: { slug: "video", domain: { about: "c" } },
    },
    __registry_status: { audio: { status: "error", error: "bad JSON" }, kids: { status: "ok" }, video: { status: "missing" } },
  }));
  assert.match(text, /Domains \(3\)/);
  assert.match(text, /audio +none +no projects +error: bad JSON/);
  assert.match(text, /kids +bluey +mumbli, tower\n/);
  assert.match(text, /video .*missing: manifest unavailable/);
}

console.log("show: everything set, and nothing set");
{
  const view = {
    domain_id: "kids", name: "Kids", repo_path: "/r/kids", about: "Games for children",
    specialist: { id: "bluey", path: "/w/bluey", exists: false }, aliases: ["children"],
    edges: { declared: ["mumbli", "ghost"], resolved: [], dangling: ["ghost"] }, reverse: ["mumbli"], index: { status: "error", error: "stale" },
  };
  const full = plain(kit.formatDomainShow(view));
  assert.match(full, /bluey .*\/w\/bluey does not exist/);
  assert.match(full, /projects +mumbli, ghost \(dangling\)/);
  assert.match(full, /index +error: stale/);
  assert.match(plain(kit.formatDomainShow({ ...view, index: { status: "missing" } })), /index +missing\n/);
  const bare = plain(kit.formatDomainShow({
    ...view, about: "", specialist: { id: null, path: null, exists: null }, aliases: [], edges: { declared: [], resolved: [], dangling: [] }, reverse: [], index: { status: "ok" },
  }));
  assert.match(bare, /none hired yet/);
  assert.match(bare, /aliases +\(none\)\n +projects +\(none\)\n +reverse +\(none\)/);
  assert.doesNotMatch(bare, /index/);
}

console.log("link, unlink and init: dry run, applied, and nothing to do");
{
  const edge = { action: "link", apply: false, domain_id: "kids", manifest_path: "/r/kids/.project.json", changes: ["tower"], unchanged: ["mumbli"], projects: ["mumbli", "tower"], changed: true, warnings: ["tower is new"] };
  const edgeText = (over) => plain(kit.formatDomainEdgeResult({ ...edge, ...over }));
  assert.match(edgeText({}), /Would link[\s\S]*adds +tower[\s\S]*already +mumbli[\s\S]*would be updated[\s\S]*tower is new[\s\S]*dry run/);
  assert.match(edgeText({ apply: true }), /Linked/);
  assert.match(edgeText({ action: "unlink" }), /Would unlink[\s\S]*removes +tower[\s\S]*not linked +mumbli/);
  assert.match(edgeText({ action: "unlink", apply: true, projects: [] }), /Unlinked[\s\S]*projects +\(none\)/);
  assert.match(edgeText({ changed: false, changes: [] }), /Nothing to do/);

  const init = { action: "create", apply: false, domain_id: "kids", manifest_path: "/m", registryPath: "/reg", indexed: false, warnings: ["no home yet"], manifest: { project_name: "Kids", domain: { about: "a", specialist: "bluey", aliases: ["children"], projects: ["mumbli"] } } };
  const initText = (over) => plain(kit.formatDomainInit({ ...init, ...over }));
  assert.match(initText({}), /Would create domain[\s\S]*bluey[\s\S]*children[\s\S]*mumbli[\s\S]*no home yet[\s\S]*dry run/);
  assert.match(initText({ apply: true, indexed: true }), /Created domain[\s\S]*registry +indexed/);
  assert.match(initText({ action: "update" }), /Would update domain/);
  assert.match(initText({ action: "update", apply: true }), /Updated domain[\s\S]*not indexed/);
  assert.match(initText({ action: "noop", manifest: { project_name: "Kids", domain: {} } }), /Already a domain[\s\S]*none hired yet[\s\S]*aliases +\(none\)/);
}

console.log("domain block: each wrong field is named, and junk normalizes to an empty block");
{
  const field = (value) => kit.domainBlockProblem(value)?.field;
  assert.equal(field([]), "domain");
  assert.equal(field({ about: "a", specialist: 4 }), "domain.specialist");
  assert.equal(field({ about: "a", specialist: "Not An Id" }), "domain.specialist");
  assert.equal(field({}), "domain.about");
  assert.equal(field({ about: "a", aliases: [1] }), "domain.aliases");
  assert.equal(field({ about: "a", projects: "mumbli" }), "domain.projects");
  assert.equal(field({ about: "a", projects: ["../up"] }), "domain.projects");
  assert.equal(field({ about: "a", specialist: null, aliases: ["x"], projects: ["mumbli"] }), undefined);
  assert.deepEqual(kit.normalizeDomainBlock("junk"), { specialist: null, about: "", aliases: [], projects: [] });
  assert.deepEqual(kit.normalizeDomainBlock({ about: 3, aliases: [" a ", "a", 7, ""], projects: ["Mumbli", "mumbli", null] }), { specialist: null, about: "", aliases: ["a"], projects: ["mumbli"] });
}

console.log("doctor and audit: say what is wrong with the directory and the manifest");
{
  const file = join(tmp, "a-file");
  writeFileSync(file, "");
  const empty = join(tmp, "empty");
  mkdirSync(empty);
  const issues = kit.domainDoctorIssues({
    projects: { mumbli: {} },
    domains: {
      gone: { slug: "gone", repo_path: join(tmp, "gone"), domain: { about: "a" } },
      nowhere: { slug: "nowhere", domain: { about: "a", specialist: "ghost" } },
      file: { slug: "file", repo_path: file, domain: { about: " " } },
      empty: { slug: "empty", repo_path: empty, domain: { about: "a", projects: ["mumbli", "lost"] } },
    },
    __registry_status: { gone: { status: "missing" }, file: { status: "error", error: "bad JSON" }, empty: { status: "ok" } },
  }, undefined, tmp);
  const said = (slug) => issues.filter((issue) => issue.slug === slug).map((issue) => issue.message).join("\n");
  assert.match(said("gone"), /Manifest index is missing\nrepo_path does not exist/);
  assert.match(said("nowhere"), /repo_path does not exist: \nspecialist ghost has no /);
  assert.match(said("file"), /bad JSON\nrepo_path is not a directory[\s\S]*domain\.about is empty/);
  assert.match(said("empty"), /\.project\.json is missing[\s\S]*names lost/);
  assert.deepEqual(kit.domainDoctorIssues({ projects: {} }), []);

  const finding = (text) => {
    if (text !== undefined) writeFileSync(join(empty, ".project.json"), text);
    return kit.domainManifestFinding(empty, tmp);
  };
  assert.match(finding().summary, /missing/);
  assert.match(finding("{").summary, /not valid JSON/);
  assert.match(finding("[]").summary, /not a JSON object/);
  assert.match(finding(JSON.stringify({ project_id: "Kids", project_slug: "kids", repo_path: "/nowhere/at/all", domain: {} })).details.join("\n"), /missing key: project_name[\s\S]*must be lowercase[\s\S]*legacy project_slug[\s\S]*repo_path should be[\s\S]*domain\.about must be/);
  const good = { project_name: "Kids", project_description: "d", project_id: "kids", kind: "domain", domain: { about: "a" } };
  assert.equal(finding(JSON.stringify({ ...good, repo_path: "~/empty" })).status, "pass");
  assert.equal(finding(JSON.stringify({ ...good, repo_path: "~" })).status, "fail");
}
console.log("\ndomain views: all green");
