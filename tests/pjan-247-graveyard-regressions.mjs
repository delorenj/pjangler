import "./helpers/hermetic-suite.mjs";
// PJAN-247: `pj graveyard` — the registry-aware port of awesome-llm-apps'
// project-graveyard. Scanner marker regression first (in-process), then the
// built CLI end to end against fixture git repos with pinned dates and emails.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { bundleDir, bundleSrc } from "./helpers/bundle-src.mjs";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";

const cli = resolve(import.meta.dirname, "../dist/index.js");
assert.ok(existsSync(cli), "dist/index.js is missing; run `npm run build` first");

let passed = 0;
const ok = (label) => { passed += 1; console.log(`  ok ${label}`); };

// ---- 1. scanner: marker-named directories are not project markers ----------
const dir = bundleDir("pjan-247-bundle-");
const root = hermeticScratch("pjan-247-scan-");
try {
  const outfile = join(dir, "scan.mjs");
  bundleSrc({ entryPoints: [resolve(import.meta.dirname, "../src/graveyard/scan.ts")], outfile });
  const { findUnversioned } = await import(pathToFileURL(outfile).href);
  mkdirSync(join(root, "false-marker", "package.json"), { recursive: true });
  mkdirSync(join(root, "real-marker"));
  writeFileSync(join(root, "real-marker", "package.json"), "{}");
  mkdirSync(join(root, "symlink-dir-marker"));
  symlinkSync(join(root, "false-marker", "package.json"), join(root, "symlink-dir-marker", "package.json"));
  mkdirSync(join(root, "symlink-file-marker"));
  symlinkSync(join(root, "real-marker", "package.json"), join(root, "symlink-file-marker", "package.json"));
  assert.deepEqual(findUnversioned([root], []), [join(root, "real-marker"), join(root, "symlink-file-marker")]);
  ok("marker-named directories are not unversioned projects");
} finally {
  rmSync(dir, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
}

// ---- fixtures ---------------------------------------------------------------
const work = hermeticScratch("pjan-247-cli-");
const home = join(work, "home");
const xdg = join(work, "xdg");
const fx = join(work, "fx");
const gitconfig = join(work, "gitconfig");
mkdirSync(home, { recursive: true });
mkdirSync(fx, { recursive: true });
writeFileSync(gitconfig, "[user]\n\temail = me@example.com\n\tname = Me\n[init]\n\tdefaultBranch = main\n");
const NOW = Math.floor(Date.now() / 1000);
const DAY = 86400;
const baseEnv = { HOME: home, XDG_CONFIG_HOME: xdg, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: work, PJ_GRAVEYARD_STATE: undefined };

function git(repo, args, extra = {}) {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf8", env: hermeticEnv({ ...baseEnv, ...extra }) });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}
function commit(name, daysAgo, msg, files, email = "me@example.com") {
  const repo = join(fx, name);
  if (!existsSync(join(repo, ".git"))) { mkdirSync(repo, { recursive: true }); git(repo, ["init", "-q"]); }
  for (const f of files) {
    mkdirSync(dirname(join(repo, f)), { recursive: true });
    writeFileSync(join(repo, f), `${msg} ${f} ${daysAgo}\n`, { flag: "a" });
    git(repo, ["add", "--", f]);
  }
  const ts = `@${NOW - daysAgo * DAY}`;
  git(repo, ["commit", "-q", "-m", msg], { GIT_AUTHOR_DATE: ts, GIT_COMMITTER_DATE: ts, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_EMAIL: email });
}
// shiny_object: victim's last commit 300d ago, killer born 297d ago.
for (let i = 0; i < 6; i++) commit("victim", 320 - i * 4, `work ${i}`, [`src/v${i}.js`]);
for (let i = 0; i < 3; i++) commit("killer", 297 - i, `k ${i}`, [`src/k${i}.js`]);
// deploy_fear: README, tests, 22 commits, no deploy config.
commit("fear", 400, "init", ["README.md"]);
for (let i = 1; i <= 21; i++) commit("fear", 400 - i, `feat ${i}`, [`src/f${i}.py`, `tests/test_${i}.py`]);
// boilerplate_wall
for (let i = 0; i < 6; i++) commit("boiler", 500 - i, `cfg ${i}`, ["package.json", "tsconfig.json", ".eslintrc.json"]);
// payments_wall
for (let i = 0; i < 4; i++) commit("pay", 600 - i * 5, `p ${i}`, [`src/p${i}.ts`]);
commit("pay", 570, "stripe checkout", ["src/stripe/checkout.ts"]);
// finished: README + deploy config + remote
for (let i = 0; i < 3; i++) commit("done", 700 - i, `d ${i}`, ["README.md", "vercel.json", `src/x${i}.js`]);
git(join(fx, "done"), ["remote", "add", "origin", "https://example.com/done.git"]);
// foreign
for (let i = 0; i < 5; i++) commit("foreign", 800 - i, `o ${i}`, [`src/o${i}.js`], "other@example.com");
// alive
commit("alive", 2, "🎉 ship — it", ["src/al.js"]);
// unversioned
mkdirSync(join(fx, "novcs"));
writeFileSync(join(fx, "novcs", "package.json"), "{}");

function pj(args, { env = {}, cwd = work } = {}) {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8", env: hermeticEnv({ ...baseEnv, ...env }) });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const defaultState = join(xdg, "pjangler", "graveyard.json");

try {
  // ---- 2. roots mode: every cause, finished, foreign, unversioned ----------
  const report = join(work, "report.json");
  let r = pj(["graveyard", fx, "--json", report, "--no-art"]);
  assert.equal(r.status, 0, r.stderr);
  const data = JSON.parse(readFileSync(report, "utf8"));
  const cause = Object.fromEntries(data.dead.map((d) => [d.name, d.causes[0][0]]));
  assert.equal(cause.victim, "shiny_object");
  assert.match(data.dead.find((d) => d.name === "victim").causes[0][1], /killed by `killer`/);
  assert.equal(cause.fear, "deploy_fear");
  assert.equal(cause.boiler, "boilerplate_wall");
  assert.equal(cause.pay, "payments_wall");
  assert.deepEqual(data.finished.map((d) => d.name), ["done"]);
  assert.deepEqual(data.alive.map((d) => d.name), ["alive"]);
  assert.deepEqual(data.unversioned.map((d) => d.name), ["novcs"]);
  assert.ok(!data.dead.some((d) => d.name === "foreign"), "foreign repo is skipped by commit email");
  assert.match(r.stdout, /skipped as not-yours \(by commit email\): foreign/);
  assert.equal(data.source, "roots");
  assert.equal(data.dead.find((d) => d.name === "fear").pulse, 60);
  ok("roots mode classifies every fixture like upstream");

  // default state file under XDG_CONFIG_HOME
  assert.ok(existsSync(defaultState), "state is on by default");
  const state = JSON.parse(readFileSync(defaultState, "utf8"));
  assert.ok(state.last_scan.dead.some((d) => d.name === "fear" && d.cause === "deploy_fear"));
  ok("default state file lands in $XDG_CONFIG_HOME/pjangler/graveyard.json");

  // determinism
  const report2 = join(work, "report2.json");
  r = pj(["graveyard", fx, "--json", report2, "--no-art", "--no-state"]);
  const strip = (p) => { const j = JSON.parse(readFileSync(p, "utf8")); delete j.generated; return j; };
  assert.deepEqual(strip(report2), strip(report));
  ok("two scans produce the same report");

  // --me claims the foreign repo
  r = pj(["graveyard", fx, "--no-art", "--no-state", "--me", "other@example.com"]);
  assert.match(r.stdout, /^foreign\s/m);
  ok("--me claims commits under another email");

  // ---- 3. --no-state writes nothing -----------------------------------------
  rmSync(defaultState);
  r = pj(["graveyard", fx, "--no-art", "--no-state"]);
  assert.equal(r.status, 0);
  assert.ok(!existsSync(defaultState), "--no-state must not write a state file");
  ok("--no-state reads and writes nothing");

  // ---- 4. redact: no names, paths or remotes leak; state keeps real names ---
  const redacted = join(work, "redacted.json");
  r = pj(["graveyard", fx, "--redact", "--json", redacted]);
  const leak = /victim|killer|^fear\s|^boiler\s|^pay\s|novcs|example\.com|pjan-247-cli|"fear"|"pay"/m;
  assert.doesNotMatch(r.stdout.replace(/full report: .*/, ""), leak);
  assert.doesNotMatch(readFileSync(redacted, "utf8").replace(/"(deploy|payments|boilerplate)_\w+"/g, ""), leak);
  assert.ok(JSON.parse(readFileSync(defaultState, "utf8")).last_scan.dead.some((d) => d.name === "fear"));
  ok("--redact hides names, paths and remotes; state keeps real names");

  // ---- 5. registry mode: every registered project judged on git alone (PJAN-251) ----
  const registry = join(work, "registry.yaml");
  const project = (slug, status) => `  ${slug}:\n    name: ${slug}\n    slug: ${slug}\n    repo_path: ${join(fx, slug)}\n    description: ${slug} project\n    status: ${status}\n    source_artifacts: []\n    template:\n      commonproject:\n        enabled: false\n        primary_language: python\n    ticket_provider:\n      type: none\n    agents: {}\n    created_at: "2026-01-01T00:00:00Z"\n    updated_at: "2026-01-01T00:00:00Z"\n`;
  writeFileSync(registry, `schema_version: 1\nprojects:\n${project("fear", "active")}${project("pay", "archived")}${project("boiler", "planned")}${project("alive", "active")}${project("victim", "active")}`);
  const regReport = join(work, "registry.json");
  r = pj(["graveyard", "--registry", registry, "--json", regReport, "--no-art"]);
  assert.equal(r.status, 0, r.stderr);
  const reg = JSON.parse(readFileSync(regReport, "utf8"));
  assert.equal(reg.source, "registry");
  assert.deepEqual(reg.dead.map((d) => d.name).sort(), ["boiler", "fear", "pay", "victim"], "the legacy archived and planned entries are autopsied like any other");
  for (const key of ["registry_drift", "archived", "planned"]) assert.equal(Object.hasOwn(reg, key), false, `${key} is retired`);
  assert.doesNotMatch(r.stdout, /archived in registry|planned in registry|still marked active/);
  assert.match(r.stdout, /source: pjangler registry/);
  ok("registry mode: a legacy lifecycle status changes nothing; git decides");

  // unreachable registry in registry mode is an error, not an empty graveyard
  r = pj(["graveyard", "--registry", "http://127.0.0.1:9/", "--json", join(work, "x.json")]);
  assert.equal(r.status, 1);
  assert.equal(JSON.parse(r.stdout).ok, false);
  ok("unreachable registry fails with an error envelope");

  // ---- 6. mark-resurrected by project id + relapse watch -------------------
  r = pj(["graveyard", "--registry", registry, "--mark-resurrected", "fear"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /recorded: fear resurrected/);
  assert.equal(JSON.parse(readFileSync(defaultState, "utf8")).resurrections[0].path, join(fx, "fear"));
  r = pj(["graveyard", "--registry", registry, "--no-art"]);
  assert.match(r.stdout, /RELAPSE WATCH[\s\S]*- fear: resurrected \d{4}-\d\d-\d\d, silent for \d+ days since\. It's dying again/);
  r = pj(["graveyard", "--registry", registry, "--no-state", "--mark-resurrected", "fear"]);
  assert.equal(r.status, 2);
  ok("--mark-resurrected resolves a project id; relapse watch reports it");

  // ---- 7. necromancer mode --------------------------------------------------
  r = pj(["graveyard", "--registry", registry, "--match", "fear of shipping"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /NECROMANCER[\s\S]*- fear \(dead, deploy fear, pulse 60\/100\)/);
  r = pj(["graveyard", "--registry", registry, "--match", "zzz-nothing-like-it"]);
  assert.match(r.stdout, /no prior attempts found/);
  ok("--match finds prior attempts without scanning");

  // PJAN-248: distinct repositories in a seven-day cluster are automated.
  for (let i = 0; i < 4; i++) {
    commit(`sweep-${i}`, 100, `human ${i}`, ["work"]);
    commit(`sweep-${i}`, i + 1, "fleet sweep", ["work"]);
  }
  r = pj(["graveyard", fx, "--no-state", "--no-art", "--json", report]);
  let sweepData = JSON.parse(readFileSync(report, "utf8"));
  assert.equal(sweepData.dead.filter((d) => d.name.startsWith("sweep-")).length, 4);
  assert.ok(sweepData.automated_commits_ignored >= 4);
  assert.ok(sweepData.dead.find((d) => d.name === "sweep-0").last_any > sweepData.dead.find((d) => d.name === "sweep-0").last);
  r = pj(["graveyard", fx, "--no-state", "--no-art", "--include-automated", "--json", report]);
  sweepData = JSON.parse(readFileSync(report, "utf8"));
  assert.equal(sweepData.alive.filter((d) => d.name.startsWith("sweep-")).length, 4);
  assert.ok(!Object.hasOwn(sweepData, "automated_commits_ignored"));
  assert.ok(!Object.hasOwn(sweepData.alive[0], "last_any"));
  ok("fleet sweeps are ignored unless compatibility mode is selected");

  // Bot-only history remains dead even when the project looks shipped.
  commit("bot-only", 1, "automated work", ["README.md"], "me@example.com");
  git(join(fx, "bot-only"), ["commit", "--amend", "--no-edit", "--author", "build|worker[bot] <me@example.com>"]);
  git(join(fx, "bot-only"), ["remote", "add", "origin", "https://example.com/bot.git"]);
  git(join(fx, "bot-only"), ["tag", "v1"]);
  for (let i = 0; i < 3; i++) commit(`issue-${i}`, 1, `Fix issue 123456${i}`, ["work"]);
  // Hex-looking issue ids are still different subjects (review finding on c6c33d5).
  for (let i = 0; i < 3; i++) commit(`hexissue-${i}`, 1, `Fix issue abcdef${i + 1}`, ["work"]);
  for (let i = 0; i < 2; i++) commit(`wip-${i}`, 1, "wip", ["work"]);
  commit("custom", 100, "old human", ["work"]);
  commit("custom", 1, "custom automation", ["work"]);
  r = pj(["graveyard", fx, "--no-state", "--no-art", "--ignore-subject", "custom automation", "--json", report]);
  sweepData = JSON.parse(readFileSync(report, "utf8"));
  const bot = sweepData.dead.find((d) => d.name === "bot-only");
  assert.equal(bot.last, null); assert.equal(bot.first, null); assert.equal(bot.lifespan_days, 0);
  assert.ok(bot.last_any > 0);
  assert.ok(sweepData.dead.some((d) => d.name === "custom"));
  assert.equal(sweepData.alive.filter((d) => d.name.startsWith("issue-")).length, 3);
  assert.equal(sweepData.alive.filter((d) => d.name.startsWith("hexissue-")).length, 3, "distinct hex-suffixed subjects are not a sweep");
  assert.equal(sweepData.alive.filter((d) => d.name.startsWith("wip-")).length, 2);
  ok("bot, numeric and hex-looking subjects, two-repo wip, and custom patterns");

  // --include-automated JSON is written like upstream json.dump(indent=1):
  // ASCII-only escapes and no trailing newline (byte-for-byte parity).
  commit("café", 100, "naïve début", ["work"]);
  // Reverify findings on 2a5a035: a name that looks like an internal
  // placeholder must stay a string, and an astral name pads like Python.
  const sneaky = "\u0001pyfloat:123";
  commit(sneaky, 100, "control \u0001 char", ["work"]);
  commit("🦄zombie", 100, "unicorn", ["work"]);
  // Python orders by code point (U+E000 before an astral emoji) and sorts
  // Paths by parts (x/b before x-c); ties keep that order. A U+2028 subject
  // is split like str.splitlines(), not dropped.
  for (const name of ["\ue000", "😀", "x/b", "x-c"]) commit(name, 90, `tie ${name}`, ["work"]);
  commit("linesep", 90, "hello\u2028world", ["work"]);
  r = pj(["graveyard", fx, "--no-state", "--no-art", "--include-automated", "--json", report]);
  const raw = readFileSync(report, "utf8");
  const order = JSON.parse(raw).dead.map((d) => d.name);
  assert.ok(order.indexOf("\ue000") >= 0 && order.indexOf("\ue000") < order.indexOf("😀"), `code point order: ${order}`);
  assert.ok(order.indexOf("b") >= 0 && order.indexOf("b") < order.indexOf("x-c"), `path-parts order: ${order}`);
  assert.ok(order.includes("linesep"), "a U+2028 subject does not drop the repo");
  assert.ok(JSON.parse(raw).dead.some((d) => d.name === sneaky), "a placeholder-shaped name round-trips as a string");
  assert.match(raw, /"\\u0001pyfloat:123"/);
  const unicorn = r.stdout.split("\n").find((line) => line.startsWith("🦄zombie"));
  assert.ok(unicorn, r.stdout);
  assert.equal([...unicorn][35], "d", "lifespan column lines up by code point, like Python %-30s");
  assert.ok(!raw.endsWith("\n"), "upstream json.dump writes no trailing newline");
  assert.match(raw, /^[\x00-\x7e]*$/, "upstream json.dump escapes every non-ASCII character");
  assert.match(raw, /"caf\\u00e9"/);
  assert.match(raw, /"config_ratio": \d+\.\d+/, "config_ratio keeps Python float repr (0.0, not 0)");
  assert.doesNotMatch(raw, /"config_ratio": \d+,/);
  assert.ok(JSON.parse(raw).dead.some((d) => d.name === "café"));
  for (const name of ["café", sneaky, "🦄zombie", "\ue000", "😀", "x", "x-c", "linesep"]) rmSync(join(fx, name), { recursive: true, force: true });
  ok("compatibility JSON matches upstream bytes: ASCII escapes, no trailing newline");

  r = pj(["graveyard", "--registry", registry, "--no-state", "--include-automated", "--json", report]);
  sweepData = JSON.parse(readFileSync(report, "utf8"));
  assert.equal(sweepData.source, "registry");
  for (const key of ["registry_drift", "archived", "planned"]) assert.equal(Object.hasOwn(sweepData, key), false, `${key} is retired`);
  ok("compatibility mode carries no lifecycle inventory");

  for (let i = 0; i < 3; i++) {
    commit(`boundary-${i}`, 100, `base boundary ${i}`, ["work"]);
    commit(`boundary-${i}`, 1 + i * 3.5, "boundary sweep", ["work"]);
    commit(`outside-${i}`, 100, `base outside ${i}`, ["work"]);
    commit(`outside-${i}`, 1 + i * 3.51, "outside sweep", ["work"]);
  }
  commit("builtin", 100, "old built-in", ["work"]);
  commit("builtin", 1, "Checkpoint: save", ["work"]);
  commit("lifespan", 200, "Checkpoint: initial", ["work"]);
  commit("lifespan", 100, "human once", ["work"]);
  r = pj(["graveyard", fx, "--no-state", "--no-art", "--json", report]);
  sweepData = JSON.parse(readFileSync(report, "utf8"));
  assert.equal(sweepData.dead.filter((d) => d.name.startsWith("boundary-")).length, 3);
  assert.equal(sweepData.alive.filter((d) => d.name.startsWith("outside-")).length, 3);
  assert.ok(sweepData.dead.some((d) => d.name === "builtin"));
  assert.equal(sweepData.dead.find((d) => d.name === "lifespan").lifespan_days, 1);
  r = pj(["graveyard", fx, "--no-state", "--no-art", "--sweep-min", "2", "--json", report]);
  sweepData = JSON.parse(readFileSync(report, "utf8"));
  assert.equal(sweepData.dead.filter((d) => d.name.startsWith("wip-")).length, 2);
  ok("seven-day inclusive boundary, built-in patterns, lifespan and sweep minimum");

  for (let i = 0; i < 3; i++) {
    commit(`cross-owner-${i}`, 100, `old cross ${i}`, ["work"], i ? "other@example.com" : "me@example.com");
    commit(`cross-owner-${i}`, 1, "cross owner sweep", ["work"], i ? "other@example.com" : "me@example.com");
  }
  r = pj(["graveyard", fx, "--no-state", "--no-art", "--json", report]);
  sweepData = JSON.parse(readFileSync(report, "utf8"));
  assert.ok(sweepData.dead.some((d) => d.name === "cross-owner-0"));
  assert.ok(!sweepData.dead.some((d) => d.name === "cross-owner-1"));
  ok("sweep detection includes skipped foreign repositories");

  // Distinct complete subjects containing Python line separators are human work,
  // in both discovery modes; identical complete subjects still form a sweep.
  for (let i = 0; i < 3; i++) {
    commit(`unicode-${i}`, 1, `same prefix\u2028different ${i}`, ["work"]);
    commit(`unicode-sweep-${i}`, 100, `old unicode ${i}`, ["work"]);
    commit(`unicode-sweep-${i}`, 1, "same prefix\u2028same suffix", ["work"]);
  }
  const unicodeRegistry = join(work, "unicode-registry.yaml");
  writeFileSync(unicodeRegistry, `schema_version: 1\nprojects:\n${Array.from({ length: 3 }, (_, i) => project(`unicode-${i}`, "active") + project(`unicode-sweep-${i}`, "active")).join("")}`);
  for (const source of [[fx], ["--registry", unicodeRegistry]]) {
    r = pj(["graveyard", ...source, "--no-state", "--no-art", "--json", report]);
    assert.equal(r.status, 0, r.stderr);
    sweepData = JSON.parse(readFileSync(report, "utf8"));
    assert.equal(sweepData.alive.filter((d) => /^unicode-\d$/.test(d.name)).length, 3);
    assert.equal(sweepData.dead.filter((d) => d.name.startsWith("unicode-sweep-")).length, 3);
    assert.ok(sweepData.dead.filter((d) => d.name.startsWith("unicode-sweep-")).every((d) => d.last_any > d.last));
    assert.match(r.stdout, /same prefix\u2028same suffix \(3\)/);
    assert.doesNotMatch(r.stdout, /same prefix \(3\)/);
    // PJAN-251 retired registry drift: the three dead sweep projects are judged on git alone.
    if (source[0] === "--registry") assert.equal(Object.hasOwn(sweepData, "registry_drift"), false, "registry_drift is retired");
  }
  ok("complete Unicode subjects distinguish human activity from identical sweeps in roots and registry modes");

  // Merge commits are not liveness inputs but are still the raw last activity.
  commit("merge-activity", 100, "old merge base", ["work"]);
  const mergeRepo = join(fx, "merge-activity");
  git(mergeRepo, ["checkout", "-qb", "side"]);
  commit("merge-activity", 90, "side work", ["side"]);
  git(mergeRepo, ["checkout", "-q", "main"]);
  commit("merge-activity", 95, "main work", ["main"]);
  const mergeDate = `@${NOW - DAY}`;
  git(mergeRepo, ["merge", "-q", "--no-ff", "side", "-m", "recent merge"], { GIT_AUTHOR_DATE: mergeDate, GIT_COMMITTER_DATE: mergeDate });
  r = pj(["graveyard", mergeRepo, "--no-state", "--no-art", "--json", report]);
  const mergeFact = JSON.parse(readFileSync(report, "utf8")).dead[0];
  assert.equal(mergeFact.last, NOW - 90 * DAY);
  assert.equal(mergeFact.last_any, NOW - DAY);
  ok("raw last activity includes a recent merge without changing non-merge human liveness");

  // The historical upstream no-corpses return omitted JSON; scan real roots.
  const aliveRoots = Array.from({ length: 3 }, (_, i) => join(fx, `unicode-${i}`));
  for (const redact of [false, true]) {
    const target = join(work, `all-alive-${redact}.json`);
    r = pj(["graveyard", ...aliveRoots, "--no-state", "--no-art", "--include-automated", ...(redact ? ["--redact"] : []), "--json", target]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(target), false);
    assert.doesNotMatch(r.stdout, /full report:/);
    assert.match(r.stdout, /repos scanned: 3   alive: 3   finished: 0   dead: 0/);
    assert.ok(r.stdout.endsWith("\nNo corpses. Either you finish everything or you delete the evidence.\n"));
  }
  const normalAlive = join(work, "normal-alive.json");
  r = pj(["graveyard", ...aliveRoots, "--no-state", "--no-art", "--json", normalAlive]);
  assert.equal(JSON.parse(readFileSync(normalAlive, "utf8")).automated_commits_ignored, 0);
  assert.equal(JSON.parse(readFileSync(normalAlive, "utf8")).alive.length, 3);
  ok("all-alive compatibility suppresses JSON and report line, while normal mode writes census");

  // ---- 8. pj init hint -----------------------------------------------------
  const initArgs = ["init", "fear-tracker", "--registry", registry, "--skip-board", "--no-tui"];
  const withState = pj(initArgs);
  assert.match(withState.stderr, /graveyard: you already started something like this — fear \(deploy_fear, pulse 60\)/);
  const noState = pj(initArgs, { env: { PJ_GRAVEYARD_STATE: join(work, "missing.json") } });
  assert.doesNotMatch(noState.stderr, /graveyard:/);
  assert.equal(withState.status, noState.status, "the hint never changes init's exit code");
  assert.equal(withState.stdout, noState.stdout, "the hint never changes init's stdout");
  ok("pj init prints one stderr hint only when a recorded corpse overlaps");
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`PJAN-247 graveyard regressions: ${passed} passed`);
