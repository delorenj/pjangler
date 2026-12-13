// Adapted from project-graveyard (scripts/graveyard.py), Copyright Shubham Saboo /
// awesome-llm-apps, licensed under the Apache License, Version 2.0. Modified for
// pjangler (PJAN-247): the default corpse source is the pjangler registry, and the
// registry's own lifecycle status (archived, planned, active-but-silent) joins the
// autopsy. See skills/project-graveyard/NOTICE.
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { autopsy, lifespanDays, median, pulse, readRepo, type Cause, type GitRunner, type RepoFacts } from "./autopsy";
import { canonical, findRepos, findUnversioned } from "./scan";
import { readState, writeState, overlaps, type GraveyardState, type ScanEntry } from "./state";

export interface RegistryProject { slug: string; name?: string; repo_path: string; status?: string; description?: string }

export interface GraveyardOptions {
  roots: string[];
  days: number;
  json?: string;
  includeForeign: boolean;
  max: number;
  redact: boolean;
  me: string[];
  art: boolean;
  /** Resolved state file path, or null when state is disabled (--no-state). */
  state: string | null;
  markResurrected?: string;
  match?: string;
  includeAutomated?: boolean;
  sweepMin?: number;
  ignoreSubject?: string[];
}

export interface GraveyardIO {
  out: (line?: string) => void;
  err: (line: string) => void;
  /** Seconds since epoch. */
  now: number;
  git: GitRunner;
  /** Registry projects, or throws when the registry cannot be read. */
  registry: () => RegistryProject[];
  writeJson: (path: string, value: unknown) => void;
}

export interface Corpse extends RepoFacts {
  real_name?: string;
  real_path?: string;
  project_id?: string;
  registry_status?: string;
  causes?: Cause[];
  pulse?: number;
  pulse_why?: string[];
  missing?: string[];
  lifespan_days?: number;
}

const pad = (n: number): string => String(n).padStart(2, "0");
// Python's "%-30s" % name[:30]: slice and pad by code point, not UTF-16 unit,
// so an astral character (emoji) in a name lines up like upstream.
const col30 = (name: string): string => { const cps = [...name].slice(0, 30); return cps.join("") + " ".repeat(30 - cps.length); };
function isoDay(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function isoSeconds(ts: number): string {
  const d = new Date(ts * 1000);
  return `${isoDay(ts)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function fmtDate(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.toLocaleString("en-US", { month: "short" })} ${d.getFullYear()}`;
}

function ownEmails(io: GraveyardIO, me: string[]): Set<string> {
  const found = [io.git(["config", "--global", "user.email"]), io.git(["config", "user.email"])].filter(Boolean);
  return new Set([...found.map((e) => e.toLowerCase()), ...me.map((e) => e.trim().toLowerCase()).filter(Boolean)]);
}

function registryIndex(io: GraveyardIO, required: boolean): Map<string, RegistryProject> {
  const index = new Map<string, RegistryProject>();
  let projects: RegistryProject[];
  try { projects = io.registry(); } catch (error) {
    if (required) throw error;
    return index;
  }
  for (const project of projects) if (project.repo_path) index.set(canonical(project.repo_path), project);
  return index;
}

function resolveTarget(target: string, io: GraveyardIO): string {
  try {
    const hit = io.registry().find((p) => p.slug?.toLowerCase() === target.toLowerCase());
    if (hit?.repo_path) return canonical(hit.repo_path);
  } catch { /* not a project id, or no registry: treat as a path */ }
  return canonical(target);
}

function necromancer(options: GraveyardOptions, io: GraveyardIO): number {
  const text = options.match!;
  const state: GraveyardState = options.state ? readState(options.state) : { resurrections: [], last_scan: null };
  const seen = new Set<string>();
  const lines: string[] = [];
  const corpses: Array<[ScanEntry, string]> = [
    ...(state.last_scan?.dead ?? []).map((e): [ScanEntry, string] => [e, "dead"]),
    ...(state.last_scan?.archived ?? []).map((e): [ScanEntry, string] => [e, "archived"]),
  ];
  for (const [entry, kind] of corpses) {
    if (!overlaps(text, `${entry.name} ${entry.project_id ?? ""}`)) continue;
    seen.add(entry.path);
    const detail = [kind, entry.cause?.replace(/_/g, " "), entry.pulse === undefined ? undefined : `pulse ${entry.pulse}/100`].filter(Boolean).join(", ");
    lines.push(`- ${entry.name} (${detail}) ${entry.path}`);
  }
  try {
    for (const project of io.registry()) {
      const path = project.repo_path ? canonical(project.repo_path) : "";
      if (seen.has(path) || seen.has(project.repo_path)) continue;
      if (!overlaps(text, `${project.slug} ${project.name ?? ""} ${project.description ?? ""}`)) continue;
      seen.add(path);
      lines.push(`- ${project.slug} (registered, ${project.status ?? "active"}) ${project.repo_path}`);
    }
  } catch { /* the registry is optional for a lookup */ }
  if (!lines.length) {
    io.out(`no prior attempts found for "${text}"${state.last_scan ? "" : " (no graveyard scan recorded yet; run pj graveyard first)"}`);
    return 0;
  }
  io.out(`NECROMANCER · prior attempts matching "${text}"`);
  for (const line of lines) io.out(line);
  return 0;
}

export function runGraveyard(options: GraveyardOptions, io: GraveyardIO): number {
  const out = io.out;
  let state: GraveyardState = { resurrections: [], last_scan: null };
  if (options.state && existsSync(options.state)) {
    try { state = readState(options.state); } catch {
      io.err(`warning: could not read state file ${options.state}; starting fresh`);
    }
  }

  if (options.markResurrected) {
    if (!options.state) {
      io.err("error: --mark-resurrected needs a state file (drop --no-state, or pass --state FILE)");
      return 2;
    }
    const target = resolveTarget(options.markResurrected, io);
    state.resurrections = state.resurrections.filter((r) => r.path !== target);
    state.resurrections.push({ path: target, name: basename(target), date: isoDay(io.now) });
    writeState(options.state, state);
    out(`recorded: ${basename(target)} resurrected ${isoDay(io.now)}. The next scan holds it to that.`);
    return 0;
  }

  if (options.match !== undefined) return necromancer(options, io);

  const registryMode = options.roots.length === 0;
  const registry = registryIndex(io, registryMode);
  const myEmails = ownEmails(io, options.me);

  let paths: string[];
  let unversioned: string[];
  const archived: RegistryProject[] = [];
  const planned: RegistryProject[] = [];
  const missingOnDisk: RegistryProject[] = [];
  if (registryMode) {
    paths = []; unversioned = [];
    const seen = new Set<string>();
    for (const [path, project] of [...registry.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (seen.has(path)) continue;
      seen.add(path);
      if (project.status === "archived") { archived.push(project); continue; }
      if (project.status === "planned") { planned.push(project); continue; }
      if (!existsSync(path)) { missingOnDisk.push(project); continue; }
      if (existsSync(`${path}/.git`)) paths.push(path);
      else unversioned.push(path);
    }
  } else {
    paths = findRepos(options.roots);
    unversioned = findUnversioned(options.roots, paths);
  }
  const where = registryMode ? "the pjangler registry" : options.roots.join(", ");

  if (!paths.length) {
    out(`No git repos found under: ${where}`);
    if (unversioned.length) {
      if (options.redact) out(`But ${unversioned.length} project folder(s) with no git at all`);
      else out(`But ${unversioned.length} project folder(s) with no git at all: ${unversioned.slice(0, 8).map((p) => basename(p)).join(", ")}`);
      out("No history means no autopsy — get them under git before they rot further.");
    }
    out(registryMode ? "Register projects with pj init, or pass the directories where your projects live." : "Pass the directories where your projects actually live.");
    return 1;
  }
  if (paths.length > options.max) {
    io.err(`(found ${paths.length} repos; reading the first ${options.max} — raise --max to widen)`);
    paths = paths.slice(0, options.max);
  }
  if (paths.length > 15) io.err(`reading ${paths.length} repos (a few seconds each on big histories)...`);

  const repos: Corpse[] = [];
  const scanned: Corpse[] = [];
  const skipped: string[] = [];
  for (const path of paths) {
    const facts = readRepo(path, myEmails, io.git, options.includeAutomated) as Corpse | null;
    if (!facts) continue;
    scanned.push(facts);
    if (!options.includeForeign && myEmails.size && facts.mine / facts.commits < 0.2) {
      skipped.push(facts.name);
      continue;
    }
    const project = registry.get(path);
    if (project) { facts.project_id = project.slug; facts.registry_status = project.status ?? "active"; }
    repos.push(facts);
  }
  const foreign = skipped.length;

  const ignored = new Map<string, number>();
  if (!options.includeAutomated) {
    const patterns = [/pj migrate/i, /sync template/i, /\(gitmark\)/i, /checkpoint:/i, ...(options.ignoreSubject ?? []).map((s) => new RegExp(s, "i"))];
    const groups = new Map<string, Array<{ repo: Corpse; commit: NonNullable<Corpse["history"]>[number] }>>();
    for (const repo of scanned) for (const commit of repo.history ?? []) {
      // Exact subject (criterion 1a). Sweeps whose subject carries a varying sha,
      // like "sync template <sha>", are caught by the built-in patterns instead.
      const key = commit.msg;
      const group = groups.get(key) ?? []; group.push({ repo, commit }); groups.set(key, group);
    }
    const sweep = new Set<NonNullable<Corpse["history"]>[number]>();
    for (const group of groups.values()) {
      group.sort((a, b) => a.commit.at - b.commit.at);
      const counts = new Map<Corpse, number>();
      const delta = new Int32Array(group.length + 1);
      let right = 0;
      for (let left = 0; left < group.length; left++) {
        while (right < group.length && group[right]!.commit.at - group[left]!.commit.at <= 7 * 86400) {
          const repo = group[right++]!.repo; counts.set(repo, (counts.get(repo) ?? 0) + 1);
        }
        if (counts.size >= (options.sweepMin ?? 3)) { delta[left]!++; delta[right]!--; }
        const repo = group[left]!.repo; const count = counts.get(repo)! - 1;
        if (count) counts.set(repo, count); else counts.delete(repo);
      }
      let active = 0;
      for (let i = 0; i < group.length; i++) { active += delta[i]!; if (active) sweep.add(group[i]!.commit); }
    }
    for (const repo of repos) {
      repo.last_any ??= repo.last;
      const human = (repo.history ?? []).filter((commit) => {
        const automated = sweep.has(commit) || /\[bot\]\s*$/i.test(commit.author) || patterns.some((p) => p.test(commit.msg));
        if (automated) ignored.set(commit.msg, (ignored.get(commit.msg) ?? 0) + 1);
        return !automated;
      });
      repo.noHuman = human.length === 0;
      if (human.length) {
        repo.first = human[0]!.at;
        repo.last = human[human.length - 1]!.at;
      }
    }
  }

  if (options.redact) {
    [...repos].sort((a, b) => a.first - b.first).forEach((r, i) => {
      r.real_name = r.name;
      r.real_path = r.path;
      r.name = `project-${i + 1}`;
      r.path = "(redacted)";
      if (r.remote) r.remote = "(redacted)";
      if (r.project_id) r.project_id = "(redacted)";
    });
  }

  const cutoff = io.now - options.days * 86400;
  const silent = repos.filter((r) => r.noHuman || r.last < cutoff);
  const alive = repos.filter((r) => !r.noHuman && r.last >= cutoff);
  const finished = silent.filter((r) => !r.noHuman && r.remote && r.has_readme && (r.has_deploy || r.has_tags));
  const dead = silent.filter((r) => !finished.includes(r)).sort((a, b) => b.last - a.last);

  for (const r of dead) {
    r.causes = autopsy(r, repos);
    const [score, why, missing] = pulse(r, io.now);
    r.pulse = score; r.pulse_why = why; r.missing = missing;
    r.lifespan_days = lifespanDays(r);
  }
  const drift = (options.includeAutomated ? dead : [...dead, ...finished]).filter((r) => r.registry_status === "active");
  for (const r of drift) if (!r.causes) { r.causes = autopsy(r, repos); r.pulse = pulse(r, io.now)[0]; }

  // ---- census ----
  const totalDays = dead.reduce((sum, r) => sum + (r.lifespan_days ?? 0), 0);
  out();
  if (options.art) {
    out("          .--------.");
    out("         /          \\");
    out("        |   R.I.P.   |");
    out("        |    your    |");
    out(registryMode ? "        | registered |" : "        |    side    |");
    out("        |  projects  |");
    out("     ___|____________|___");
    out("    ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~");
    out();
  }
  out(`GRAVEYARD REPORT · ${isoDay(io.now)}${registryMode ? " · source: pjangler registry" : ""}`);
  out("=".repeat(60));
  out(`repos scanned: ${repos.length + foreign}   alive: ${alive.length}   finished: ${finished.length}   dead: ${dead.length}   not yours (skipped): ${foreign}`);
  const ignoredCount = [...ignored.values()].reduce((a, b) => a + b, 0);
  if (!options.includeAutomated) {
    const top = options.redact ? "redacted" : [...ignored].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([s, n]) => `${s} (${n})`).join(", ") || "none";
    out(`${ignoredCount} commits ignored as automated (top: ${top})`);
  }
  if (finished.length) out(`finished (shipped, just stable — not corpses): ${finished.slice(0, 8).map((r) => r.name).join(", ")}`);
  if (skipped.length) {
    if (options.redact) out(`skipped as not-yours (by commit email): ${skipped.length} repo(s)`);
    else out(`skipped as not-yours (by commit email): ${skipped.slice(0, 10).join(", ")}${skipped.length > 10 ? " …" : ""}`);
    out("  (yours under another email? rerun with --me that@email.com, or --include-foreign)");
  }
  if (archived.length) {
    if (options.redact) out(`archived in registry (buried on purpose, not autopsied): ${archived.length} project(s)`);
    else out(`archived in registry (buried on purpose, not autopsied): ${archived.slice(0, 8).map((p) => p.slug).join(", ")}${archived.length > 8 ? " …" : ""}`);
  }
  if (planned.length) out(`planned in registry (not started, skipped): ${planned.length} project(s)`);
  if (missingOnDisk.length) {
    if (options.redact) out(`registered but missing on disk: ${missingOnDisk.length} project(s)`);
    else out(`registered but missing on disk: ${missingOnDisk.slice(0, 8).map((p) => p.slug).join(", ")}${missingOnDisk.length > 8 ? " …" : ""}`);
  }
  if (unversioned.length) {
    if (options.redact) out(`unversioned (no git — died before their first commit): ${unversioned.length} project folder(s)`);
    else out(`unversioned (no git — died before their first commit): ${unversioned.slice(0, 8).map((p) => basename(p)).join(", ")}${unversioned.length > 8 ? " …" : ""}`);
    out("  no history means no autopsy; `git init` is the only medicine here");
  }
  if (!dead.length) {
    out("\nNo corpses. Either you finish everything or you delete the evidence.");
    // Retain the historical upstream early return requested by PJAN-248.
    // Current upstream now writes empty reports; this is intentional compatibility drift.
    if (options.includeAutomated) return 0;
  } else {
    out(`combined lifespan of the dead: ~${totalDays} days of your life`);
    const oldest = dead.reduce((a, b) => (b.last < a.last ? b : a));
    out(`oldest corpse: ${oldest.name} (${oldest.noHuman ? "no human commits" : `silent since ${fmtDate(oldest.last)}`})`);

    // ---- the dead ----
    out("\nTHE DEAD" + " ".repeat(24) + "lived      commits  cause of death");
    out("-".repeat(60));
    for (const r of dead) {
      const cause = r.causes![0]![0].replace(/_/g, " ");
      out(`${col30(r.name)} ${String(r.lifespan_days).padStart(4)}d ${String(r.commits).padStart(9)}   ${cause}`);
    }

    // ---- patterns ----
    out("\nPATTERNS");
    out("-".repeat(60));
    const med = Math.trunc(median(dead.map((r) => r.lifespan_days!)));
    out(`- median lifespan of a dead project: ${med} day${med === 1 ? "" : "s"}`);
    const burst = dead.filter((r) => r.lifespan_days! <= 1 && r.commits >= 5);
    if (burst.length >= 2) out(`- ${burst.length} projects lived exactly one day: built in a single burst, never reopened.`);
    const shiny = dead.filter((r) => r.causes![0]![0] === "shiny_object");
    if (shiny.length) {
      out(`- ${shiny.length} of ${dead.length} were killed by a newer project. You don't abandon projects;`);
      out("  you leave them for younger ones.");
    }
    const walls = dead.filter((r) => ["auth_wall", "payments_wall"].includes(r.causes![0]![0]));
    if (walls.length >= 2) {
      out(`- ${walls.length} projects died at the same wall (auth/payments). That wall isn't moving;`);
      out("  your approach to it has to.");
    }
    const fear = dead.filter((r) => r.causes!.some((c) => c[0] === "deploy_fear"));
    if (fear.length) out(`- ${fear.length} finished project(s) never shipped. Building was never the problem.`);
    if (drift.length && dead.length) {
      const names = options.redact ? "" : `: ${drift.slice(0, 10).map((r) => r.project_id).join(", ")}${drift.length > 10 ? " …" : ""}`;
      out(`- ${drift.length} project(s) still marked active in the registry have been silent ${options.days}+ days${names}.`);
      out("  The registry says alive; git says otherwise. Recommit, or archive them honestly.");
    }
  }

  if (!dead.length && drift.length) {
    const names = options.redact ? "" : `: ${drift.slice(0, 10).map((r) => r.project_id).join(", ")}${drift.length > 10 ? " …" : ""}`;
    out(`${drift.length} project(s) still marked active in the registry have been silent ${options.days}+ days${names}.`);
  }

  // ---- relapse watch ----
  if (state.resurrections.length) {
    const byPath = new Map(repos.map((r) => [r.real_path ?? r.path, r] as const));
    const lines: string[] = [];
    for (const res of state.resurrections) {
      const r = byPath.get(res.path);
      if (!r) {
        lines.push(`- ${options.redact ? "a resurrected project" : res.name}: resurrected ${res.date}, no longer found on disk. Buried for good, or moved.`);
        continue;
      }
      const name = options.redact ? r.name : res.name;
      if (r.noHuman) { lines.push(`- ${name}: resurrected ${res.date}, no human commits found. It's dying again — decide: recommit or bury it honestly.`); continue; }
      const silentDays = Math.trunc((io.now - r.last) / 86400);
      if (silentDays > 14) lines.push(`- ${name}: resurrected ${res.date}, silent for ${silentDays} days since. It's dying again — decide: recommit or bury it honestly.`);
      else lines.push(`- ${name}: resurrected ${res.date}, last commit ${silentDays}d ago. Holding.`);
    }
    out("\nRELAPSE WATCH");
    out("-".repeat(60));
    for (const line of lines) out(line);
  }

  if (dead.length) {
    out("\nSTRONGEST PULSE --------/\\_/\\-------- (most resurrectable)");
    out("-".repeat(60));
    for (const r of [...dead].sort((a, b) => b.pulse! - a.pulse!).slice(0, 3)) {
      out(`${col30(r.name)} pulse ${r.pulse}/100`);
      out(`   evidence: ${r.pulse_why!.join("; ") || "not much"}`);
      out(`   cause:    ${r.causes![0]![1]}`);
      if (r.missing!.length) out(`   to ship:  needs ${r.missing!.join(", ")}`);
    }
    out();
  }

  if (options.json) {
    const pick = (r: Corpse) => ({ name: r.name, path: r.path, last: r.noHuman ? null : r.last, ...(!options.includeAutomated ? { last_any: r.last_any } : {}), commits: r.commits, ...(r.project_id ? { project_id: r.project_id } : {}) });
    const omit = new Set(["messages", "gaps", "last_touched", "real_name", "real_path", "history", "noHuman"]);
    io.writeJson(options.json, {
      generated: isoSeconds(io.now),
      days_threshold: options.days,
      ...(!options.includeAutomated ? { automated_commits_ignored: ignoredCount } : {}),
      ...(!options.includeAutomated || registryMode ? { source: registryMode ? "registry" : "roots" } : {}),
      alive: alive.map(pick),
      finished: finished.map(pick),
      unversioned: unversioned.map((u, i) => options.redact ? { name: `unversioned-${i + 1}`, path: "(redacted)" } : { name: basename(u), path: u }),
      ...(!options.includeAutomated || registryMode ? {
        archived: archived.map((p, i) => options.redact ? { name: `archived-${i + 1}`, path: "(redacted)" } : { name: p.slug, path: p.repo_path, project_id: p.slug }),
        planned: planned.length,
        registry_drift: drift.map((r) => ({ name: r.name, project_id: r.project_id, last: r.noHuman ? null : r.last, cause: r.causes![0]![0], pulse: r.pulse })),
      } : {}),
      dead: dead.map((r) => ({ ...Object.fromEntries(Object.entries(r).filter(([k]) => !omit.has(k))), ...(r.noHuman ? { first: null, last: null } : {}) })),
    });
    out(`full report: ${options.json}`);
  }

  if (options.state) {
    const entry = (r: Corpse): ScanEntry => ({ name: r.real_name ?? r.name, path: r.real_path ?? r.path, ...(r.project_id ? { project_id: registry.get(r.real_path ?? r.path)?.slug ?? r.project_id } : {}) });
    state.last_scan = {
      date: isoDay(io.now),
      roots: registryMode ? ["(pjangler registry)"] : options.roots.map((r) => canonical(r)),
      dead: dead.map((r) => ({ ...entry(r), cause: r.causes![0]![0], pulse: r.pulse })),
      alive: alive.map(entry),
      finished: finished.map(entry),
      archived: archived.map((p) => ({ name: p.slug, path: canonical(p.repo_path), project_id: p.slug })),
      unversioned: unversioned.map((u) => ({ name: basename(u), path: u })),
    };
    writeState(options.state, state);
  }
  return 0;
}

