// PJAN-79: `pj notebook bind` against isolated repositories and a controlled
// Open Notebook server, through Commander and the real HTTP client.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";
import { notebookParserFailureEnvelope, registerNotebookCli } from "../src/notebook/cli";
import { NotebookModule } from "../src/notebook/module";
import { mutationInputDigest, prepareRemoteMutation, transitionRemoteMutation } from "../src/notebook/remote-mutation-journal";
import { DEFAULT_NOTEBOOK_LIMITS } from "../src/notebook/types";
import { loadProjectRegistry, saveProjectRegistry, type ProjectRecord } from "../src/project/index";

type Notebook = { id: string; name: string; description: string; archived: boolean };
type Note = { id: string; notebook_id: string; title: string; content: string; note_type: string; created: string; updated: string };
type Result = { exit: number; stderr: string; envelope: { ok: boolean; command: string; project: { slug: string }; notebook: Record<string, unknown>; data: Record<string, unknown> | null; error: { code: string; message: string } | null } };

const DESCRIPTION = "Everything about the engagement.\n\nSecond paragraph.";
const GOOD = "notebook:good";
const workspace = realpathSync(mkdtempSync(join(tmpdir(), "pjan-79-bind-")));
let scenario = 0;

const remote = { notebooks: [] as Notebook[], notes: [] as Note[], writes: [] as string[], outage: "" as "" | "read" | "create" };
const server = createServer(async (request, response) => {
  const url = new URL(request.url!, "http://fixture");
  let text = "";
  for await (const chunk of request) text += chunk;
  const body = text ? JSON.parse(text) as Record<string, any> : {};
  const reply = (status: number, value: unknown): void => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value)); };
  if (request.method !== "GET") remote.writes.push(`${request.method} ${decodeURIComponent(url.pathname)}`);
  const [, , kind, rawId] = url.pathname.split("/");
  const id = rawId === undefined ? undefined : decodeURIComponent(rawId);
  if (kind === "notebooks" && !id && request.method === "GET") return reply(200, remote.notebooks);
  if (kind === "notebooks" && id && request.method === "PUT") {
    const found = remote.notebooks.find((item) => item.id === id);
    return found ? reply(200, Object.assign(found, body)) : reply(404, { detail: "no notebook" });
  }
  if (kind === "notes" && request.method === "POST" && !id) {
    if (remote.outage === "create") return reply(503, { detail: "fixture outage" });
    const stamp = "2026-12-31T00:00:00.000Z";
    const note: Note = { id: `note:${remote.notes.length + 1}`, notebook_id: body.notebook_id, title: body.title, content: body.content, note_type: body.note_type, created: stamp, updated: stamp };
    remote.notes.push(note);
    return reply(200, note);
  }
  if (kind === "notes" && remote.outage === "read") return reply(503, { detail: "fixture outage" });
  if (kind === "notes" && request.method === "GET" && !id) return reply(200, remote.notes.filter((item) => item.notebook_id === url.searchParams.get("notebook_id")));
  if (kind === "notes" && request.method === "GET") {
    const found = remote.notes.find((item) => item.id === id);
    return found ? reply(200, found) : reply(404, { detail: "no note" });
  }
  if (kind === "notes" && request.method === "PUT") {
    const found = remote.notes.find((item) => item.id === id);
    return found ? reply(200, Object.assign(found, body)) : reply(404, { detail: "no note" });
  }
  if (kind === "sources") return reply(200, []);
  return reply(405, { detail: "unexpected request" });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: hermeticEnv() });
  assert.equal(result.status, 0, result.stderr);
}

function record(slug: string, name: string, repo: string, notebook?: ProjectRecord["notebook"]): ProjectRecord {
  return {
    name, slug, repo_path: repo, description: `${name} project`, source_artifacts: [],
    template: { commonproject: { enabled: true, primary_language: "typescript" } },
    ticket_provider: { type: "plane", workspace: "33god", identifier: slug.replace(/[^a-z]/gu, "").slice(0, 5).toUpperCase(), board_id: "", state: "planned" },
    agents: {}, ...(notebook ? { notebook } : {}), created_at: "2026-12-31T00:00:00.000Z", updated_at: "2026-12-31T00:00:00.000Z",
  };
}

/** Three projects: `website` and `other` are declared, `bare` never mentions a notebook. */
function fixture(options: { policy?: Record<string, unknown>; website?: ProjectRecord["notebook"]; other?: ProjectRecord["notebook"]; sameOrigin?: boolean } = {}) {
  const base = join(workspace, `case-${scenario += 1}`);
  const registryPath = join(base, "registry.yaml");
  const stateRoot = join(base, "state");
  const policy = options.policy ?? { enabled: true, session_start_enabled: true, session_capture_enabled: false };
  const projects: Record<string, ProjectRecord> = {};
  const repos: Record<string, string> = {};
  for (const [slug, name, notebook] of [
    ["website", "Website", options.website ?? { state: "planned", notebook_name: "Website" }],
    ["other", "Other", options.other ?? { state: "planned", notebook_name: "Other" }],
    ["bare", "Bare", undefined],
  ] as const) {
    const repo = repos[slug] = join(base, slug);
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q");
    projects[slug] = record(slug, name, repo, notebook as ProjectRecord["notebook"]);
    writeFileSync(join(repo, ".project.json"), `${JSON.stringify({
      project_name: name, project_description: `${name} project`, project_slug: slug, repo_path: repo, x_unrelated: { keep: [1, 2] },
      ticket_provider: projects[slug]!.ticket_provider, agents: {},
      ...(notebook ? { notebook: { binding: notebook, policy } } : {}),
    }, null, 2)}\n`);
    git(repo, "add", ".project.json");
  }
  git(repos.website!, "remote", "add", "origin", "git@github.com:acme/website.git");
  git(repos.other!, "remote", "add", "origin", options.sameOrigin ? "https://github.com/Acme/Website" : "https://github.com/delorenj/other.git");
  saveProjectRegistry({
    schema_version: 1,
    notebook: { base_url: baseUrl, auth: { mode: "none" }, defaults: { enabled: true }, limits: { ...DEFAULT_NOTEBOOK_LIMITS } },
    projects,
  }, registryPath);
  remote.notebooks = [
    { id: GOOD, name: "Kept Name", description: DESCRIPTION, archived: false },
    { id: "notebook:spare", name: "Spare", description: "", archived: false },
  ];
  remote.notes = [{ id: "note:mine", notebook_id: GOOD, title: "Mine", content: "Do not touch", note_type: "human", created: "2026-12-01T00:00:00.000Z", updated: "2026-12-01T00:00:00.000Z" }];
  remote.writes = [];
  remote.outage = "";
  const module = new NotebookModule({ registryPath, stateRoot, env: { HOME: join(base, "home") } });
  const manifest = (slug: string): Record<string, any> => JSON.parse(readFileSync(join(repos[slug]!, ".project.json"), "utf8"));
  const snapshot = (): string => JSON.stringify([remote.notebooks, remote.notes, readFileSync(registryPath, "utf8"), ...Object.keys(repos).map((slug) => readFileSync(join(repos[slug]!, ".project.json"), "utf8"))]);
  return { base, repos, registryPath, stateRoot, module, manifest, snapshot };
}

async function pj(module: NotebookModule, cwd: string, ...args: string[]): Promise<Result> {
  const program = new Command();
  program.exitOverride();
  registerNotebookCli(program, module);
  const previous = { cwd: process.cwd(), exit: process.exitCode, out: process.stdout.write, err: process.stderr.write };
  let stdout = "";
  let stderr = "";
  process.chdir(cwd);
  process.exitCode = 0;
  try {
    (process.stdout as unknown as { write: (chunk: unknown) => boolean }).write = (chunk) => { stdout += String(chunk); return true; };
    (process.stderr as unknown as { write: (chunk: unknown) => boolean }).write = (chunk) => { stderr += String(chunk); return true; };
    await program.parseAsync(["node", "pj", "notebook", ...args, "--json"]);
    return { exit: Number(process.exitCode), stderr, envelope: JSON.parse(stdout) };
  } finally {
    process.stdout.write = previous.out;
    process.stderr.write = previous.err;
    process.exitCode = previous.exit;
    process.chdir(previous.cwd);
  }
}

async function refuses(f: ReturnType<typeof fixture>, code: string, message: RegExp, slug: string, args: string[], cwd = f.repos.website!): Promise<void> {
  const before = f.snapshot();
  const result = await pj(f.module, cwd, "bind", ...args);
  const label = args.join(" ");
  assert.equal(result.envelope.ok, false, label);
  assert.equal(result.envelope.error?.code, code, `${label}: ${result.envelope.error?.message}`);
  assert.match(result.envelope.error!.message, message);
  assert.equal(result.envelope.project.slug, slug, `${label} names the right project`);
  assert.notEqual(result.exit, 0);
  assert.equal(f.snapshot(), before, `${label} changes nothing`);
  assert.deepEqual(remote.writes, [], `${label} sends no write`);
}

try {
  // The default selector, and everything a successful bind must and must not touch.
  {
    const f = fixture();
    const before = f.manifest("website");
    const otherBefore = JSON.stringify([f.manifest("other"), loadProjectRegistry(f.registryPath).projects.other]);
    const bound = await pj(f.module, f.repos.website!, "bind", GOOD);
    assert.equal(bound.envelope.ok, true, JSON.stringify(bound.envelope.error));
    assert.equal(bound.exit, 0);
    assert.equal(bound.envelope.command, "notebook.bind");
    const overview = remote.notes.find((item) => item.title === "Project Overview")!;
    assert.deepEqual(bound.envelope.data, { changed: true, notebook_id: GOOD, overview_note_id: overview.id });
    assert.deepEqual(bound.envelope.notebook, { binding_state: "linked", health: "healthy", id: GOOD, name: "Kept Name" });

    assert.equal(remote.notebooks.length, 2, "no notebook is created");
    assert.deepEqual(remote.notebooks[0], { id: GOOD, name: "Kept Name", description: `pjangler.project.v1:website\n\n${DESCRIPTION}`, archived: false }, "the name and description survive");
    assert.equal(remote.notes.length, 2, "one Overview is added");
    assert.equal(remote.notes[0]!.content, "Do not touch");

    const after = f.manifest("website");
    assert.deepEqual(after.notebook.binding, { state: "linked", notebook_name: "Kept Name", notebook_id: GOOD, overview_note_id: overview.id });
    assert.deepEqual(after.notebook.policy, before.notebook.policy, "the policy is unchanged");
    assert.equal(after.notebook.display_name, "Kept Name");
    assert.deepEqual({ ...after, notebook: null }, { ...before, notebook: null }, "unrelated manifest fields are unchanged");
    assert.equal(JSON.stringify([f.manifest("other"), loadProjectRegistry(f.registryPath).projects.other]), otherBefore, "the other project is unchanged");
    assert.equal(loadProjectRegistry(f.registryPath).projects.website!.notebook!.notebook_id, GOOD);

    const observed = await f.module.audit(f.repos.website!, false);
    assert.equal(observed.data.remote_check, "pass", JSON.stringify(observed.data.rules.filter((rule) => rule.status === "fail")));

    remote.writes = [];
    const settled = f.snapshot();
    const again = await pj(f.module, f.repos.website!, "bind", GOOD);
    assert.deepEqual(again.envelope.data, { changed: false, notebook_id: GOOD, overview_note_id: overview.id });
    assert.equal(f.snapshot(), settled, "a repeat bind changes nothing");
    assert.deepEqual(remote.writes, [], "a repeat bind sends no write");
    await f.module.create(f.repos.website!, true);
    assert.equal(f.snapshot(), settled, "a later create keeps the adopted name and description");

    await refuses(f, "CONFLICT", /already bound to notebook:good/u, "website", ["notebook:spare"]);
    await refuses(f, "CROSS_PROJECT", /already bound to project website/u, "other", [GOOD, "-p", "other"]);
  }

  // Every explicit selector resolves the same project from an unrelated directory.
  mkdirSync(homedir(), { recursive: true });
  for (const select of [
    (f: ReturnType<typeof fixture>) => ["-d", f.repos.website!],
    (f: ReturnType<typeof fixture>) => ["--dir", join("..", `case-${scenario}`, "website")],
    () => ["-p", "website"],
    () => ["--project-id", "WEBSITE"],
    () => ["--repo", "acme/website"],
    () => ["--repo", "Acme/Website"],
  ]) {
    const f = fixture();
    const elsewhere = join(f.base, "..");
    const args = select(f).map((item) => item.replace(/^\.\.\//u, "./"));
    const bound = await pj(f.module, elsewhere, "bind", GOOD, ...args);
    assert.equal(bound.envelope.ok, true, `${args.join(" ")}: ${bound.envelope.error?.message}`);
    assert.equal(bound.envelope.project.slug, "website");
    assert.equal(f.manifest("website").notebook.binding.notebook_id, GOOD);
  }
  {
    const f = fixture();
    const underHome = join(homedir(), "code", "tilde");
    mkdirSync(underHome, { recursive: true });
    const registry = loadProjectRegistry(f.registryPath);
    registry.projects.tilde = record("tilde", "Tilde", underHome, { state: "planned" });
    saveProjectRegistry(registry, f.registryPath);
    const bound = await pj(f.module, workspace, "bind", GOOD, "-d", "~/code/tilde");
    assert.equal(bound.envelope.ok, true, bound.envelope.error?.message);
    assert.equal(bound.envelope.project.slug, "tilde", "a quoted ~ is expanded");
  }

  // A registered project with no notebook block gets one, with session hooks off.
  {
    const f = fixture();
    const bound = await pj(f.module, workspace, "bind", GOOD, "-p", "bare");
    assert.equal(bound.envelope.ok, true, bound.envelope.error?.message);
    assert.deepEqual(f.manifest("bare").notebook.policy, { enabled: true, session_start_enabled: false, session_capture_enabled: false });
    assert.equal(f.manifest("bare").notebook.binding.state, "linked");
  }

  // A display name already in the manifest is the declared name and wins.
  {
    const f = fixture();
    const manifest = f.manifest("website");
    manifest.notebook.display_name = "Declared";
    writeFileSync(join(f.repos.website!, ".project.json"), JSON.stringify(manifest));
    assert.equal((await pj(f.module, f.repos.website!, "bind", GOOD)).envelope.ok, true);
    assert.equal(remote.notebooks[0]!.name, "Declared");
  }

  // Refusals.
  {
    const f = fixture({ sameOrigin: true });
    await refuses(f, "INVALID_INPUT", /only one of/u, "unknown", [GOOD, "-p", "website", "-d", f.repos.website!]);
    await refuses(f, "INVALID_INPUT", /only one of/u, "unknown", [GOOD, "-p", "website", "--repo", "a/b"]);
    await refuses(f, "INVALID_INPUT", /must not be empty/u, "unknown", [GOOD, "-p", ""]);
    await refuses(f, "INVALID_INPUT", /%3A/u, "website", ["notebook%3Agood"]);
    await refuses(f, "INVALID_INPUT", /owner\/repo/u, "unknown", [GOOD, "--repo", "https://github.com/a/b"]);
    await refuses(f, "NOT_FOUND", /not registered/u, "unknown", [GOOD, "-d", f.base]);
    await refuses(f, "NOT_FOUND", /not registered/u, "unknown", [GOOD, "-p", "nobody"]);
    await refuses(f, "NOT_FOUND", /pjangler init/u, "unknown", [GOOD, "--repo", "delorenj/elsewhere"]);
    await refuses(f, "CONFLICT", /other, website/u, "unknown", [GOOD, "--repo", "acme/website"]);
    await refuses(f, "NOT_FOUND", /no notebook notebook:missing/u, "website", ["notebook:missing"]);
    remote.notebooks[0]!.archived = true;
    await refuses(f, "CONFLICT", /archived/u, "website", [GOOD]);
    remote.notebooks[0]!.archived = false;
    remote.notebooks[0]!.description = "pjangler.project.v1:somebody\nTheirs";
    await refuses(f, "CROSS_PROJECT", /belongs to project somebody/u, "website", [GOOD]);
    remote.notebooks[0]!.description = "x".repeat(16_384);
    await refuses(f, "CONFLICT", /too long/u, "website", [GOOD]);
    remote.notebooks[0]!.description = DESCRIPTION;
    remote.notebooks[1]!.description = "pjangler.project.v1:website\nAlready made";
    await refuses(f, "CONFLICT", /already owns notebook notebook:spare/u, "website", [GOOD]);
    remote.notebooks[1]!.description = "";
    const journal = prepareRemoteMutation({ root: f.stateRoot, projectSlug: "website", kind: "notebook.create", logicalMarker: "pjangler.project.v1:website", inputDigest: mutationInputDigest({ kind: "notebook.create" }) });
    transitionRemoteMutation({ root: f.stateRoot, journal, state: "reconciled", candidateIds: ["notebook:lost"], diagnostic: null });
    await refuses(f, "CONFLICT", /unfinished notebook creation for notebook:lost/u, "website", [GOOD]);
  }
  await refuses(fixture({ policy: { enabled: false } }), "NOT_CONFIGURED", /turned off/u, "website", [GOOD]);
  await refuses(fixture({ website: { state: "disabled" } }), "NOT_CONFIGURED", /turned off/u, "website", [GOOD]);

  // An outage halfway records no binding. Unless the Overview may already have
  // been posted, the same command finishes the job; then it never posts a second.
  for (const [outage, retry] of [["read", true], ["create", false]] as const) {
    const f = fixture();
    const manifest = JSON.stringify(f.manifest("website"));
    remote.outage = outage;
    const failed = await pj(f.module, f.repos.website!, "bind", GOOD);
    assert.equal(failed.envelope.error?.code, "SERVICE_UNAVAILABLE", failed.envelope.error?.message);
    assert.equal(JSON.stringify(f.manifest("website")), manifest, "a failed bind records no binding");
    remote.outage = "";
    const retried = await pj(f.module, f.repos.website!, "bind", GOOD);
    assert.equal(retried.envelope.ok, retry, `${outage}: ${retried.envelope.error?.message}`);
    assert.equal(remote.notes.filter((item) => item.title === "Project Overview").length, retry ? 1 : 0);
    assert.equal(remote.notebooks[0]!.description, `pjangler.project.v1:website\n\n${DESCRIPTION}`, "the project line is added once");
  }

  // The registry service: it writes only the binding, so the kept name must still reach the manifest.
  {
    const f = fixture();
    const registry = loadProjectRegistry(f.registryPath);
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
      import { createServer } from 'node:http';
      import { readFileSync, writeFileSync } from 'node:fs';
      let body = ''; for await (const chunk of process.stdin) body += chunk;
      let registry = JSON.parse(body);
      const server = createServer(async (req, res) => {
        if (req.method === 'PUT') {
          let text = ''; for await (const chunk of req) text += chunk;
          registry = JSON.parse(text);
          for (const record of Object.values(registry.projects)) {
            if (!record.notebook) continue;
            const path = record.repo_path + '/.project.json';
            const manifest = JSON.parse(readFileSync(path, 'utf8'));
            manifest.notebook = { ...manifest.notebook, binding: record.notebook };
            writeFileSync(path, JSON.stringify(manifest, null, 2) + String.fromCharCode(10));
          }
        }
        res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(registry));
      });
      server.listen(0, '127.0.0.1', () => console.log(server.address().port));
    `], { stdio: ["pipe", "pipe", "inherit"], env: hermeticEnv() });
    for (const project of Object.values(registry.projects)) project.project_id = project.slug;
    child.stdin.end(JSON.stringify(registry));
    try {
      const [port] = await once(child.stdout, "data");
      const module = new NotebookModule({ registryPath: `http://127.0.0.1:${String(port).trim()}`, stateRoot: f.stateRoot, env: { HOME: join(f.base, "home") } });
      const bound = await pj(module, f.repos.website!, "bind", GOOD);
      assert.equal(bound.envelope.ok, true, bound.envelope.error?.message);
      assert.equal(f.manifest("website").notebook.binding.notebook_id, GOOD);
      assert.equal(f.manifest("website").notebook.display_name, "Kept Name");
      assert.equal((await module.audit(f.repos.website!, false)).data.remote_check, "pass");
      remote.writes = [];
      assert.equal((await pj(module, f.repos.website!, "bind", GOOD)).envelope.data!.changed, false);
      assert.deepEqual(remote.writes, []);
    } finally {
      child.kill();
      await once(child, "exit");
    }
  }

  // Help and parser failures.
  {
    const f = fixture();
    const program = new Command();
    registerNotebookCli(program, f.module);
    const bind = program.commands[0]!.commands.find((item) => item.name() === "bind")!;
    let help = "";
    bind.configureOutput({ writeOut: (text) => { help += text; } });
    bind.outputHelp();
    for (const expected of ["--dir <path>", "--project-id <id>", "--repo <owner/repo>", "notebook:0a1b2c3d4e5f6g7h8i9j", "already bound to another notebook", "no registered checkout is refused"]) assert.ok(help.includes(expected), `help mentions ${expected}`);
    const envelope = notebookParserFailureEnvelope(["notebook", "bind", "--json"], f.module);
    assert.equal(envelope.command, "notebook.bind");
    assert.equal(envelope.error?.code, "INVALID_INPUT");
  }

  console.log("pjan-79 notebook bind: ok");
} finally {
  server.close();
  rmSync(workspace, { recursive: true, force: true });
}
