import "./helpers/hermetic-suite.mjs";
// The 33GOD pipeline segments of `pjangler-prompt` (src/prompt-pipeline.ts, src/prompt-refresh.ts):
//   - the cache contract: a foreign/garbage/wrong-version cache is ignored, an expired one is
//     hidden, a stale one is shown AND refreshed;
//   - the refresh lock: exclusive, and a dead child's lock is taken over;
//   - the formatting: `<candy U+10EF0D> project/total`, `⚡ crank ↑3d4h ↻5m ⏳2m`, parts omitted when
//     unknown (tests/pjan-215-crank-projection.mjs holds how a binding becomes those facts);
//   - the crank segment of a zellij pane: read live from the pane's binding on every prompt, in one
//     command over a tiny RESP2 client, and never waited for past a hard limit;
//   - the refresher's halves: candybar counting and the PM's identity;
//   - end to end: the built dist/prompt.js prints the cached segments, reads crank straight from
//     Redis in a pane, and stays silent off-project.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";
import { bundleSrcCli } from "./helpers/bundle-src.mjs";
import { startThrowawayRedis } from "./pjan-182-crank-regressions-helpers.mjs";

const root = resolve(import.meta.dirname, "..");
const workspace = mkdtempSync(join(tmpdir(), "prompt-pipeline-"));
symlinkSync(join(root, "node_modules"), join(workspace, "node_modules"), "dir");
process.on("exit", () => rmSync(workspace, { recursive: true, force: true }));

writeFileSync(
  join(workspace, "entry.ts"),
  [
    `export * from ${JSON.stringify(join(root, "src/prompt-pipeline.ts"))};`,
    `export { formatPromptLine, formatPm, readProjectPm, formatMode, readProjectMode } from ${JSON.stringify(join(root, "src/prompt.ts"))};`,
    `export { normalizeMode, readPolishMetrics } from ${JSON.stringify(join(root, "src/prompt-mode.ts"))};`,
    `export { candybarProjectName, countCandybars, readCandybars, readPmIdentity, sweepCacheDir, writeCacheAtomically } from ${JSON.stringify(join(root, "src/prompt-refresh.ts"))};`,
    `export { encodeCommand, parseResp, redisPipeline, replyToHash } from ${JSON.stringify(join(root, "src/crank/resp.ts"))};`,
  ].join("\n"),
);
const kitOut = join(workspace, "kit.mjs");
const built = bundleSrcCli(join(workspace, "entry.ts"), { outfile: kitOut });
if (built.status !== 0) {
  console.error(`failed to bundle the prompt-pipeline kit:\n${built.stderr}`);
  process.exit(1);
}
const kit = await import(kitOut);
const {
  PIPELINE_CACHE_VERSION, PIPELINE_REFRESH_AFTER_MS, PIPELINE_EXPIRE_AFTER_MS, PIPELINE_LOCK_STALE_MS,
  pipelineCacheDir, pipelineCachePath, readPipelineCache, freshSegments, needsRefresh,
  formatCandybars, formatCrank, formatIdentity, takeRefreshLock, CANDYBAR_GLYPH, maybeRefresh, formatPromptLine, formatPm, readProjectPm,
  countCandybars, readCandybars, readPmIdentity, sweepCacheDir, writeCacheAtomically, candybarProjectName,
  formatSpan, formatCountdown, CRANK_READ_TIMEOUT_MS,
  readPaneCrank, zellijPane,
  encodeCommand, parseResp, redisPipeline, replyToHash,
  formatMode, readProjectMode, normalizeMode, readPolishMetrics,
} = kit;

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (error) {
    console.error(`  FAIL ${name}`);
    throw error;
  }
}

const NOW = 1_800_000_000_000;
const projectRoot = join(workspace, "proj");
const cacheDir = join(workspace, "cache");

function cacheFile(extra = {}) {
  return {
    v: PIPELINE_CACHE_VERSION,
    writtenAtMs: NOW,
    root: projectRoot,
    candybars: { project: 3, total: 124 },
    ...extra,
  };
}

console.log("cache location");
await test("PJ_PROMPT_CACHE_DIR wins, then XDG_CACHE_HOME, then ~/.cache", () => {
  assert.equal(pipelineCacheDir({ PJ_PROMPT_CACHE_DIR: "/x" }), "/x");
  assert.equal(pipelineCacheDir({ XDG_CACHE_HOME: "/xdg" }), "/xdg/pjangler/prompt");
  assert.equal(pipelineCacheDir({ HOME: "/h" }), "/h/.cache/pjangler/prompt");
});
await test("one file per project root regardless of pane", () => {
  const env = { PJ_PROMPT_CACHE_DIR: cacheDir };
  const a = pipelineCachePath(projectRoot, { ...env, ZELLIJ_SESSION_NAME: "Workspace", ZELLIJ_PANE_ID: "3" });
  const b = pipelineCachePath(projectRoot, { ...env, ZELLIJ_SESSION_NAME: "Workspace", ZELLIJ_PANE_ID: "4" });
  const off = pipelineCachePath(projectRoot, env);
  assert.equal(a, b, "crank is read live per pane now, so the cache is not keyed per pane id");
  assert.equal(a, off, "all panes and non-pane prompts share the project cache");
  assert.equal(a, pipelineCachePath(projectRoot, { ...env, ZELLIJ_SESSION_NAME: "Workspace", ZELLIJ_PANE_ID: "3" }));
  assert.notEqual(off, pipelineCachePath(join(workspace, "other"), env));
});

console.log("cache contract");
mkdirSync(cacheDir, { recursive: true });
const path = join(cacheDir, "c.json");
await test("a valid cache round-trips", () => {
  writeFileSync(path, JSON.stringify(cacheFile()));
  assert.deepEqual(readPipelineCache(path, projectRoot), cacheFile());
});
await test("absent, garbage, wrong version or another root's cache is ignored", () => {
  assert.equal(readPipelineCache(join(cacheDir, "missing.json"), projectRoot), undefined);
  writeFileSync(path, "{not json");
  assert.equal(readPipelineCache(path, projectRoot), undefined);
  writeFileSync(path, JSON.stringify(cacheFile({ v: 999 })));
  assert.equal(readPipelineCache(path, projectRoot), undefined);
  writeFileSync(path, JSON.stringify(cacheFile({ root: "/elsewhere" })));
  assert.equal(readPipelineCache(path, projectRoot), undefined);
  writeFileSync(path, JSON.stringify(cacheFile({ writtenAtMs: "soon" })));
  assert.equal(readPipelineCache(path, projectRoot), undefined);
});
await test("a malformed candybar segment degrades alone", () => {
  writeFileSync(path, JSON.stringify(cacheFile({ candybars: { project: -1, total: 2 } })));
  assert.equal(readPipelineCache(path, projectRoot).candybars, null);
});
await test("fresh and stale caches are shown; an expired or future one is hidden", () => {
  const cache = cacheFile();
  assert.deepEqual(freshSegments(cache, NOW + 1), { candybars: cache.candybars });
  assert.deepEqual(freshSegments(cache, NOW + PIPELINE_EXPIRE_AFTER_MS + 1), { candybars: null });
  assert.deepEqual(freshSegments(cache, NOW - PIPELINE_REFRESH_AFTER_MS - 1), { candybars: null });
  assert.deepEqual(freshSegments(undefined, NOW), { candybars: null });
});
await test("refresh is wanted when absent, stale or from the future — not while fresh", () => {
  assert.equal(needsRefresh(undefined, NOW), true);
  assert.equal(needsRefresh(cacheFile(), NOW + 1000), false);
  assert.equal(needsRefresh(cacheFile(), NOW + PIPELINE_REFRESH_AFTER_MS + 1), true);
  assert.equal(needsRefresh(cacheFile(), NOW - 1), true);
});

console.log("refresh lock");
await test("the lock is exclusive until released or stale", () => {
  const lockCache = join(cacheDir, "lock-test.json");
  const lock = `${lockCache}.lock`;
  assert.equal(takeRefreshLock(lockCache, Date.now()), true);
  assert.equal(takeRefreshLock(lockCache, Date.now()), false);
  const old = (Date.now() - PIPELINE_LOCK_STALE_MS - 5_000) / 1000;
  utimesSync(lock, old, old);
  assert.equal(takeRefreshLock(lockCache, Date.now()), true, "a dead child's lock is taken over");
  rmSync(lock);
});
await test("PJ_PROMPT_NO_REFRESH=1 and a fresh cache both spawn nothing", () => {
  const p = join(cacheDir, "noref.json");
  assert.equal(maybeRefresh(projectRoot, p, undefined, NOW, { PJ_PROMPT_NO_REFRESH: "1" }), false);
  assert.equal(existsSync(`${p}.lock`), false);
  assert.equal(maybeRefresh(projectRoot, p, cacheFile(), NOW + 1, {}), false);
  assert.equal(existsSync(`${p}.lock`), false);
});

console.log("formatting");
await test("segments follow the mode and the age, in order, joined by ·", () => {
  const base = { root: projectRoot, slug: "pjangler", identifier: "PJAN", age: "3m", active: true };
  assert.equal(formatPromptLine(base), "pjangler (PJAN) · ⚙ develop · 3m", "a facts object with no mode renders the default: the segment is never omitted");
  assert.equal(formatPromptLine({ ...base, mode: { mode: "launch" } }), "pjangler (PJAN) · 🚀 launch · 3m");
  assert.equal(
    formatPromptLine({ ...base, mode: { mode: "develop" }, candybars: { project: 3, total: 124 }, crank: { interval: "1h" } }, NOW + 60_000),
    `pjangler (PJAN) · ⚙ develop · 3m · ${CANDYBAR_GLYPH} 3/124 · ⚡ crank ↻1h`,
    "crank is the last segment",
  );
  assert.equal(formatPromptLine({ ...base, age: undefined, mode: { mode: "develop" }, candybars: null }), "pjangler (PJAN) · ⚙ develop");
});
await test("unknown segments are omitted", () => {
  assert.equal(CANDYBAR_GLYPH, String.fromCodePoint(0x10ef0d), "the candy glyph font's codepoint (scripts/build-prompt-font.py)");
  const fontScript = readFileSync(join(root, "scripts", "build-prompt-font.py"), "utf8");
  assert.match(fontScript, /"candy": \("candy\.svg", 0x10EF0D\)/, "the font builder puts the candy where the prompt prints it");
  assert.match(readFileSync(join(root, "assets", "prompt-glyphs", "candy.svg"), "utf8"), /<path d=/);
  assert.equal(formatCandybars({ project: 0, total: 7 }, {}), `${CANDYBAR_GLYPH} 0/7`);
  assert.equal(formatCandybars({ project: 0, total: 7 }, { PJ_PROMPT_CANDYBAR_GLYPH: "🍫" }), "🍫 0/7", "override for a machine without the font");
  assert.equal(formatCrank({}), "⚡ crank");
});
await test("uptime spans: two largest units, a zero second unit dropped", () => {
  const m = 60_000, h = 60 * m, d = 24 * h;
  assert.equal(formatSpan(0), "<1m");
  assert.equal(formatSpan(59_999), "<1m");
  assert.equal(formatSpan(22 * m + 59_000), "22m");
  assert.equal(formatSpan(5 * h), "5h");
  assert.equal(formatSpan(5 * h + 22 * m), "5h22m");
  assert.equal(formatSpan(3 * d + 4 * h + 59 * m), "3d4h");
  assert.equal(formatSpan(7 * d), "1w");
  assert.equal(formatSpan(10 * d + 5 * h), "1w3d");
  assert.equal(formatSpan(-5), "<1m", "a clock skew never prints a negative span");
});
await test("countdown: minutes, then seconds in the last minute, then now", () => {
  assert.equal(formatCountdown(4 * 60_000 + 59_999), "4m");
  assert.equal(formatCountdown(60_000), "1m");
  assert.equal(formatCountdown(59_999), "59s");
  assert.equal(formatCountdown(1_000), "1s");
  assert.equal(formatCountdown(999), "now");
  assert.equal(formatCountdown(-5_000), "now");
  assert.equal(formatCountdown(65 * 60_000), "1h5m");
  assert.equal(formatCountdown(6 * 3600_000), "6h");
});
console.log("mode: the declared .launch.yaml mode and the polish metrics ledger");
const modeProj = join(workspace, "mode-proj");
mkdirSync(modeProj, { recursive: true });
const metricsDir = join(modeProj, "agents", "hermes", "pm", "runtime");
const declare = (text) => writeFileSync(join(modeProj, ".launch.yaml"), text);
const ledger = (value) => {
  mkdirSync(metricsDir, { recursive: true });
  writeFileSync(join(metricsDir, "polish-metrics.json"), typeof value === "string" ? value : JSON.stringify(value));
};
await test("every mode, normalised: lowercase, quoted, trailing comment; develop is the default", () => {
  assert.deepEqual(readProjectMode(modeProj), { mode: "develop" }, "no .launch.yaml at all: the default mode");
  declare("mode: develop\ndeclared: 2026-11-27\n");
  assert.deepEqual(readProjectMode(modeProj), { mode: "develop" });
  declare('mode: launch\ndeclared: 2026-11-20\nsource: "owner decision"\nfinish_line: "on the store"\n');
  assert.deepEqual(readProjectMode(modeProj), { mode: "launch" });
  declare("mode: polish\npolish:\n  wip: 4\n");
  assert.deepEqual(readProjectMode(modeProj), { mode: "polish" }, "no ledger yet: polish, no counts");
  declare("mode: live\nlive_since: 2026-11-01\nlive:\n  name: X\n");
  assert.deepEqual(readProjectMode(modeProj), { mode: "live" });
  declare('mode: "LAUNCH"  # racing\n');
  assert.deepEqual(readProjectMode(modeProj), { mode: "launch" }, "quotes, case and a trailing comment are noise");
});
await test("steady is the legacy alias of develop; unknown, broken or non-top-level reads as develop", () => {
  declare("mode: steady\n");
  assert.deepEqual(readProjectMode(modeProj), { mode: "develop" }, "steady reads as develop");
  declare("mode: banana\n");
  assert.deepEqual(readProjectMode(modeProj), { mode: "develop" }, "an unknown mode is never shown");
  declare("\0\0{ not: [yaml\n  mode: launch\n");
  assert.deepEqual(readProjectMode(modeProj), { mode: "develop" }, "garbage with no top-level mode key");
  declare("");
  assert.deepEqual(readProjectMode(modeProj), { mode: "develop" });
  assert.equal(normalizeMode(" Steady "), "develop");
  assert.equal(normalizeMode(undefined), "develop");
  assert.equal(normalizeMode("POLISH"), "polish");
});
await test("polish metrics: counts are len(proposed), len(implemented), cycles; missing or broken is no metrics, never an error", () => {
  declare("mode: polish\n");
  rmSync(join(metricsDir, "polish-metrics.json"), { force: true });
  assert.deepEqual(readProjectMode(modeProj), { mode: "polish" }, "ledger absent");
  assert.equal(readPolishMetrics(modeProj), undefined);
  ledger("{not json");
  assert.deepEqual(readProjectMode(modeProj), { mode: "polish" }, "ledger broken");
  ledger({ cycles: 31, proposed: "12", implemented: [] });
  assert.equal(readPolishMetrics(modeProj), undefined, "proposed is not an array");
  ledger({ cycles: -1, proposed: [], implemented: [] });
  assert.equal(readPolishMetrics(modeProj), undefined, "a negative cycle count is junk");
  ledger({ cycles: 1.5, proposed: [], implemented: [] });
  assert.equal(readPolishMetrics(modeProj), undefined, "cycles is an integer");
  ledger({ declared: "2026-11-27", cycles: 31, proposed: Array.from({ length: 12 }, (_, i) => ({ ref: `X-${i}`, title: "t", at: "a" })), implemented: ["X-1", "X-2", "X-3", "X-4", "X-5"], updated_at: "now" });
  assert.deepEqual(readProjectMode(modeProj), { mode: "polish", polish: { proposed: 12, implemented: 5, cycles: 31 } });
  declare("mode: launch\n");
  assert.deepEqual(readProjectMode(modeProj), { mode: "launch" }, "a ledger under a non-polish mode is not read");
});
await test("formatMode: one glyph and a word; polish adds proposed↑ implemented✓ cycles⟳ only when known", () => {
  assert.equal(formatMode({ mode: "develop" }), "⚙ develop");
  assert.equal(formatMode({ mode: "launch" }), "🚀 launch");
  assert.equal(formatMode({ mode: "live" }), "● live");
  assert.equal(formatMode({ mode: "polish" }), "✨ polish", "no ledger: the mode alone, numbers never guessed");
  assert.equal(formatMode({ mode: "polish", polish: { proposed: 12, implemented: 5, cycles: 31 } }), "✨ polish 12↑ 5✓ 31⟳");
  assert.equal(formatMode({ mode: "polish", polish: { proposed: 0, implemented: 0, cycles: 1 } }), "✨ polish 0↑ 0✓ 1⟳");
});
await test("the mode segment sits right after slug (BOARD), before the age", () => {
  const base = { root: modeProj, slug: "mode", identifier: "MOD", age: "2h", active: true };
  assert.equal(formatPromptLine({ ...base, mode: { mode: "polish", polish: { proposed: 3, implemented: 1, cycles: 7 } } }),
    "mode (MOD) · ✨ polish 3↑ 1✓ 7⟳ · 2h");
  assert.equal(formatPromptLine({ ...base, mode: { mode: "live" } }), "mode (MOD) · ● live · 2h");
});
await test("end to end: dist/prompt.js shows the declared mode, and defaults to develop", () => {
  const bin = join(root, "dist", "prompt.js");
  assert.ok(existsSync(bin), "dist/prompt.js is built (npm run build)");
  const proj = join(workspace, "mode-e2e");
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, ".project.json"), JSON.stringify({ project_id: "mode-e2e", ticket_provider: { identifier: "MOD" } }));
  const env = hermeticEnv({ PJ_PROMPT_CACHE_DIR: join(workspace, "mode-e2e-cache"), PJ_PROMPT_NO_REFRESH: "1" });
  const run = () => spawnSync(process.execPath, [bin], { cwd: proj, env, encoding: "utf8" });
  assert.equal(run().stdout, "mode-e2e (MOD) · ⚙ develop", "no declaration: develop, always shown");
  writeFileSync(join(proj, ".launch.yaml"), "mode: polish\ndeclared: 2026-11-27\n");
  assert.equal(run().stdout, "mode-e2e (MOD) · ✨ polish", "polish declared, no ledger yet");
  const rt = join(proj, "agents", "hermes", "pm", "runtime");
  mkdirSync(rt, { recursive: true });
  writeFileSync(join(rt, "polish-metrics.json"), JSON.stringify({ declared: "2026-11-27", cycles: 31, proposed: [{ ref: "MOD-1" }, { ref: "MOD-2" }], implemented: ["MOD-1"], updated_at: "now" }));
  assert.equal(run().stdout, "mode-e2e (MOD) · ✨ polish 2↑ 1✓ 31⟳");
  writeFileSync(join(proj, ".launch.yaml"), "mode: steady\n");
  assert.equal(run().stdout, "mode-e2e (MOD) · ⚙ develop", "the legacy alias reads as develop");
  writeFileSync(join(proj, ".launch.yaml"), "mode: live\n");
  assert.equal(run().stdout, "mode-e2e (MOD) · ● live");
  writeFileSync(join(proj, ".launch.yaml"), "mode: launch\n");
  assert.equal(run().stdout, "mode-e2e (MOD) · 🚀 launch");
});

await test("zellijPane: the session and terminal_<N>, only when both are usable", () => {
  assert.deepEqual(zellijPane({ ZELLIJ_SESSION_NAME: "Workspace", ZELLIJ_PANE_ID: "9" }), { session: "Workspace", pane: "terminal_9" });
  assert.equal(zellijPane({ ZELLIJ_PANE_ID: "9" }), undefined, "no session: cannot address the hash");
  assert.equal(zellijPane({ ZELLIJ_SESSION_NAME: "Workspace" }), undefined);
  assert.equal(zellijPane({ ZELLIJ_SESSION_NAME: "Workspace", ZELLIJ_PANE_ID: "plugin-3" }), undefined);
  assert.equal(zellijPane({}), undefined);
});

console.log("RESP2 client (builtins only)");
await test("parseResp: every reply type, bulk strings by BYTE length, nested arrays, and a partial buffer is 'read more'", () => {
  const p = (text) => parseResp(Buffer.from(text, "utf8"));
  assert.deepEqual(p("+OK\r\n"), { value: "OK", next: 5 });
  assert.deepEqual(p(":42\r\n").value, 42);
  assert.equal(p("$-1\r\n").value, null);
  assert.equal(p("*-1\r\n").value, null);
  assert.deepEqual(p("-ERR boom\r\n").value, { error: "ERR boom" });
  assert.equal(p("$5\r\nhello\r\n").value, "hello");
  assert.equal(p("$4\r\n🟢\r\n").value, "🟢", "a 4-byte glyph is length 4");
  assert.deepEqual(p("*2\r\n$1\r\na\r\n*1\r\n:7\r\n").value, ["a", [7]]);
  assert.deepEqual(p("*0\r\n").value, []);
  assert.equal(p("$5\r\nhel"), undefined, "mid-bulk");
  assert.equal(p("*2\r\n$1\r\na\r\n"), undefined, "mid-array");
  assert.equal(p(""), undefined);
  assert.throws(() => p("?what\r\n"), /not RESP2/);
  assert.equal(encodeCommand(["HGETALL", "k🟢"]).toString("utf8"), "*2\r\n$7\r\nHGETALL\r\n$5\r\nk🟢\r\n");
  assert.deepEqual(replyToHash(["a", "1", "b", ""]), { a: "1", b: "" });
  assert.deepEqual(replyToHash([]), {});
  assert.equal(replyToHash("nope"), undefined);
});

console.log("refresher: candybar");
await test("counts registered (non-archived) rows, overall and for the project tag", () => {
  const rows = [
    { tags: ["project:HeyMa"], archived: false, enabled: true },
    { tags: ["project:HeyMa"], archived: false, enabled: false },
    { tags: ["project:HeyMa"], archived: true },
    { tags: ["project:heyma"] },
    { tags: "project:HeyMa" },
    null,
  ];
  assert.deepEqual(countCandybars(rows, "HeyMa"), { project: 2, total: 4 });
  assert.equal(countCandybars({ detail: "nope" }, "HeyMa"), null);
});
await test("reads $CANDYBAR_API_URL/candybars; an error or a dead API is null, not zero", async () => {
  let status = 200;
  const server = createServer((req, res) => {
    if (req.url !== "/candybars") {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify([{ tags: ["project:proj"] }, { tags: [] }]));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    mkdirSync(projectRoot, { recursive: true });
    // Outside git a dir is a candybar project only with .candybars/ or .candybar.toml (find_project).
    assert.deepEqual(await readCandybars(projectRoot, { CANDYBAR_API_URL: url }), { project: 0, total: 2 });
    writeFileSync(join(projectRoot, ".candybar.toml"), "");
    assert.deepEqual(await readCandybars(projectRoot, { CANDYBAR_API_URL: url }), { project: 1, total: 2 });
    status = 500;
    assert.equal(await readCandybars(projectRoot, { CANDYBAR_API_URL: url }), null);
  } finally {
    await new Promise((r) => server.close(r));
  }
  assert.equal(await readCandybars(projectRoot, { CANDYBAR_API_URL: url }), null);
});

await test("project name is candybar's: worktree -> main checkout, subdir -> toplevel, non-git -> .candybars ancestor", () => {
  const g = (cwd, ...args) => {
    const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: hermeticEnv({ GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }) });
    assert.equal(r.status, 0, r.stderr);
  };
  const repo = join(workspace, "names", "HeyMa");
  mkdirSync(join(repo, "src", "deep"), { recursive: true });
  g(repo, "init", "-q");
  g(repo, "commit", "-q", "--allow-empty", "-m", "x");
  assert.equal(candybarProjectName(repo), "HeyMa");
  assert.equal(candybarProjectName(join(repo, "src", "deep")), "HeyMa");
  g(repo, "worktree", "add", "-q", join(workspace, "names", "heyma-wt"));
  assert.equal(candybarProjectName(join(workspace, "names", "heyma-wt")), "HeyMa");
  const loose = join(workspace, "loose", "proj", "sub");
  mkdirSync(join(workspace, "loose", "proj", ".candybars"), { recursive: true });
  mkdirSync(loose, { recursive: true });
  assert.equal(candybarProjectName(loose), "proj");
  assert.equal(candybarProjectName(join(workspace, "does-not-exist")), undefined);
  assert.deepEqual(countCandybars([{ tags: ["project:x"] }], undefined), { project: 0, total: 1 });
});

console.log("crank: the pane's binding, read live from a throwaway redis-server running crank.lua");
{
  const redisServer = await startThrowawayRedis();
  const port = redisServer.port;
  const SESSION = "Workspace";
  const HOUR = 3_600_000;
  const paneEnv = (pane, extra = {}) => ({ ZELLIJ_SESSION_NAME: SESSION, ZELLIJ_PANE_ID: String(pane), ZCRANK_REDIS_HOST: "127.0.0.1", ZCRANK_REDIS_PORT: String(port), ...extra });
  const attach = (binding, pane) => {
    const out = JSON.parse(redisServer.cli("FCALL", "crank_attach", "0", JSON.stringify({ binding, zellij_session: SESSION, pane: String(pane), interval: "1h", schedule: "7 * * * *" }), "test"));
    assert.equal(out.created, true);
  };
  /** A TCP server standing in for Redis; `onCommand` sees each chunk a prompt sends. */
  const standIn = async (onCommand, use) => {
    const { createServer: createTcpServer } = await import("node:net");
    const sockets = [];
    const server = createTcpServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => {});
      socket.on("data", (chunk) => onCommand(socket, chunk));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
      await use(String(server.address().port));
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((r) => server.close(r));
    }
  };
  try {
    attach("crank-claude-aaaaaaaa-9", 9);
    redisServer.cli("HSET", "crank:b:crank-claude-aaaaaaaa-9", "since", String(Date.now() - 3 * HOUR), "last_fire", String(Date.now() - HOUR / 3));
    attach("crank-codex-bbbbbbbb-12", 12);
    redisServer.cli("DEL", "crank:b:crank-codex-bbbbbbbb-12"); // its hash expired, its pane pointer is still there

    await test("a bound pane has a crank; an unbound pane, another session and no pane at all have none", async () => {
      const state = await readPaneCrank(paneEnv(9), Date.now());
      assert.deepEqual([state.interval, state.schedule, state.stalled], ["1h", "7 * * * *", undefined]);
      assert.match(formatCrank(state, Date.now()), /^⚡ crank ↑3h ↻1h ⏳\w+$/u);
      assert.equal(await readPaneCrank(paneEnv(77), Date.now()), undefined);
      assert.equal(await readPaneCrank(paneEnv(9, { ZELLIJ_SESSION_NAME: "Elsewhere" }), Date.now()), undefined);
      assert.equal(await readPaneCrank({}, Date.now()), undefined);
    });
    await test("one prompt sends exactly one command", async () => {
      const seen = [];
      await standIn((socket, chunk) => { seen.push(chunk); socket.write("*0\r\n"); }, async (standInPort) => {
        assert.equal(await readPaneCrank(paneEnv(9, { ZCRANK_REDIS_PORT: standInPort }), Date.now()), undefined);
      });
      assert.deepEqual(Buffer.concat(seen), encodeCommand(["FCALL_RO", "crank_get", "0", SESSION, "terminal_9"]));
    });
    await test("Redis down: no segment, and it answers inside the budget", async () => {
      const t0 = Date.now();
      assert.equal(await readPaneCrank(paneEnv(9, { ZCRANK_REDIS_PORT: "1" }), Date.now()), undefined);
      assert.ok(Date.now() - t0 < CRANK_READ_TIMEOUT_MS + 100, `refused at once (${Date.now() - t0}ms)`);
    });
    await test("a server that accepts and never answers is cut off at the hard timeout", async () => {
      await standIn(() => {}, async (standInPort) => {
        const t0 = Date.now();
        assert.equal(await readPaneCrank(paneEnv(9, { ZCRANK_REDIS_PORT: standInPort }), Date.now()), undefined);
        const took = Date.now() - t0;
        assert.ok(took >= CRANK_READ_TIMEOUT_MS - 10 && took < CRANK_READ_TIMEOUT_MS + 150, `${took}ms`);
      });
    });
    await test("redisPipeline: ordered replies for a pipeline, a server error is a reply, not a failure", async () => {
      const replies = await redisPipeline({ host: "127.0.0.1", port }, [["PING"], ["HGET", "crank:b:crank-claude-aaaaaaaa-9", "interval"], ["NOSUCHCOMMAND"]], 1000);
      assert.deepEqual(replies.slice(0, 2), ["PONG", "1h"]);
      assert.match(replies[2].error, /unknown command/i);
    });

    console.log("end to end: dist/prompt.js in a zellij pane");
    const bin = join(root, "dist", "prompt.js");
    assert.ok(existsSync(bin), "dist/prompt.js is built (npm run build)");
    const prompt = (cwd, env) => spawnSync(process.execPath, [bin], { cwd, encoding: "utf8", env: hermeticEnv({ PJ_PROMPT_NO_REFRESH: "1", ...env }) });
    await test("outside every project a bound pane prints the crank segment alone, and nothing is cached", () => {
      const untouched = join(workspace, "direct-cache");
      const run = (env) => prompt(workspace, { PJ_PROMPT_CACHE_DIR: untouched, ...env });
      const on = run(paneEnv(9));
      assert.equal(on.status, 0, on.stderr);
      assert.match(on.stdout, /^⚡ crank ↑3h ↻1h ⏳\w+$/u);
      assert.equal(run(paneEnv(12)).stdout, "⚠ crank stalled", "it stopped firing and was never ended");
      assert.equal(run(paneEnv(77)).stdout, "", "no crank in this pane");
      assert.equal(run(paneEnv(9, { ZELLIJ_SESSION_NAME: "Elsewhere" })).stdout, "", "the same pane number in another session");
      assert.equal(run(paneEnv(9, { ZCRANK_REDIS_PORT: "1" })).stdout, "", "Redis down");
      assert.equal(existsSync(untouched), false, "not even the cache directory was created");
    });
    await test("inside a project: identity, the cached candybars, and crank from Redis, never from the cache", () => {
      const proj = join(workspace, "direct-proj");
      const projCache = join(workspace, "direct-proj-cache");
      mkdirSync(proj, { recursive: true });
      mkdirSync(projCache, { recursive: true });
      writeFileSync(join(proj, ".project.json"), JSON.stringify({ project_id: "direct", ticket_provider: { identifier: "DIR" } }));
      // a cache file that claims a crank: only the pane's own binding counts
      writeFileSync(pipelineCachePath(proj, { PJ_PROMPT_CACHE_DIR: projCache }), JSON.stringify({ ...cacheFile(), root: proj, writtenAtMs: Date.now(), crank: { enabled: true, interval: "5m", scope: "tab" } }));
      const run = (env) => prompt(proj, { PJ_PROMPT_CACHE_DIR: projCache, ...env }).stdout;
      const line = `direct \\(DIR\\) · ⚙ develop( · \\S+)? · ${CANDYBAR_GLYPH} 3/124`;
      assert.match(run(paneEnv(9)), new RegExp(`^${line} · ⚡ crank ↑3h ↻1h ⏳\\w+$`, "u"));
      assert.match(run(paneEnv(77)), new RegExp(`^${line}$`, "u"), "an unbound pane");
      assert.match(run(paneEnv(9, { ZCRANK_REDIS_PORT: "1" })), new RegExp(`^${line}$`, "u"), "Redis down");
      assert.match(run({}), new RegExp(`^${line}$`, "u"), "outside zellij");
    });
  } finally {
    await redisServer.stop();
  }
}

console.log("refresher: cache files");
await test("writes atomically into a missing dir; sweeps only day-old pipeline files", () => {
  const dir = join(workspace, "sweep", "nested");
  const keep = join(dir, "0123456789abcdef.json");
  writeCacheAtomically(keep, cacheFile());
  assert.deepEqual(readPipelineCache(keep, projectRoot), cacheFile());
  const old = (Date.now() - 2 * 24 * 3600_000) / 1000;
  for (const name of ["aaaaaaaaaaaaaaaa.json", "bbbbbbbbbbbbbbbb.json.lock", "cccccccccccccccc.json.123.tmp", "unrelated.txt"]) {
    writeFileSync(join(dir, name), "x");
    utimesSync(join(dir, name), old, old);
  }
  utimesSync(keep, old, old);
  assert.equal(sweepCacheDir(dir, Date.now(), keep), 3);
  assert.deepEqual(readdirSync(dir).sort(), ["0123456789abcdef.json", "unrelated.txt"]);
});

console.log("end to end: dist/prompt.js");
await test("prints cached segments inside a project; nothing outside", () => {
  const bin = join(root, "dist", "prompt.js");
  assert.ok(existsSync(bin), "dist/prompt.js is built (npm run build)");
  const proj = join(workspace, "e2e");
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, ".project.json"), JSON.stringify({ project_id: "e2e", ticket_provider: { identifier: "E2E" } }));
  const e2eCache = join(workspace, "e2e-cache");
  const env = hermeticEnv({ PJ_PROMPT_CACHE_DIR: e2eCache, PJ_PROMPT_NO_REFRESH: "1" });
  const cachePath = pipelineCachePath(proj, env);
  mkdirSync(e2eCache, { recursive: true });
  writeFileSync(cachePath, JSON.stringify({ ...cacheFile(), root: proj, writtenAtMs: Date.now() }));
  const run = (cwd) => spawnSync(process.execPath, [bin], { cwd, env, encoding: "utf8" });
  const inside = run(proj);
  assert.equal(inside.status, 0);
  assert.match(inside.stdout, new RegExp(`^e2e \\(E2E\\) · ⚙ develop( · \\S+)? · ${CANDYBAR_GLYPH} 3/124$`, "u"));
  const outside = run(workspace);
  assert.equal(outside.stdout, "");
  assert.equal(run(workspace).stdout, "", "no pane, no project: silent");
  // Expired cache: the identity line survives, the pipeline segments vanish.
  writeFileSync(cachePath, JSON.stringify({ ...cacheFile(), root: proj, writtenAtMs: Date.now() - PIPELINE_EXPIRE_AFTER_MS - 60_000 }));
  assert.doesNotMatch(run(proj).stdout, new RegExp(`${CANDYBAR_GLYPH}|crank`, "u"));
  assert.equal(JSON.parse(readFileSync(cachePath, "utf8")).root, proj, "NO_REFRESH leaves the cache alone");
});

await test("a stale cache spawns the detached refresher, which writes the cache and releases the lock", async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify([{ tags: ["project:e2e-live"] }, { tags: [] }, { tags: [], archived: true }]));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const proj = join(workspace, "e2e-live");
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, ".project.json"), JSON.stringify({ project_id: "e2e-live" }));
    writeFileSync(join(proj, ".candybar.toml"), "");
    const env = hermeticEnv({
      PJ_PROMPT_CACHE_DIR: join(workspace, "e2e-live-cache"),
      CANDYBAR_API_URL: `http://127.0.0.1:${server.address().port}`,
      ZCRANK_REDIS_PORT: "1",
    });
    const run = () => spawnSync(process.execPath, [join(root, "dist", "prompt.js")], { cwd: proj, env, encoding: "utf8" });
    const first = run();
    assert.equal(first.status, 0);
    assert.doesNotMatch(first.stdout, new RegExp(CANDYBAR_GLYPH, "u"), "nothing cached yet");
    const cachePath = pipelineCachePath(proj, env);
    const deadline = Date.now() + 15_000;
    while (!(existsSync(cachePath) && !existsSync(`${cachePath}.lock`)) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const cache = readPipelineCache(cachePath, proj);
    assert.ok(cache, "the detached child wrote the cache");
    assert.deepEqual(cache.candybars, { project: 1, total: 2 });
    assert.equal(cache.crank, undefined, "crank is never cached");
    assert.equal(existsSync(`${cachePath}.lock`), false, "lock released");
    assert.ok(run().stdout.endsWith(` · ${CANDYBAR_GLYPH} 1/2`));
  } finally {
    await new Promise((r) => server.close(r));
  }
});


await test("the PM segment: @bot(PM), then its identity against the manifest; nothing when unknown", () => {
  const pm = { agentId: "tolt-pm", botUsername: "tolt_pm_bot" };
  assert.equal(formatPm(pm), "@tolt_pm_bot(PM)", "identity unknown: no identity part, never guessed");
  assert.equal(formatPm(pm, null), "@tolt_pm_bot(PM)");
  assert.equal(formatPm(pm, { enrolled: true, version: 1, satisfied: 5, total: 6 }), "@tolt_pm_bot(PM) id v1 5/6");
  assert.equal(formatPm({ agentId: "tolt-pm" }, { enrolled: false }), "tolt-pm(PM) id none", "no bot: named; never enrolled: said so");
  assert.equal(formatIdentity({ enrolled: true, version: 2, satisfied: 7, total: 7 }), "id v2 7/7");
  assert.equal(formatIdentity({ enrolled: true, version: 1, satisfied: 5, total: 6, status: "suspended" }), "id v1 5/6 suspended");
  const base = { root: "/x", slug: "tolt", identifier: "TOLT", age: "3m", active: true };
  assert.equal(formatPromptLine({ ...base, pm, identity: { enrolled: true, version: 1, satisfied: 6, total: 6 }, candybars: { project: 1, total: 2 } }),
    `tolt (TOLT) · ⚙ develop · 3m · @tolt_pm_bot(PM) id v1 6/6 · ${CANDYBAR_GLYPH} 1/2`);
});

await test("the cache carries the PM identity; a malformed one degrades to absent and it expires with the rest", () => {
  const path = join(workspace, "identity-cache.json");
  const write = (identity) => writeFileSync(path, JSON.stringify({ ...cacheFile(), identity }));
  write({ enrolled: true, version: 1, satisfied: 5, total: 6 });
  assert.deepEqual(readPipelineCache(path, projectRoot).identity, { enrolled: true, version: 1, satisfied: 5, total: 6 });
  write({ enrolled: false });
  assert.deepEqual(readPipelineCache(path, projectRoot).identity, { enrolled: false });
  for (const bad of [{ enrolled: true, version: 0, satisfied: 1, total: 6 }, { enrolled: true, version: 1, satisfied: 7, total: 6 }, { enrolled: true, version: 1 }, "v1 5/6", null]) {
    write(bad);
    const cache = readPipelineCache(path, projectRoot);
    assert.ok(cache, "a bad identity never discards the cache");
    assert.equal(cache.identity, undefined, JSON.stringify(bad));
    assert.deepEqual(cache.candybars, { project: 3, total: 124 }, "the other segments survive");
  }
  write({ enrolled: true, version: 1, satisfied: 5, total: 6 });
  const cache = readPipelineCache(path, projectRoot);
  assert.deepEqual(freshSegments(cache, NOW).identity, { enrolled: true, version: 1, satisfied: 5, total: 6 });
  assert.equal(freshSegments(cache, NOW + PIPELINE_EXPIRE_AFTER_MS + 1).identity, undefined);
});

await test("readPmIdentity asks flume for the PM's manifest; unknown employee is 'none', anything else unknown", () => {
  const proj = join(workspace, "identity-proj");
  mkdirSync(join(proj, "agents", "hermes", "pm"), { recursive: true });
  writeFileSync(join(proj, ".project.json"), JSON.stringify({ project_id: "idp", agents: { "idp-pm": { role: "pm", role_dir: "agents/hermes/pm" } } }));
  const bin = join(workspace, "fake-flume");
  const flume = (body, status = 0) => writeFileSync(bin, `#!/bin/sh\n[ "$1 $2 $3 $4" = "identity manifest idp-pm --json" ] || exit 9\ncat <<'JSON'\n${body}\nJSON\nexit ${status}\n`, { mode: 0o755 });
  const env = hermeticEnv({ FLUME_BIN: bin });
  flume(JSON.stringify({ ok: true, enrolled: true, status: "active", manifest: { version: 1, latest: 1, adopted: null }, satisfied: 5, total: 6 }));
  assert.deepEqual(readPmIdentity(proj, env), { enrolled: true, version: 1, satisfied: 5, total: 6 });
  flume(JSON.stringify({ ok: true, enrolled: true, status: "suspended", manifest: { version: 1 }, satisfied: 4, total: 6 }));
  assert.deepEqual(readPmIdentity(proj, env), { enrolled: true, version: 1, satisfied: 4, total: 6, status: "suspended" });
  flume(JSON.stringify({ ok: true, enrolled: false, manifest: { version: 1 }, satisfied: 2, total: 6 }));
  assert.deepEqual(readPmIdentity(proj, env), { enrolled: false });
  flume(JSON.stringify({ ok: false, error: "Employee not found: idp-pm" }), 1);
  assert.deepEqual(readPmIdentity(proj, env), { enrolled: false }, "nobody hired this PM: no identity");
  flume(JSON.stringify({ ok: false, error: "Agent registry not readable: /nowhere/agents-registry.yaml" }), 1);
  assert.equal(readPmIdentity(proj, env), null, "no registry is unknown, not 'none'");
  flume(JSON.stringify({ ok: false, error: "Registry is not valid YAML" }), 1);
  assert.equal(readPmIdentity(proj, env), null, "a broken registry is unknown, not 'none'");
  flume("not json");
  assert.equal(readPmIdentity(proj, env), null);
  assert.equal(readPmIdentity(proj, hermeticEnv({ FLUME_BIN: join(workspace, "no-such-flume") })), null, "flume missing: unknown");
  writeFileSync(join(proj, ".project.json"), JSON.stringify({ project_id: "idp" }));
  assert.equal(readPmIdentity(proj, env), null, "no PM: nothing to ask");
});

await test("the PM is read from the role manifest the project's agents entry names", () => {
  const proj = join(workspace, "pm-proj");
  mkdirSync(join(proj, "agents", "hermes", "pm"), { recursive: true });
  mkdirSync(join(proj, "agents", "hermes", "director"), { recursive: true });
  writeFileSync(join(proj, "agents", "hermes", "pm", "role.yaml"), [
    'agent_id: "tolt-pm"',
    "# Telegram bot identity",
    "telegram:",
    '  provisioning_status: "verified"',
    '  bot_username: "tolt_pm_bot"',
    '  bot_id: "8467282336"',
    "slack:",
    '  bot_id: "B0SLACK"',
    "provisioned_by: hermes-agent-template",
    'template_rev: "c738f69db40a19b9f6c316b03b1c17edef9d0948"',
    "",
  ].join("\n"));
  const agents = {
    "tolt-director": { role: "director", role_dir: "agents/hermes/director" },
    "other-pm": { role: "pm", role_dir: "agents/hermes/missing" },
    "tolt-pm": { role: "pm", role_dir: "agents/hermes/pm" },
  };
  assert.deepEqual(readProjectPm(proj, "tolt", agents), { agentId: "tolt-pm", botUsername: "tolt_pm_bot" }, "<slug>-pm wins");
  assert.deepEqual(readProjectPm(proj, "zzz", { "other-pm": agents["other-pm"] }), { agentId: "other-pm" }, "a declared PM with no manifest on disk keeps its name");
  assert.equal(readProjectPm(proj, "tolt", { "tolt-director": agents["tolt-director"] }), undefined, "no PM, no segment");
  assert.equal(readProjectPm(proj, "tolt", undefined), undefined);
});

console.log(`prompt-pipeline: ${passed} passed`);
