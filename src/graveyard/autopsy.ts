// Adapted from project-graveyard, Copyright Shubham Saboo / awesome-llm-apps,
// licensed under the Apache License, Version 2.0.
import { spawnSync } from "node:child_process";
import { basename } from "node:path";
import { codePointCompare } from "./scan";

export interface GraveyardCommit { at: number; email: string; author: string; msg: string }
export interface RepoFacts {
  history?: GraveyardCommit[]; last_any?: number; noHuman?: boolean;
  path: string; name: string; first: number; last: number; commits: number; mine: number;
  messages: string[]; remote: string; files: number; top_dirs: number; last_touched: string;
  has_deploy: boolean; has_tags: boolean; has_tests: boolean; has_readme: boolean;
  config_ratio: number; gaps: number[];
}
export type GitRunner = (args: string[], cwd?: string) => string;
export const git: GitRunner = (args, cwd) => {
  try {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 30_000 });
    if (result.status !== 0) return "";
    // Do not trim a subject's Unicode or whitespace when reading commit records.
    return args.includes("--format=%at%x00%ae%x00%an%x00%s") ? result.stdout.replace(/\n$/, "") : result.stdout.trim();
  } catch { return ""; }
};
const configFiles = new Set(["package.json", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "tsconfig.json", "webpack.config.js", "vite.config.js", "vite.config.ts", "babel.config.js", ".eslintrc", ".eslintrc.js", ".eslintrc.json", ".prettierrc", "jest.config.js", "requirements.txt", "pyproject.toml", "setup.py", "setup.cfg", "Pipfile", "Dockerfile", "docker-compose.yml", ".gitignore", "Makefile", ".env.example", "tailwind.config.js", "postcss.config.js", "next.config.js", "next.config.mjs"]);
const deployMarkers = ["vercel.json", "netlify.toml", "fly.toml", "render.yaml", "Procfile", "app.yaml", "wrangler.toml", "railway.json", ".github/workflows"];
// Python str.splitlines() boundaries, so a subject carrying U+2028/U+2029 (or
// another separator Python splits on) parses like upstream instead of dropping
// the commit.
const lines = (s: string): string[] => s ? s.split(/\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/).filter(Boolean) : [];

export function readRepo(path: string, emails: Set<string>, run: GitRunner = git, compatibility = false): RepoFacts | null {
  const log = run(["log", "--format=%at%x00%ae%x00%an%x00%s", "--no-merges"], path);
  // Git separates records with LF; other Unicode line separators belong to the subject.
  // Upstream deliberately uses Python splitlines(), retained only for compatibility.
  const records = compatibility ? lines(log.trim()) : log.split("\n").filter(Boolean);
  const commits = records.flatMap(line => {
    const match = /^(\d+)\0([^\0]*)\0([^\0]*)\0([\s\S]*)$/.exec(line);
    return match ? [{ at: Number(match[1]), email: match[2]!, author: match[3]!, msg: match[4]! }] : [];
  }).sort((a, b) => a.at - b.at);
  if (!commits.length) return null;
  const files = lines(run(["ls-files"], path));
  const touches = lines(run(["log", "--name-only", "--format=", "--no-merges"], path));
  const rawLast = compatibility ? undefined : Number(run(["log", "-1", "--format=%at"], path)) || undefined;
  return {
    path, history: commits, ...(rawLast !== undefined ? { last_any: rawLast } : {}), name: basename(path), first: commits[0]!.at, last: commits[commits.length - 1]!.at,
    commits: commits.length, mine: emails.size ? commits.filter(c => emails.has(c.email.toLowerCase())).length : commits.length,
    messages: commits.map(c => c.msg), remote: run(["remote", "get-url", "origin"], path),
    files: files.length, top_dirs: new Set(files.filter(f => f.includes("/")).map(f => f.split("/")[0])).size,
    last_touched: run(["log", "-3", "--name-only", "--format="], path).toLowerCase(),
    has_deploy: deployMarkers.some(m => files.some(f => f.startsWith(m))),
    has_tags: Boolean(run(["tag", "--list"], path)),
    has_tests: files.some(f => /test|spec/i.test(f)),
    has_readme: files.some(f => basename(f).toLowerCase().startsWith("readme")),
    config_ratio: touches.length ? touches.filter(f => configFiles.has(basename(f))).length / touches.length : 0,
    gaps: commits.slice(1).map((c, i) => c.at - commits[i]!.at),
  };
}
export const lifespanDays = (r: RepoFacts): number => r.noHuman ? 0 : Math.max(1, Math.floor((r.last - r.first) / 86400));
export function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b), m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
}
export type Cause = [string, string];
export function autopsy(repo: RepoFacts, all: RepoFacts[]): Cause[] {
  const findings: Cause[] = [];
  const killer = repo.noHuman ? undefined : all.filter(r => r !== repo && !r.noHuman && r.first >= repo.last && r.first - repo.last <= 14 * 86400)
    .sort((a, b) => a.first - b.first || codePointCompare(a.name, b.name))[0];
  if (killer) findings.push(["shiny_object", `killed by \`${killer.name}\`, whose first commit came ${Math.max(1, Math.floor((killer.first - repo.last) / 86400))} day(s) after this repo's last`]);
  if (["stripe", "billing", "payment", "checkout", "subscription", "paddle", "lemonsqueezy", "paywall"].some(h => repo.last_touched.includes(h)))
    findings.push(["payments_wall", "the final commits touch payment code — died at the checkout"]);
  else if (["auth", "oauth", "login", "signup", "session", "clerk", "passport", "jwt", "next-auth", "supabase-auth"].some(h => repo.last_touched.includes(h)))
    findings.push(["auth_wall", "the final commits touch auth code — died at the login screen"]);
  if (repo.config_ratio >= 0.6 && repo.commits >= 5) {
    const n = repo.config_ratio * 100, rounded = n % 1 === 0.5 ? (Math.floor(n) % 2 ? Math.ceil(n) : Math.floor(n)) : Math.round(n);
    findings.push(["boilerplate_wall", `${rounded}% of all file touches were config files — more time configuring than building`]);
  }
  if (repo.has_readme && repo.commits >= 20 && !repo.has_deploy && !repo.has_tags)
    findings.push(["deploy_fear", `README written, ${repo.commits} commits in, tests ${repo.has_tests ? "present" : "absent"}, and no deploy config anywhere. It worked. It just never shipped.`]);
  const rewrites = repo.messages.filter(m => ["rewrite", "migrate to", "port to", "switch to"].some(w => m.toLowerCase().includes(w))).length;
  if (rewrites >= 2) findings.push(["rewrite_spiral", `history contains ${rewrites} rewrite/migration commits — it kept being rebuilt instead of finished`]);
  if (repo.files > 100 && !repo.has_deploy && lifespanDays(repo) > 30)
    findings.push(["scope_explosion", `${repo.files} files across ${repo.top_dirs} top-level directories, zero deploy config — it grew instead of shipping`]);
  if (!findings.length && repo.gaps.length >= 3) {
    const med = median(repo.gaps), last = repo.gaps[repo.gaps.length - 1]!;
    if (med && last > 3 * med) findings.push(["slow_fade", `the last gap between commits was ${Math.floor(last / Math.max(1, Math.trunc(med)))}x the median — it didn't die, it drifted`]);
  }
  return findings.length ? findings : [["unknown", "no clear wound. Sometimes a project just stops."]];
}
export function pulse(repo: RepoFacts, now: number = Date.now() / 1000): [number, string[], string[]] {
  let score = 0; const why: string[] = [], missing: string[] = [];
  if (repo.has_readme) { score += 15; why.push("has a README"); }
  if (repo.has_tests) { score += 20; why.push("has tests"); }
  if (repo.config_ratio < 0.5) { score += 20; why.push("real code outweighs config"); }
  score += Math.min(15, Math.floor(repo.commits / 4));
  if (repo.commits >= 20) why.push(`${repo.commits} commits of momentum`);
  if (repo.remote) { score += 10; why.push("already on a remote"); }
  if (!repo.noHuman && (now - repo.last) / 86400 < 180) { score += 10; why.push("corpse is still warm (<6 months)"); }
  if (repo.has_deploy) { score += 10; why.push("deploy config already exists"); }
  if (!repo.has_deploy) missing.push("deploy config");
  if (!repo.has_tests) missing.push("tests");
  if (!repo.has_readme) missing.push("README");
  return [Math.min(100, score), why, missing];
}
