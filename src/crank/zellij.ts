// The zellij panes of one session, and which project a directory belongs to (read-only).

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";

export const ZCRANK_SESSION = "Workspace";

export type Shell = (
  command: string,
  args: string[],
  options?: { input?: string; env?: NodeJS.ProcessEnv },
) => { stdout: string; status: number; stderr?: string; errorCode?: string };

export const defaultShell: Shell = (command, args, options) => {
  const result = spawnSync(command, args, {
    encoding: "utf8", timeout: 10_000, maxBuffer: 64 * 1024 * 1024, // every process's environment on a Mac passes node's 1 MB
    ...(options?.env ? { env: options.env } : {}), ...(options?.input !== undefined ? { input: options.input } : {}),
  });
  if (result.error) {
    // 127 = could not run it (not installed, argument too long, ...); 124 = the 10 s budget ran out (the
    // shell convention `timeout` uses too). The code says which: callers must not guess "not installed".
    const errorCode = (result.error as NodeJS.ErrnoException).code ?? "UNKNOWN";
    return { stdout: "", status: errorCode === "ETIMEDOUT" ? 124 : 127, errorCode };
  }
  return { stdout: result.stdout ?? "", status: result.status ?? 1, stderr: result.stderr ?? "" };
};

export interface ListedPane {
  id: number;
  tabId?: number;
  tabPosition?: number;
  /** Column and row of the pane's top left corner in its tab. */
  x?: number;
  y?: number;
  tabName: string;
  isPlugin: boolean;
  /** pane_cwd; absent for some panes (treated as unknown). */
  cwd?: string;
  title: string | null;
}

const whole = (value: unknown): number | undefined => (typeof value === "number" && Number.isInteger(value) ? value : undefined);

export function parseListPanes(stdout: string): ListedPane[] | null {
  if (!stdout.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const panes: ListedPane[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const id = Number(e.id);
    if (!Number.isFinite(id)) continue;
    const tabId = Number(e.tab_id);
    const tabPosition = Number(e.tab_position);
    panes.push({
      id,
      tabId: e.tab_id !== undefined && e.tab_id !== null && Number.isInteger(tabId) ? tabId : undefined,
      tabPosition: e.tab_position !== undefined && e.tab_position !== null && Number.isInteger(tabPosition) ? tabPosition : undefined,
      x: whole(e.pane_x),
      y: whole(e.pane_y),
      tabName: String(e.tab_name ?? ""),
      isPlugin: e.is_plugin === true,
      cwd: typeof e.pane_cwd === "string" && e.pane_cwd.trim() ? e.pane_cwd : undefined,
      title: typeof e.title === "string" ? e.title : null,
    });
  }
  return panes;
}

/** Run `list-panes --json --all` for `session` (read-only). Same command line for every caller. */
export function runListPanes(session: string, shell: Shell): { stdout: string; status: number; stderr?: string } {
  // `env -u ZELLIJ -u ZELLIJ_SESSION_NAME` is required (zellij refuses to act on itself from inside
  // a pane); list-panes takes ~4s (measured 2026-11-04), hence 8s, not 5s.
  return shell("env", ["-u", "ZELLIJ", "-u", "ZELLIJ_SESSION_NAME", "timeout", "8s", "zellij", "-s", session, "action", "list-panes", "--json", "--all"]);
}

export type IdentityCache = Map<string, string | null>;

/** Total time one scan may spend in `git worktree list` calls. */
export interface IdentityBudget {
  totalMs: number;
  /** Set by the first git call: the instant the budget runs out. */
  untilMs?: number;
}

/**
 * Project identity of a directory: the MAIN worktree path of the repo containing it (the
 * first `worktree <path>` line of `git worktree list --porcelain`), realpath'd. A linked
 * worktree maps to its main repo; a submodule is its own repo. Not a repo, git failing, or
 * a 2s timeout => undefined. Memoised in `cache` for the life of one scan / command.
 */
export function projectIdentity(dir: string | undefined, deps: { shell?: Shell; cache?: IdentityCache; budget?: IdentityBudget } = {}): string | undefined {
  const target = (dir ?? "").trim();
  if (!target) return undefined;
  const cached = deps.cache?.get(target);
  if (cached !== undefined) return cached ?? undefined;
  if (deps.budget) {
    // Once one scan has spent its git time, the rest get no identity (not cached) instead of
    // stretching the refresh on a slow filesystem.
    deps.budget.untilMs ??= Date.now() + deps.budget.totalMs;
    if (Date.now() > deps.budget.untilMs) return undefined;
  }
  const shell = deps.shell ?? defaultShell;
  let identity: string | undefined;
  try {
    const result = shell("timeout", ["2s", "git", "-C", target, "worktree", "list", "--porcelain"]);
    if (result.status === 0) {
      const first = result.stdout.split("\n").find((line) => line.startsWith("worktree "));
      const path = first?.slice("worktree ".length).replace(/\r$/, "").trim();
      if (path) identity = realpathSync(path);
    }
  } catch {
    identity = undefined;
  }
  deps.cache?.set(target, identity ?? null);
  return identity;
}

