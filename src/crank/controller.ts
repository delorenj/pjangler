// The crank dashboard's door to policy + sessions (PJAN-214). The Ink screens in ./tui.tsx never
// touch .project.json or the crank command themselves: they call this controller.
// No ink/react here, so the CLI and the tests can use it without loading either.

import { crankJson, recordPeriod } from "./command";
import { loadPolicy, updateProjectBlock, type EffectiveCrankPolicy } from "./policy";
import { attachLiveProjectSessions, type DetachResult, type LogRow, type ProjectRef, type SessionView } from "./sessions";

export interface CrankView {
  slug: string;
  root: string;
  policy: EffectiveCrankPolicy;
  sessions: SessionView[];
  /** False when Candybar could not be read: `sessions` then means nothing. */
  sessionsReadable: boolean;
  sessionsError?: string;
  log: LogRow[];
}

export interface CrankController {
  slug: string;
  read(): Promise<CrankView>;
  /** Flip crank.enabled; ON attaches live sessions, OFF ends them. Returns a one-line note. */
  toggle(): Promise<string>;
  /** undefined = follow the global default. */
  setInterval(interval: string | undefined): Promise<string>;
}

export interface ControllerDeps {
  project: ProjectRef;
  sessions?: (root: string) => Promise<SessionView[]>;
  attach?: (project: ProjectRef, zellijSession: string) => Promise<{ attached: string[]; skipped: string[] }>;
  detach?: (root: string) => Promise<DetachResult[]>;
  log?: (root: string) => Promise<LogRow[]>;
  reclock?: (root: string) => Promise<string[]>;
}

export function createCrankController(deps: ControllerDeps): CrankController {
  const {
    project,
    sessions = (root) => crankJson(["sessions", "--root", root]),
    attach = attachLiveProjectSessions,
    detach = (root) => crankJson(["detach", "--root", root, "--reason", "disabled"]),
    log = (root) => crankJson(["log", "--root", root, "--tail", "30"]),
    reclock = (root) => crankJson(["reclock", "--root", root]),
  } = deps;
  return {
    slug: project.slug,
    async read() {
      const policy = await loadPolicy(project.root);
      const [live, rows] = await Promise.allSettled([sessions(project.root), log(project.root)]);
      return {
        slug: project.slug,
        root: project.root,
        policy,
        sessions: live.status === "fulfilled" ? live.value : [],
        sessionsReadable: live.status === "fulfilled",
        ...(live.status === "rejected" ? { sessionsError: live.reason instanceof Error ? live.reason.message : String(live.reason) } : {}),
        log: rows.status === "fulfilled" ? rows.value : [],
      };
    },
    async toggle() {
      const on = !(await loadPolicy(project.root)).enabled;
      updateProjectBlock(project.root, (block) => ({ ...block, enabled: on }));
      const policy = await loadPolicy(project.root);
      await recordPeriod(project, policy);
      if (on) {
        const { attached, skipped } = await attach(project, policy.zellijSession);
        return `crank ON · ${attached.length} session(s) attached${skipped.length ? `, ${skipped.length} wait for their next start` : ""}`;
      }
      const ended = await detach(project.root);
      return `crank OFF · ${ended.length} crank(s) ended`;
    },
    async setInterval(interval) {
      updateProjectBlock(project.root, (block) => {
        if (interval) block.interval = interval;
        else delete block.interval;
        return block;
      });
      const policy = await loadPolicy(project.root);
      await recordPeriod(project, policy);
      const moved = await reclock(project.root);
      return `interval ${policy.interval}${interval ? "" : " (global default)"} · ${moved.length} live crank(s) re-clocked`;
    },
  };
}
