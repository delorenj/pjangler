import "./helpers/hermetic-suite.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hermeticScratch } from "./helpers/hermetic-env.mjs";
import { bundleSrcCli } from "./helpers/bundle-src.mjs";
const root = resolve(import.meta.dirname, "..");
const tmp = hermeticScratch("daily-update");
symlinkSync(join(root, "node_modules"), join(tmp, "node_modules"), "dir");
writeFileSync(join(tmp, "entry.ts"), `export * from ${JSON.stringify(join(root, "src/daily-update/cli.ts"))}; export { candybarClient } from ${JSON.stringify(join(root, "src/utils/candybar.ts"))}; export { parse } from "smol-toml";`);
const outfile = join(tmp, "kit.mjs");
const built = bundleSrcCli(join(tmp, "entry.ts"), { outfile });
assert.equal(built.status, 0, built.stderr);
const { updateBlock, renderManifest, change, parse } = await import(outfile);
const original = { custom: 1, activity_report: { other: 2, window: { min_minutes: 5 }, schedule: { extra: true } } };
const updated = updateBlock(original, true);
assert.equal(updated.activity_report.window.cap_hours, 168);
assert.equal(updated.activity_report.window.min_minutes, 5);
assert.equal(updated.activity_report.other, 2);
assert.equal(updated.activity_report.schedule.extra, true);
assert.equal(updateBlock({ activity_report: { window: { cap_hours: 0 } } }, true).activity_report.window.cap_hours, 0);
const manifest = parse(renderManifest(tmp, "example", updated, "/bin/true"));
assert.equal(manifest.candybar.schedule, "30 3 * * *");
assert.deepEqual(manifest.candybar.runner.argv, ["/bin/true", "run", "--project", "example"]);
const dir = join(tmp, "example"); mkdirSync(dir); writeFileSync(join(dir, ".project.json"), JSON.stringify(original));
const row = { id: "1", name: "daily-update-example", tags: [], schedule: "30 3 * * *", timezone: "UTC", enabled: false, archived: false };
const api = { list: async () => [row], setEnabled: async (_id, enabled) => { row.enabled = enabled; } };
let registrations = 0; const register = () => { registrations++; };
await change(dir, "example", true, undefined, api, "/bin/true", register);
const first = readFileSync(join(dir, ".project.json"), "utf8");
await change(dir, "example", true, undefined, api, "/bin/true", register);
assert.equal(readFileSync(join(dir, ".project.json"), "utf8"), first);
assert.equal(registrations, 2);
await change(dir, "example", false, undefined, api, "/bin/true", register);
assert.equal(row.enabled, false);
assert.equal(JSON.parse(readFileSync(join(dir, ".project.json"), "utf8")).activity_report.enabled, false);
assert.equal(parse(readFileSync(join(dir, ".candybars/daily-update-example.candybar.toml"), "utf8")).candybar.enabled, false);
// A failed registration leaves both files exactly as they were.
const rollbackDir = join(tmp, "rollback"); mkdirSync(rollbackDir);
const pristine = JSON.stringify({ project_id: "rollback", activity_report: { enabled: false } }, null, 4);
writeFileSync(join(rollbackDir, ".project.json"), pristine);
await assert.rejects(change(rollbackDir, "rollback", true, undefined, api, "/bin/true", () => { throw new Error("candybar down"); }), /candybar down/);
assert.equal(readFileSync(join(rollbackDir, ".project.json"), "utf8"), pristine);
assert.equal(existsSync(join(rollbackDir, ".candybars/daily-update-rollback.candybar.toml")), false);
const { lastRunText } = await import(outfile);
assert.equal(lastRunText(null), "never run");
assert.match(lastRunText({ result: "success", started_at: "2026-12-15T08:30:00Z" }), /last run success at 2026-12-15T08:30:00Z/);
// The weekly client email: a draft only, validated, merged, and switched off with --off.
const { deliveryBlock, deliveryText, lastDelivery } = await import(outfile);
const base = { activity_report: { enabled: true, output: { runtime_dir: "rt" } } };
const on = deliveryBlock(base, { to: ["client@example.com"], cc: ["partner@example.com"], account: "op@example.com" });
assert.deepEqual(on.activity_report.delivery, { day: "mon", account: "op@example.com", to: ["client@example.com"], cc: ["partner@example.com"] });
assert.equal(on.activity_report.enabled, true);
assert.equal(deliveryBlock(on, { day: "fri" }).activity_report.delivery.to[0], "client@example.com");
assert.equal(deliveryBlock(on, { off: true }).activity_report.delivery, null);
assert.throws(() => deliveryBlock(base, { to: ["client@example.com"] }), /--account/);
assert.throws(() => deliveryBlock(base, { account: "op@example.com", to: ["nope"] }), /--to/);
assert.throws(() => deliveryBlock(on, { day: "monday" }), /--day/);
assert.equal(deliveryText(null, null), "weekly email off");
const weekly = join(tmp, "deliv", "rt", "sample", "weekly"); mkdirSync(weekly, { recursive: true });
assert.equal(lastDelivery(join(tmp, "deliv"), base, "nothing"), null);
writeFileSync(join(weekly, "2026-12-06.delivery.json"), JSON.stringify({ week_end: "2026-12-06", state: "quiet" }));
writeFileSync(join(weekly, "2026-12-13.delivery.json"), JSON.stringify({ week_end: "2026-12-13", state: "drafted", subject: "Texts work" }));
const last = lastDelivery(join(tmp, "deliv"), base, "sample");
assert.equal(last.week_end, "2026-12-13");
assert.match(deliveryText(on.activity_report.delivery, last), /week ending 2026-12-13 drafted \("Texts work"\)/);
// Refusals and fallbacks: every one leaves the files alone or says "unknown", never a guess.
{
  const { cron } = await import(outfile);
  assert.equal(cron("23:05"), "5 23 * * *");
  assert.throws(() => cron("24:00"), /HH:MM/);
  assert.throws(() => deliveryBlock(base, { account: "op@example.com", to: [] }), /at least one address/);
  assert.equal(deliveryBlock({ activity_report: { delivery: { ...on.activity_report.delivery, day: "wed" } } }, {}).activity_report.delivery.day, "wed");
  assert.throws(() => renderManifest(tmp, "Not A Slug", updated, "/bin/true"), /Invalid project slug/);
  assert.equal(parse(renderManifest(tmp, "example", { activity_report: { timezone: "UTC" } }, "/bin/true")).candybar.timezone, "UTC");
  assert.equal(parse(renderManifest(tmp, "example", {}, "/bin/true")).candybar.schedule, "30 3 * * *");
  await assert.rejects(change(dir, "example", true, undefined, api, join(tmp, "missing"), register), /activity-report init/);
  const kept = ["example/.project.json", "example/.candybars/daily-update-example.candybar.toml"].map((file) => join(tmp, file));
  const was = kept.map((file) => readFileSync(file, "utf8"));
  await assert.rejects(change(dir, "example", true, undefined, { ...api, list: async () => [] }, "/bin/true", register), /found 0/);
  await assert.rejects(change(dir, "example", true, "05:00", api, "/bin/true", register), /readback mismatch/);
  assert.deepEqual(kept.map((file) => readFileSync(file, "utf8")), was);
  assert.equal(lastDelivery(join(tmp, "deliv"), {}, "sample"), null);
  mkdirSync(join(tmp, "deliv", "rt", "blank", "weekly"), { recursive: true });
  assert.equal(lastDelivery(join(tmp, "deliv"), base, "blank"), null);
  assert.match(deliveryText({ account: "op@example.com" }, null), /weekly email mon: draft in op@example\.com to ; none yet/);
  assert.match(deliveryText({ day: "fri", account: "a@b.co", to: ["c@d.co"], cc: [] }, { week_end: "2026-12-06", state: "quiet" }), /to c@d\.co; week ending 2026-12-06 quiet$/);
  assert.equal(lastRunText({ status: "failure", created_at: "T1" }), "last run failure at T1");
  assert.equal(lastRunText({ outcome: "ok", at: "T2" }), "last run ok at T2");
  assert.equal(lastRunText({ id: 1 }), "last run ?");
}
// The Candybar client behind the commands: the exact calls, and an error that names the call and the answer.
{
  const { candybarClient } = await import(outfile);
  const seen = [];
  const answers = [[200, JSON.stringify([row])], [200, ""], [200, JSON.stringify({ invocations: [{ result: "success" }] })], [200, "{}"], [503, "database is down"]];
  const server = createServer(async (request, response) => {
    let body = ""; for await (const chunk of request) body += chunk;
    seen.push([request.method, request.url, body]);
    const [status, text] = answers.shift();
    response.writeHead(status).end(text);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    process.env.CANDYBAR_API_URL = `http://127.0.0.1:${server.address().port}/`;
    const client = candybarClient();
    assert.equal((await client.list())[0].name, row.name);
    assert.equal(await client.setEnabled("1", true), undefined);
    assert.deepEqual(await client.invocations("1", 1), [{ result: "success" }]);
    assert.deepEqual(await client.invocations("1", 1), [], "no history yet");
    await assert.rejects(client.list(), /Candybar list failed: HTTP 503 database is down/);
  } finally { delete process.env.CANDYBAR_API_URL; server.close(); }
  assert.deepEqual(seen.map((call) => call.join(" ").trim()), ["GET /candybars", 'POST /candybars/1/enabled {"enabled":true}', "GET /candybars/1/invocations?limit=1", "GET /candybars/1/invocations?limit=1", "GET /candybars"]);
}
