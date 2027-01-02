// Where `pj crank panes` gets its processes (PJAN-246): one source per operating system, one shape.
//
// The inventory asks the same five questions everywhere: which processes are there, what is this
// one's state, which zellij pane is it tagged with, what is its command line, where is it working.
// Linux answers from /proc, one file at a time. macOS has no /proc, so its source takes one
// snapshot per scan with `ps` and `lsof`, both part of the system.
//
// A system neither source fits is an ERROR, not an empty list. "No agents" and "cannot look" lead
// an operator to opposite conclusions, so a source that cannot look throws ProcessesUnreadable and
// the inventory reports it the way it reports an unreadable zellij.

import { readFileSync, readdirSync, readlinkSync } from "node:fs";
import { basename } from "node:path";
import { userInfo } from "node:os";
import type { Shell } from "./zellij";

/** What the inventory needs to know about a process's state. */
export interface ProcStat {
  /** The kernel's name for the executable (stat field 2). It changes on `exec`, which is what makes it a cache key. */
  comm: string;
  /** R, S, D, Z, T ... Z is the one that matters: a zombie is not a working agent. */
  state: string;
  ppid: number;
  /** Process group of the process. */
  pgrp: number;
  /** The controlling terminal, as a number that is equal for two processes on the same one; 0 when the process has none. */
  ttyNr: number;
  /** Foreground process group of the controlling terminal; 0 or -1 when there is none. */
  tpgid: number;
  /**
   * When the process started, written exactly as Claude Code writes `procStart` on the same
   * system: clock ticks since boot on Linux (stat field 22), a UTC date such as
   * `Sat Jan  2 00:45:56 2027` on macOS. Compare it for equality; order with {@link startOrder}.
   */
  startTime: string;
}

/** The pane tag a process carries. */
export interface PaneTag {
  /** ZELLIJ_PANE_ID: the join key. */
  paneId: number;
  /** ZELLIJ_SESSION_NAME; null when the process has none. */
  session: string | null;
}

/** One system's processes. Every method but `pids` answers for one process and never throws. */
export interface ProcessSource {
  /** Start a pass: the pids to look at. Throws {@link ProcessesUnreadable} when this system's processes cannot be listed. */
  pids(): number[];
  /** null when the process vanished or cannot be read. */
  stat(pid: number): ProcStat | null;
  /** null = not in a zellij pane; undefined = could not tell this time, so ask again next pass. */
  tag(pid: number): PaneTag | null | undefined;
  /** argv, space-joined, and argv[0]'s basename; empty when unreadable. */
  argv(pid: number): { argv: string; exe: string };
  /** The working directory; null when unreadable. */
  cwd(pid: number): string | null;
}

/** This machine's processes cannot be listed, so nothing can be said about what runs in a pane. */
export class ProcessesUnreadable extends Error {}

/** `startTime` as a number that grows with time, for "which of these started last". */
export function startOrder(startTime: string): number {
  return /^\d+$/.test(startTime) ? Number(startTime) : Date.parse(`${startTime} UTC`);
}

// ---------------------------------------------------------------------------
// Linux: /proc
// ---------------------------------------------------------------------------

/**
 * Parse /proc/<pid>/stat text. Everything is read AFTER THE LAST `)`: `comm` may contain spaces
 * and parentheses, and splitting from the left is the classic way to get this wrong (a process
 * named `foo )bar` is enough). After the paren, field 3 (state) is index 0, so field n is n-3.
 */
export function parseProcStat(text: string): ProcStat | null {
  const close = text.lastIndexOf(")");
  const open = text.indexOf("(");
  if (close < 0 || open < 0 || open > close) return null;
  const comm = text.slice(open + 1, close);
  const fields = text.slice(close + 1).trim().split(/\s+/);
  const state = fields[0];
  const ppid = Number(fields[1]);
  const pgrp = Number(fields[2]);
  const ttyNr = Number(fields[4]);
  const tpgid = Number(fields[5]);
  const startTime = fields[19];
  if (!state || !startTime || ![ppid, pgrp, ttyNr, tpgid].every(Number.isInteger)) return null;
  return { comm, state, ppid, pgrp, ttyNr, tpgid, startTime };
}

/** Stat of a live pid, or null when it vanished or cannot be read. */
export function readProcStat(pid: number): ProcStat | null {
  try {
    return parseProcStat(readFileSync(`/proc/${pid}/stat`, "latin1"));
  } catch {
    return null;
  }
}

/** Read the zellij tag from /proc/<pid>/environ. null = this process is not in a zellij pane. */
function readTag(pid: number): PaneTag | null {
  let raw: Buffer;
  try {
    // environ is NUL-separated and NOT valid UTF-8 in general: read bytes, so one odd variable
    // elsewhere in the block cannot lose the pane id.
    raw = readFileSync(`/proc/${pid}/environ`);
  } catch {
    return null;
  }
  let paneId: number | null = null;
  let session: string | null = null;
  let start = 0;
  while (start <= raw.length) {
    let end = raw.indexOf(0, start);
    if (end < 0) end = raw.length;
    const eq = raw.indexOf(0x3d, start);
    if (eq >= 0 && eq < end) {
      const key = raw.toString("latin1", start, eq);
      if (key === "ZELLIJ_PANE_ID") {
        const value = raw.toString("utf8", eq + 1, end);
        paneId = /^\d+$/.test(value) ? Number(value) : null;
      } else if (key === "ZELLIJ_SESSION_NAME") {
        session = raw.toString("utf8", eq + 1, end);
      }
    }
    start = end + 1;
  }
  // The tag is the whole point. No pane id, nothing to attribute.
  return paneId === null ? null : { paneId, session };
}

/** argv (space-joined) and argv[0]'s basename from /proc/<pid>/cmdline; empty when unreadable. */
function readArgv(pid: number): { argv: string; exe: string } {
  try {
    const parts = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
    return { argv: parts.join(" "), exe: parts[0] ? basename(parts[0]) : "" };
  } catch {
    return { argv: "", exe: "" };
  }
}

export const procSource: ProcessSource = {
  pids() {
    try {
      return readdirSync("/proc").filter((name) => /^\d+$/.test(name)).map(Number);
    } catch (error) {
      throw new ProcessesUnreadable(`cannot read this machine's processes: /proc is not readable (${(error as NodeJS.ErrnoException).code ?? "unknown error"})`);
    }
  },
  stat: readProcStat,
  tag: readTag,
  argv: readArgv,
  cwd(pid) {
    try {
      return readlinkSync(`/proc/${pid}/cwd`);
    } catch {
      return null; // unreadable: unknown, not empty
    }
  },
};

// ---------------------------------------------------------------------------
// macOS: one `ps` snapshot, one `lsof` for the working directories
// ---------------------------------------------------------------------------

// By full path: a Homebrew `ps` earlier on PATH takes other options, and a launchd job's PATH has no /usr/sbin.
const PS = "/bin/ps";
const LSOF = "/usr/sbin/lsof";

/** `pid ppid pgid tpgid tty stat lstart ucomm`. Only the last may hold spaces (`Google Chrome He`). */
const PS_STATE = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\S+)\s+(\S+)\s+(\S{3} \S{3} [ \d]\d \d\d:\d\d:\d\d \d{4})\s+(.*?)\s*$/;

/**
 * The pane tag in the environment `ps -E` printed for one process.
 *
 * ps joins the variables with plain spaces, so text inside some other variable can look like a
 * variable of its own. Two different answers therefore mean "no tag": which one is real cannot be
 * told, and a guess would put an agent in somebody else's pane.
 */
function tagIn(environment: string): PaneTag | null {
  const only = (values: Iterable<RegExpMatchArray>): string | null | undefined => {
    const distinct = new Set([...values].map((match) => match[1] as string));
    return distinct.size > 1 ? undefined : [...distinct][0] ?? null;
  };
  const paneId = only(environment.matchAll(/ ZELLIJ_PANE_ID=(\d+)(?= |$)/g));
  // A session name may hold spaces: it runs up to the next ` NAME=`.
  const session = only(environment.matchAll(/ ZELLIJ_SESSION_NAME=(.*?)(?= [A-Za-z_][A-Za-z0-9_]*=|$)/g));
  return paneId && session !== undefined ? { paneId: Number(paneId), session } : null;
}

/**
 * The user's own processes on a Mac. `pids()` takes the snapshot the other methods answer from.
 *
 * macOS does not show the environment of Apple's own programs (`/bin/zsh`, `/bin/sleep`, ...), to
 * anyone. So a pane's shell carries no tag here, while the agent it runs does; `paneTerminal` in
 * ./panes finds the pane's terminal through the agent's ancestors for that reason.
 *
 * Environments are read for the two zellij variables and nothing else is kept, printed or logged.
 */
export function macSource(shell: Shell): ProcessSource {
  let states = new Map<number, ProcStat>();
  let commands = new Map<number, string>();
  let environments = new Map<number, string>();
  let cwds: Map<number, string> | null = null;
  /** tty name -> a number for it. Kept across snapshots so that a name keeps its number. */
  const ttys = new Map<string, number>();

  const ps = (columns: string, extra: string[], env: Record<string, string>): string[] => {
    const args = ["-x", "-U", String(userInfo().uid), ...extra, "-ww", "-o", columns];
    const result = shell(PS, args, { env: { ...process.env, ...env } });
    const lines = result.stdout.split("\n").filter((line) => line.trim());
    if (result.status !== 0 || !lines.length) {
      const said = (result.stderr ?? "").trim().split("\n")[0];
      throw new ProcessesUnreadable(`cannot read this machine's processes: ${PS} failed (exit ${result.status}${result.errorCode ? `, ${result.errorCode}` : ""})${said ? `: ${said}` : ""}`);
    }
    return lines;
  };
  /** pid -> the rest of its line. ps writes a newline inside an argument as `\012`, so a line is a process. */
  const byPid = (lines: string[]): Map<number, string> => {
    const out = new Map<number, string>();
    for (const line of lines) {
      const match = /^\s*(\d+) (.*)$/.exec(line);
      if (match) out.set(Number(match[1]), match[2] as string);
    }
    return out;
  };
  const argv = (pid: number): { argv: string; exe: string } => {
    const command = commands.get(pid)?.trim() ?? "";
    return { argv: command, exe: command ? basename(command.split(" ")[0] as string) : "" };
  };
  const tag = (pid: number): PaneTag | null | undefined => {
    const command = commands.get(pid);
    const withEnvironment = environments.get(pid);
    // The environment is whatever follows the command line. When the two calls disagree about the
    // command line (an exec or a new process title between them) where it starts is unknown.
    if (command === undefined || !withEnvironment?.startsWith(command.trimEnd())) return undefined;
    return tagIn(withEnvironment.slice(command.trimEnd().length));
  };

  return {
    pids() {
      // Dates in English and UTC, as Claude writes them; text in UTF-8, which the C locale escapes.
      const state = ps("pid=,ppid=,pgid=,tpgid=,tty=,stat=,lstart=,ucomm=", [], { TZ: "UTC", LC_ALL: "C" });
      commands = byPid(ps("pid=,args=", [], { LC_ALL: "en_US.UTF-8" }));
      environments = byPid(ps("pid=,args=", ["-E"], { LC_ALL: "en_US.UTF-8" }));
      cwds = null;
      states = new Map();
      for (const line of state) {
        const match = PS_STATE.exec(line);
        if (!match) continue;
        const [, pid, ppid, pgrp, tpgid, tty, flags, startTime, comm] = match as unknown as string[];
        const named = /^\?+$/.test(tty as string) ? 0 : ttys.get(tty as string) ?? ttys.size + 1;
        if (named) ttys.set(tty as string, named);
        states.set(Number(pid), {
          comm: comm as string, state: (flags as string)[0] as string, ppid: Number(ppid), pgrp: Number(pgrp), ttyNr: named, tpgid: Number(tpgid), startTime: startTime as string,
        });
      }
      if (!states.size) throw new ProcessesUnreadable(`cannot read this machine's processes: ${PS} printed no line this version of pj understands`);
      return [...states.keys()];
    },
    stat: (pid) => states.get(pid) ?? null,
    tag,
    argv,
    cwd(pid) {
      if (!cwds) {
        // One lsof for every tagged process. It exits 1 when any of them is gone and still prints the rest.
        // Without a UTF-8 locale (a launchd job has none) it writes an accented letter as `\xc3\xa9`.
        cwds = new Map();
        const tagged = [...states.keys()].filter((each) => tag(each));
        const listed = tagged.length ? shell(LSOF, ["-a", "-d", "cwd", "-Fpn", "-p", tagged.join(",")], { env: { ...process.env, LC_ALL: "en_US.UTF-8" } }).stdout : "";
        let current = 0;
        for (const line of listed.split("\n")) {
          if (line.startsWith("p")) current = Number(line.slice(1));
          else if (line.startsWith("n") && current) cwds.set(current, line.slice(1));
        }
      }
      return cwds.get(pid) ?? null;
    },
  };
}

// ---------------------------------------------------------------------------

/** The source for this operating system; one that always throws on a system neither fits. */
export function processSource(shell: Shell, platform: NodeJS.Platform = process.platform): ProcessSource {
  if (platform === "darwin") return macSource(shell);
  if (platform === "linux") return procSource;
  return { ...procSource, pids: () => { throw new ProcessesUnreadable(`cannot read this machine's processes: pj knows how on Linux and macOS, not on ${platform}`); } };
}
