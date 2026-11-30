import "./helpers/hermetic-suite.mjs";
// PJAN-226: `mise run setup` (.mise/scripts/setup-plane.py) used to create a
// Plane project and write a legacy .plane.json, and wrote a "PLACEHOLDER" one
// whenever PLANE_33GOD_API_KEY was missing or the call failed. Every setup run
// therefore left an untracked .plane.json in the checkout, which
// sot.project-json reports as drift. .project.json's ticket_provider is the
// canonical binding and `pj init` its one writer, so the script now only
// reports the binding: no network call and no file written, in every case.
// `mise run setup` keeps finishing on an unlinked repo (exit 0 with a notice);
// `--check` exits 1, and `projects:backfill --plane` reports those repos as
// warnings without failing the registration run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const script = join(root, ".mise", "scripts", "setup-plane.py");
const backfill = join(root, ".mise", "scripts", "backfill-projects.sh");

// A key is present (so the old code would have called Plane) and an
// unroutable proxy makes any accidental request fail fast instead of leaving
// the machine.
const offline = { PLANE_33GOD_API_KEY: "pjan226-not-a-key", HTTPS_PROXY: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9" };
const env = hermeticEnv(offline);

const linked = { project_name: "Demo", ticket_provider: { type: "plane", workspace: "33god", identifier: "DEMO", board_id: "18a79832-00fb-4146-b054-d88528f9fef3", state: "linked" } };
const write = (dir, projectJson) => {
  if (projectJson !== undefined) writeFileSync(join(dir, ".project.json"), typeof projectJson === "string" ? projectJson : JSON.stringify(projectJson));
};

function run(projectJson, args = []) {
  const dir = hermeticScratch("pjan-226-");
  try {
    write(dir, projectJson);
    const r = spawnSync("python3", [script, ...args], { cwd: dir, env, encoding: "utf8", timeout: 30_000 });
    return { ...r, files: readdirSync(dir) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const UNLINKED = [
  ["unlinked", { project_name: "Demo" }],
  ["planned", { ...linked, ticket_provider: { type: "plane", workspace: "33god", identifier: "DEMO", state: "planned" } }],
  ["placeholder", { ...linked, ticket_provider: { ...linked.ticket_provider, board_id: "PLACEHOLDER" } }],
  ["trello", { ...linked, ticket_provider: { type: "trello", board_id: "abc" } }],
  ["non-object provider", { project_name: "Demo", ticket_provider: "plane" }],
  ["non-object manifest", "[]"],
  ["missing", undefined],
  ["broken", "{not json"],
];

test("a linked board is reported from .project.json, with and without --check, and nothing is written", () => {
  for (const args of [[], ["--check"]]) {
    const r = run(linked, args);
    assert.equal(r.status, 0, `${args}: ${r.stderr}`);
    assert.match(r.stdout, /33god\/DEMO \(18a79832-00fb-4146-b054-d88528f9fef3\)/);
    assert.deepEqual(r.files, [".project.json"]);
  }
});

test("an unlinked or unreadable repo: setup still finishes (exit 0), --check exits 1, both point at pj init and never write .plane.json", () => {
  for (const [label, projectJson] of UNLINKED) {
    for (const [args, status] of [[[], 0], [["--check"], 1]]) {
      const r = run(projectJson, args);
      const what = `${label} ${args.join(" ") || "(setup)"}`;
      assert.equal(r.status, status, `${what}: ${r.stdout}${r.stderr}`);
      assert.doesNotMatch(r.stderr, /Traceback/, what);
      assert.match(r.stderr, /pj init|not valid JSON/, what);
      assert.ok(!r.files.includes(".plane.json"), `${what} wrote .plane.json`);
      assert.doesNotMatch(r.stdout + r.stderr, /Writing placeholder|Plane project created/, what);
    }
  }
});

test("projects:backfill --apply --plane: unlinked repos are listed as warnings, registration still exits 0, no .plane.json anywhere", () => {
  const base = hermeticScratch("pjan-226-backfill-");
  try {
    const bin = join(base, "bin");
    mkdirSync(bin);
    // A stub `pjangler` (backfill prefers one on PATH): "registers" by
    // writing the repo's .project.json, exactly what `migrate sot.project-json`
    // does, and never creates a board.
    writeFileSync(join(bin, "pjangler"), `#!/usr/bin/env bash\nrepo="\${@: -1}"\n[[ -f "$repo/.project.json" ]] || printf '{"project_name":"x"}' > "$repo/.project.json"\n`);
    chmodSync(join(bin, "pjangler"), 0o755);
    const scan = join(base, "code");
    for (const [name, projectJson] of [["linked", linked], ["fresh", undefined]]) {
      const repo = join(scan, name);
      mkdirSync(join(repo, ".git"), { recursive: true });
      write(repo, projectJson);
    }
    const r = spawnSync("bash", [backfill, scan, "--apply", "--plane"], {
      cwd: base, encoding: "utf8", timeout: 60_000,
      env: hermeticEnv({ ...offline, PATH: `${bin}:${process.env.PATH}` }),
    });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /Plane board linked in \.project\.json: 33god\/DEMO/);
    assert.match(r.stderr, /plane: not linked: fresh \(run pj init there\)/);
    assert.match(r.stderr, /Plane: 1 registered repo\(s\) have no linked board; run `pj init` in each:\n {2}.*\/code\/fresh/);
    for (const name of ["linked", "fresh"]) assert.ok(!readdirSync(join(scan, name)).includes(".plane.json"), `${name} got a .plane.json`);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
