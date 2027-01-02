// The two things pj adds to crank's sessions: which project a folder is, and which agents are
// running in that project's panes right now.

import { resolveProject } from "../project/boardQuery";
import { crankJson } from "./command";
import { inventoryPanes } from "./panes";

export interface ProjectRef {
  root: string;
  slug: string;
}

export function projectAt(cwd: string): ProjectRef {
  const handle = resolveProject(cwd);
  return { root: handle.root, slug: handle.slug };
}

export interface CrankRun {
  result: string;
  startedAt: string;
}

/** One live crank, as `crank sessions --json` prints it. */
export interface SessionView {
  name: string;
  cli: string;
  sessionId: string;
  paneId: string;
  interval: string;
  alive: boolean;
  lastRuns: CrankRun[];
  nextFireMs?: number;
  officerLast?: { ts: string; class: string; exit: number };
  lastClass?: string;
}

export interface LogRow {
  ts: string;
  binding: string;
  state: string;
  action: string;
  detail?: string;
}

export interface DetachResult {
  name: string;
  archived: boolean;
  error?: string;
}

function rootAt(cwd: string): string | undefined {
  try {
    return projectAt(cwd).root;
  } catch {
    return undefined;
  }
}

/**
 * Attach every live interactive agent session of this project, so sessions that were already running
 * when crank was turned on are cranked too. An agent whose native session id is unknown (all but
 * Claude today) gets its crank at its next start.
 */
export async function attachLiveProjectSessions(project: ProjectRef, zellijSession: string): Promise<{ attached: string[]; skipped: string[] }> {
  const inventory = inventoryPanes({ session: zellijSession });
  if (!inventory.processesReadable) return { attached: [], skipped: [`every session already running: ${inventory.error}`] }; // unknown, not none
  const mine = inventory.panes.filter((pane) => pane.pid && pane.agent && pane.cwd && rootAt(pane.cwd) === project.root);
  const known = mine.filter((pane) => pane.sessionId);
  const unknown = mine.filter((pane) => !pane.sessionId).map((pane) => `terminal_${pane.paneId} (${pane.agent}: session id unknown until its next start)`);
  if (!known.length) return { attached: [], skipped: unknown };
  const found = known.map((pane) => ({ cli: pane.agent, sessionId: pane.sessionId, pid: pane.pid, cwd: pane.cwd, paneId: pane.paneId }));
  const { attached, skipped } = await crankJson<{ attached: string[]; skipped: string[] }>(["attach", "--batch", "--root", project.root, "--project", project.slug], JSON.stringify(found));
  return { attached, skipped: [...unknown, ...skipped] };
}
