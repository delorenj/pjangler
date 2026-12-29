import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { stringify } from "smol-toml";
import type { Command } from "commander";
import { candybarClient, type CandybarClient } from "../utils/candybar";
import { resolveProject } from "../project/boardQuery";
import { getProject, loadProjectRegistry, projectRegistryPath } from "../project/index";

type Obj = Record<string, unknown>;
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
export function updateBlock(doc: Obj, enabled: boolean, at?: string): Obj {
  const block: Obj = { ...object(doc.activity_report), enabled };
  if (enabled) {
    const schedule = object(block.schedule);
    const time = at ?? (typeof schedule.at === "string" ? schedule.at : "03:30");
    cron(time);
    block.schedule = { ...schedule, at: time, scheduler: "candybar" };
    const window = { ...object(block.window) };
    if (!("cap_hours" in window)) window.cap_hours = 168;
    block.window = window;
  }
  return { ...doc, activity_report: block };
}
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const EMAIL = /^[^@\s,]+@[^@\s,]+\.[A-Za-z]{2,}$/;
export type DeliveryOptions = { to?: string[]; cc?: string[]; day?: string; account?: string; off?: boolean };
// The weekly client email rides the nightly run: activity-report drafts it on
// `day` from the week's client updates. It is only ever a draft; a person sends it.
export function deliveryBlock(doc: Obj, opts: DeliveryOptions): Obj {
  const block: Obj = { ...object(doc.activity_report) };
  if (opts.off) return { ...doc, activity_report: { ...block, delivery: null } };
  const current = object(block.delivery);
  const delivery = {
    day: opts.day ?? (typeof current.day === "string" ? current.day : "mon"),
    account: opts.account ?? current.account,
    to: opts.to ?? current.to,
    cc: opts.cc ?? current.cc ?? [],
  };
  if (!DAYS.includes(delivery.day)) throw new Error(`--day must be one of ${DAYS.join(", ")}`);
  if (typeof delivery.account !== "string" || !EMAIL.test(delivery.account)) throw new Error("--account must be the Gmail address that holds the draft");
  for (const [key, list] of [["to", delivery.to], ["cc", delivery.cc]] as const) {
    if (!Array.isArray(list) || !list.every(v => typeof v === "string" && EMAIL.test(v))) throw new Error(`--${key} must be comma-separated email addresses`);
  }
  if (!(delivery.to as string[]).length) throw new Error("--to needs at least one address");
  return { ...doc, activity_report: { ...block, delivery } };
}
export function lastDelivery(root: string, doc: Obj, slug: string): Obj | null {
  const runtime = object(object(doc.activity_report).output).runtime_dir;
  const dir = join(root, typeof runtime === "string" ? runtime : "runtime/activity-report", slug, "weekly");
  if (!existsSync(dir)) return null;
  const records = readdirSync(dir).filter(f => f.endsWith(".delivery.json")).sort();
  const last = records[records.length - 1];
  return last ? JSON.parse(readFileSync(join(dir, last), "utf8")) as Obj : null;
}
function list(value?: string): string[] | undefined {
  return value === undefined ? undefined : value.split(",").map(v => v.trim()).filter(Boolean);
}
export function cron(at: string): string {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) throw new Error("Time must be HH:MM (00:00–23:59)");
  const [h, m] = at.split(":").map(Number);
  return `${m} ${h} * * *`;
}
function name(slug: string): string {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error(`Invalid project slug: ${slug}`);
  return `daily-update-${slug}`;
}
export function renderManifest(root: string, slug: string, doc: Obj, executable: string): string {
  const block = object(doc.activity_report), schedule = object(block.schedule);
  return stringify({ candybar: {
    name: name(slug), description: `Daily activity update for ${slug}`,
    schedule: cron(typeof schedule.at === "string" ? schedule.at : "03:30"),
    timezone: typeof block.timezone === "string" ? block.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone,
    tags: ["daily-update", slug], enabled: block.enabled === true,
    runner: { kind: "exec", argv: [executable, "run", "--project", slug], workdir: root, timeout_s: 5400 },
  } });
}
function target(project?: string): { root: string; slug: string } {
  if (!project) return resolveProject(process.cwd());
  const record = getProject(loadProjectRegistry(projectRegistryPath()), project);
  return { root: record.repo_path, slug: record.project_id ?? record.slug };
}
function read(root: string): Obj { return JSON.parse(readFileSync(join(root, ".project.json"), "utf8")) as Obj; }
function location(slug: string): string { return `https://s3.delo.sh/projects/daily-updates/<date>/${slug}/`; }
function registerManifest(root: string, job: string): void {
  const result = spawnSync("candybar", ["register", "--update", "-n", job], { cwd: root, encoding: "utf8", timeout: 60_000 });
  if (result.status !== 0) throw new Error(`Candybar register failed: ${result.error?.message || result.stderr || result.stdout}`);
}
export async function change(root: string, slug: string, enabled: boolean, at?: string, client: CandybarClient = candybarClient(), executable = join(homedir(), ".local/bin/activity-report"), register = registerManifest): Promise<void> {
  const job = name(slug);
  if (enabled && !existsSync(executable)) throw new Error("Missing ~/.local/bin/activity-report; run `activity-report init` in the repo first.");
  const projectPath = join(root, ".project.json");
  const manifestPath = join(root, ".candybars", `${job}.candybar.toml`);
  const before = readFileSync(projectPath, "utf8");
  const manifestBefore = existsSync(manifestPath) ? readFileSync(manifestPath, "utf8") : null;
  try {
    await apply(root, slug, job, enabled, at, client, executable, register, projectPath, manifestPath);
  } catch (error) {
    // Never leave the config saying one thing and the scheduler another: put
    // both files back as they were, then report the failure.
    writeFileSync(projectPath, before);
    if (manifestBefore === null) { try { rmSync(manifestPath); } catch { /* never written */ } }
    else writeFileSync(manifestPath, manifestBefore);
    throw error;
  }
}
async function apply(root: string, slug: string, job: string, enabled: boolean, at: string | undefined, client: CandybarClient, executable: string, register: (root: string, job: string) => void, projectPath: string, manifestPath: string): Promise<void> {
  const doc = updateBlock(read(root), enabled, at);
  const manifest = renderManifest(root, slug, doc, executable);
  mkdirSync(join(root, ".candybars"), { recursive: true });
  writeFileSync(projectPath, JSON.stringify(doc, null, 2) + "\n");
  writeFileSync(manifestPath, enabled ? renderManifest(root, slug, updateBlock(doc, false), executable) : manifest);
  if (enabled) {
    register(root, job);
    writeFileSync(manifestPath, manifest);
  }
  const rows = (await client.list()).filter(row => row.name === job && !row.archived);
  if (rows.length !== 1) throw new Error(`Expected one active Candybar row for ${job}, found ${rows.length}`);
  const selected = rows[0];
  if (!selected) throw new Error(`Missing Candybar row for ${job}`);
  await client.setEnabled(selected.id, enabled);
  const row = (await client.list()).find(r => r.id === selected.id);
  const expected = cron(String(object(object(doc.activity_report).schedule).at ?? "03:30"));
  if (!row || row.archived || row.enabled !== enabled || (enabled && row.schedule !== expected)) throw new Error(`Candybar readback mismatch for ${job}`);
  console.log(`${job}: ${enabled ? "enabled" : "paused"} (${row.schedule}, ${row.timezone})\n${location(slug)}\nCommit .project.json and .candybars/${job}.candybar.toml in the project repo.`);
}
async function status(root: string, slug: string, client: CandybarClient) {
  const block = object(read(root).activity_report);
  const rows = (await client.list()).filter(r => r.name === name(slug) && !r.archived);
  const row = rows[0];
  let lastRun: unknown = null;
  if (row) { try { lastRun = (await client.invocations(row.id, 1))[0] ?? null; } catch { /* optional history */ } }
  const doc = read(root);
  const delivery = object(block.delivery);
  return { slug, enabled: block.enabled === true, candybar: row ? (row.enabled ? "enabled" : "paused") : "unregistered", schedule: row?.schedule ?? null, timezone: row?.timezone ?? null, lastRun, url: location(slug),
    delivery: Object.keys(delivery).length ? delivery : null, lastDelivery: lastDelivery(root, doc, slug) };
}
export function deliveryText(delivery: Obj | null, last: Obj | null): string {
  if (!delivery) return "weekly email off";
  const cc = Array.isArray(delivery.cc) && delivery.cc.length ? ` cc ${(delivery.cc as string[]).join(", ")}` : "";
  const head = `weekly email ${String(delivery.day ?? "mon")}: draft in ${String(delivery.account)} to ${(delivery.to as string[] ?? []).join(", ")}${cc}`;
  if (!last) return `${head}; none yet`;
  return `${head}; week ending ${String(last.week_end)} ${String(last.state)}${last.subject ? ` ("${String(last.subject)}")` : ""}`;
}
export function lastRunText(lastRun: unknown): string {
  const run = object(lastRun);
  if (!Object.keys(run).length) return "never run";
  const when = run.started_at ?? run.created_at ?? run.at ?? "";
  const result = run.result ?? run.status ?? run.outcome ?? "?";
  return `last run ${String(result)}${when ? ` at ${String(when)}` : ""}`;
}
function human(r: Awaited<ReturnType<typeof status>>): string {
  return `${r.slug}: config ${r.enabled ? "enabled" : "disabled"}, Candybar ${r.candybar}, ${r.schedule ?? "no schedule"}${r.timezone ? ` ${r.timezone}` : ""}, ${lastRunText(r.lastRun)}\n  ${r.url}\n  ${deliveryText(r.delivery, r.lastDelivery)}`;
}
export function registerDailyUpdateCli(program: Command): void {
  const cmd = program.command("daily-update").description("Manage project daily activity updates");
  cmd.command("enable [project]").option("--at <HH:MM>").action(async (project: string | undefined, opts: {at?: string}) => { const t = target(project); await change(t.root, t.slug, true, opts.at); });
  cmd.command("disable [project]").action(async (project?: string) => { const t = target(project); await change(t.root, t.slug, false); });
  cmd.command("deliver [project]")
    .description("Draft a weekly client email from the week's updates (never sends); --off stops it")
    .option("--to <emails>", "comma-separated recipients")
    .option("--cc <emails>", "comma-separated cc")
    .option("--day <ddd>", "weekday the draft is made: mon..sun (default mon)")
    .option("--account <email>", "Gmail account that holds the draft")
    .option("--off", "turn the weekly email off")
    .action((project: string | undefined, opts: {to?: string; cc?: string; day?: string; account?: string; off?: boolean}) => {
      const t = target(project);
      const doc = deliveryBlock(read(t.root), { to: list(opts.to), cc: list(opts.cc), day: opts.day, account: opts.account, off: opts.off });
      writeFileSync(join(t.root, ".project.json"), JSON.stringify(doc, null, 2) + "\n");
      const delivery = object(doc.activity_report).delivery;
      console.log(`${t.slug}: ${deliveryText(delivery ? object(delivery) : null, null)}\nCommit .project.json in the project repo.`);
    });
  cmd.command("status [project]").option("--json").action(async (project: string | undefined, opts: {json?: boolean}) => { const t = target(project); const result = await status(t.root, t.slug, candybarClient()); console.log(opts.json ? JSON.stringify(result, null, 2) : human(result)); });
  cmd.command("list").option("--json").action(async (opts: {json?: boolean}) => {
    let targets: {root: string; slug: string}[];
    try { targets = Object.values(loadProjectRegistry(projectRegistryPath()).projects).map(p => ({root: p.repo_path, slug: p.project_id ?? p.slug})); }
    catch { targets = [target()]; }
    const client = candybarClient();
    const results = await Promise.all(targets.map(async t => { try { return await status(t.root, t.slug, client); } catch (e) { return { slug: t.slug, error: String(e) }; } }));
    console.log(opts.json ? JSON.stringify(results, null, 2) : results.map(r => "error" in r ? `${r.slug}: ${r.error}` : human(r)).join("\n"));
  });
}
