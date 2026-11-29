import "./helpers/hermetic-suite.mjs";
// lifecycle.declaration: every project commits a `.launch.yaml`, so its lifecycle is declared, not guessed.
//
// What it holds:
//   1. audit: absent is a fixable fail; a valid file (any mode, any case, `steady`) passes.
//   2. migrate writes exactly the default text (today's local date) and the rule then passes.
//   3. a second migrate is a noop and does not touch the file.
//   4. --dry-run reports the write and writes nothing.
//   5. an existing file (mode launch) is untouched by migrate and by `migrate --all`.
//   6. a symlink, a directory, an unreadable YAML or an unknown/missing mode fails NOT fixable, and
//      migrate never rewrites it.
//   7. `migrate --all` selects the rule (so `pj init`, whose migrate-all step is the same code path, seeds it).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "dist", "index.js");
assert.ok(existsSync(cli), "dist/index.js is missing; run `npm run build` first");

const work = hermeticScratch("lifecycle-declaration-");
after(() => rmSync(work, { recursive: true, force: true }));
process.env.GIT_CEILING_DIRECTORIES = work;

const RULE = "lifecycle.declaration";
const FILE = ".launch.yaml";

const pad = (n) => String(n).padStart(2, "0");
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

/** The exact default the rule writes, spelled out independently of src. */
const defaultText = (date) => `# Lifecycle declaration. Owner-edited: agents propose a mode change in a ticket, never edit this file.
# develop is the default: building, no finish line declared, no PM pass runs.
# Other modes: launch (race a finish line), polish (15-minute QA passes), live (in production, people buy/use it).
# Readers: flume launch|mode, Krebs, the pj status line, Holocene Products and Live. Docs: flume docs/project-modes.md.
mode: develop
declared: ${date}
source: "pj migrate lifecycle.declaration: explicit default; no declaration had been committed"
`;

let n = 0;
function repo() {
  const dir = join(work, `repo-${++n}`);
  mkdirSync(dir, { recursive: true });
  assert.equal(spawnSync("git", ["init", "-q", dir], { encoding: "utf8", env: hermeticEnv({ GIT_CEILING_DIRECTORIES: work }) }).status, 0);
  return dir;
}

function pj(args) {
  const home = join(work, "home");
  mkdirSync(home, { recursive: true });
  const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
    cwd: work,
    env: hermeticEnv({ HOME: home, GIT_CEILING_DIRECTORIES: work, NO_COLOR: "1" }),
    encoding: "utf8",
  });
  assert.equal(result.error, undefined);
  let body;
  try { body = JSON.parse(result.stdout); }
  catch { assert.fail(`pj ${args.join(" ")} printed no JSON (exit ${result.status}):\n${result.stdout}\n${result.stderr}`); }
  return { body, status: result.status };
}

const audit = (dir) => {
  const { body } = pj(["audit", dir, "--rules", RULE]);
  assert.equal(body.rules.length, 1, JSON.stringify(body));
  return body.rules[0];
};
const migrate = (dir, ...flags) => {
  const { body, status } = pj(["migrate", RULE, dir, ...flags]);
  const result = body.results.find((r) => r.id === RULE);
  assert.ok(result, JSON.stringify(body));
  return { body, result, status };
};

test("absent: a fixable fail", () => {
  const dir = repo();
  const finding = audit(dir);
  assert.equal(finding.status, "fail");
  assert.equal(finding.fixable, true);
  assert.equal(finding.title, "Lifecycle declaration (.launch.yaml)");
});

test("migrate writes the exact default, then the rule passes", () => {
  const dir = repo();
  const { result } = migrate(dir);
  assert.equal(result.status, "applied");
  assert.deepEqual(result.changedFiles, [join(dir, FILE)]);
  assert.equal(readFileSync(join(dir, FILE), "utf8"), defaultText(today()));
  assert.equal(lstatSync(join(dir, FILE)).isFile(), true);
  const finding = audit(dir);
  assert.equal(finding.status, "pass", JSON.stringify(finding));
  assert.match(finding.summary, /mode develop/);
});

test("a second migrate is a noop and leaves the file byte-identical", () => {
  const dir = repo();
  migrate(dir);
  const before = readFileSync(join(dir, FILE), "utf8");
  const second = migrate(dir);
  assert.equal(second.result.status, "noop");
  assert.deepEqual(second.result.changedFiles, []);
  assert.equal(readFileSync(join(dir, FILE), "utf8"), before);
});

test("dry run reports the write and writes nothing", () => {
  const dir = repo();
  const { result } = migrate(dir, "--dry-run");
  assert.equal(result.status, "applied");
  assert.deepEqual(result.changedFiles, [join(dir, FILE)]);
  assert.equal(existsSync(join(dir, FILE)), false);
  assert.equal(audit(dir).status, "fail");
});

test("an existing mode: launch file is untouched and passes", () => {
  const dir = repo();
  const owned = "mode: LAUNCH\nepic: FOO-1\n# owner text\n";
  writeFileSync(join(dir, FILE), owned);
  const finding = audit(dir);
  assert.equal(finding.status, "pass", JSON.stringify(finding));
  const { result } = migrate(dir);
  assert.equal(result.status, "noop");
  assert.equal(readFileSync(join(dir, FILE), "utf8"), owned);
  const all = pj(["migrate", "--all", dir]).body.results.find((r) => r.id === RULE);
  assert.ok(all === undefined || all.status === "noop", JSON.stringify(all));
  assert.equal(readFileSync(join(dir, FILE), "utf8"), owned);
});

test("every accepted mode passes (case-insensitive, steady alias)", () => {
  for (const mode of ["develop", "launch", "polish", "live", "steady", "Live", '"POLISH"']) {
    const dir = repo();
    writeFileSync(join(dir, FILE), `mode: ${mode}\n`);
    assert.equal(audit(dir).status, "pass", mode);
  }
});

test("a symlink fails NOT fixable and is never rewritten", () => {
  const dir = repo();
  const target = join(dir, "elsewhere.yaml");
  writeFileSync(target, "mode: develop\n");
  symlinkSync(target, join(dir, FILE));
  const finding = audit(dir);
  assert.equal(finding.status, "fail");
  assert.equal(finding.fixable, false);
  assert.match(finding.summary, /symlink/);
  const { result } = migrate(dir);
  assert.notEqual(result.status, "applied");
  assert.deepEqual(result.changedFiles, []);
  assert.equal(lstatSync(join(dir, FILE)).isSymbolicLink(), true);
  assert.equal(readFileSync(target, "utf8"), "mode: develop\n");
});

test("an unknown, missing or unreadable mode fails NOT fixable and is never rewritten", () => {
  const cases = {
    unknown: "mode: shipping\n",
    missing: "epic: FOO-1\n",
    "not a mapping": "- a\n- b\n",
    "broken yaml": "mode: [develop\n  : :\n",
    empty: "",
  };
  for (const [name, text] of Object.entries(cases)) {
    const dir = repo();
    writeFileSync(join(dir, FILE), text);
    const finding = audit(dir);
    assert.equal(finding.status, "fail", name);
    assert.equal(finding.fixable, false, name);
    const { result } = migrate(dir);
    assert.notEqual(result.status, "applied", name);
    assert.equal(readFileSync(join(dir, FILE), "utf8"), text, `${name}: file rewritten`);
  }
  const dir = repo();
  mkdirSync(join(dir, FILE));
  const finding = audit(dir);
  assert.equal(finding.status, "fail");
  assert.equal(finding.fixable, false);
});

test("migrate --all selects the rule, so init's migrate-all step seeds the file", () => {
  const dir = repo();
  const { body } = pj(["migrate", "--all", dir]);
  assert.ok(body.selectedRules.includes(RULE), JSON.stringify(body.selectedRules));
  assert.equal(existsSync(join(dir, FILE)), true);
  assert.equal(readFileSync(join(dir, FILE), "utf8"), defaultText(today()));
});

test("a BOM or CRLF declaration, and a directory named .launch.yaml, are never rewritten", () => {
  for (const [name, text] of Object.entries({ bom: "﻿mode: launch\n", crlf: "mode: live\r\nlive_since: 2026-01-01\r\n" })) {
    const dir = repo();
    writeFileSync(join(dir, FILE), text);
    assert.equal(audit(dir).status, "pass", name);
    for (const flags of [[], ["--dry-run"]]) migrate(dir, ...flags);
    pj(["migrate", "--all", dir, "--dry-run"]);
    assert.equal(readFileSync(join(dir, FILE), "utf8"), text, `${name}: file rewritten`);
  }
  const dir = repo();
  mkdirSync(join(dir, FILE));
  writeFileSync(join(dir, FILE, "keep"), "x");
  const { result } = migrate(dir);
  assert.notEqual(result.status, "applied");
  assert.equal(lstatSync(join(dir, FILE)).isDirectory(), true);
  assert.equal(readFileSync(join(dir, FILE, "keep"), "utf8"), "x");
});
