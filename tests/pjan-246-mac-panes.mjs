import "./helpers/hermetic-suite.mjs";
// PJAN-246 — `pj crank panes` on a Mac, and on a system pj cannot read.
//
// macOS has no /proc, so its process source reads `ps` and `lsof`. Both, and zellij, are served here
// through the `Shell` seam from lines recorded on a Mac (macOS 26.7, zellij 0.44, Claude Code
// 2.1.335), so this suite runs on any system. What the recording shows, and the code must cope with:
// Apple's own /bin/zsh hides its environment, so the pane's shell carries no pane tag while the
// agent below it does; Claude's `ucomm` is its version number; Claude writes `procStart` as a UTC
// date with a double space before a one-digit day.

import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hermeticScratch } from "./helpers/hermetic-env.mjs";
import { bundleSrcCli } from "./helpers/bundle-src.mjs";

const root = resolve(import.meta.dirname, "..");
const scratch = hermeticScratch("pjan-246");
writeFileSync(join(scratch, "entry.ts"), ["panes", "processes", "zellij"].map((name) => `export * from ${JSON.stringify(join(root, `src/crank/${name}.ts`))};`).join("\n"));
const kit = join(scratch, "kit.mjs");
const built = bundleSrcCli(join(scratch, "entry.ts"), { outfile: kit });
assert.equal(built.status, 0, built.stderr);
const { ProcScanner, ProcessesUnreadable, defaultShell, inventoryPanes, processSource, startOrder } = await import(kit);

const SESSION = "pjan246";
const SERVER = "/opt/homebrew/bin/zellij --server /var/folders/20/T/zellij-502/contract_version_1/pjan246";
const sessionsDir = join(scratch, "sessions");
mkdirSync(sessionsDir);
const sessionFile = (pid, body) => writeFileSync(join(sessionsDir, `${pid}.json`), JSON.stringify(body));
const EMPTY = { stdout: "", status: 0 };

/** One process as the three ps calls print it. `env: null` is a program whose environment macOS hides. */
const proc = (pid, ppid, { pgid = pid, tpgid = pid, tty = "ttys001", stat = "Ss+", start = "Sat Jan  2 00:45:53 2027", comm, args, env = null, cwd = "/private/tmp/work" }) =>
  ({ pid, ppid, pgid, tpgid, tty, stat, start, comm, args, env, cwd });
const tagged = (paneId, session = SESSION) => `TERM=xterm ZELLIJ=0 ZELLIJ_PANE_ID=${paneId} ZELLIJ_SESSION_NAME=${session} HOME=/Users/x`;

/** A Mac's `ps`, `lsof` and `zellij`, and what they were asked. */
function mac(procs, { panes = [0, 1, 2, 3], fail = {}, environmentArgs = (p) => p.args } = {}) {
  const calls = [];
  const table = [{ id: 0, is_plugin: true, title: "zellij:tab-bar", tab_id: 0, tab_position: 0, tab_name: "Tab #1" },
    ...panes.map((id) => ({ id, is_plugin: false, title: `pane ${id}`, tab_id: 0, tab_position: 0, tab_name: "Tab #1", pane_x: id, pane_y: 0, exited: false }))];
  const pad = (value, width) => String(value).padStart(width);
  const shell = (command, args, options) => {
    calls.push({ command, args, env: options?.env });
    if (args.includes("list-panes")) return { stdout: JSON.stringify(table), status: 0 };
    if (command === "/usr/sbin/lsof") {
      if (fail.lsof) return fail.lsof;
      const asked = new Set(args.at(-1).split(",").map(Number));
      return { stdout: procs.filter((p) => asked.has(p.pid) && p.cwd).map((p) => `p${p.pid}\nfcwd\nn${p.cwd}\n`).join(""), status: 1 };
    }
    if (command !== "/bin/ps") return { stdout: "", status: 1 }; // git: no project
    if (fail.ps) return fail.ps;
    const line = args.includes("-E")
      ? (p) => `${pad(p.pid, 5)} ${environmentArgs(p)}${p.env === null ? "" : ` ${p.env}`}`
      : args.at(-1).includes("lstart")
        ? (p) => `${pad(p.pid, 5)} ${pad(p.ppid, 5)} ${pad(p.pgid, 5)} ${pad(p.tpgid, 5)} ${p.tty.padEnd(8)} ${p.stat.padEnd(4)} ${p.start}     ${p.comm.padEnd(16)}`
        : (p) => `${pad(p.pid, 5)} ${p.args}`;
    return { stdout: `${procs.map(line).join("\n")}\n`, status: 0 };
  };
  return { shell, calls, source: processSource(shell, "darwin") };
}
const inventory = (box, options = {}) => inventoryPanes({ session: SESSION, shell: box.shell, scanner: new ProcScanner({ source: box.source }), sessionsDir, ...options });
const server = proc(36306, 1, { pgid: 36305, tpgid: 0, tty: "??", stat: "S", comm: "zellij", args: SERVER });
const byPane = (inv) => Object.fromEntries(inv.panes.map((row) => [row.paneId, row]));

try {
  console.log("a Claude pane on a Mac: pid, session, working directory and start, through a shell with no visible environment");
  {
    const claude = proc(36451, 36308, { pgid: 36451, tpgid: 36451, tty: "ttys001", stat: "S+", start: "Sat Jan  2 00:45:56 2027", comm: "2.1.335", args: "claude", env: tagged(0) });
    const box = mac([
      server,
      proc(36308, 36306, { tpgid: 36451, stat: "Ss", comm: "zsh", args: "/bin/zsh" }), // Apple's own: no environment
      claude,
      proc(36698, 36451, { pgid: 36451, tpgid: 36451, stat: "S+", comm: "kimi-cu", args: "/Applications/KimiCU.app/Contents/MacOS/kimi-cu mcp -s user", env: tagged(0) }),
      proc(1441, 750, { pgid: 750, tpgid: 0, tty: "??", stat: "S", comm: "Bitwarden Helper", args: "/Applications/Bitwarden.app/Contents/MacOS/Bitwarden Helper --type=gpu", env: "HOME=/Users/x" }),
      proc(500, 36306, { pgid: 500, tpgid: 500, tty: "ttys009", comm: "claude", args: "claude", env: tagged(1, "another one") }),
    ]);
    sessionFile(36451, { kind: "interactive", sessionId: "11111111-1111-4111-8111-111111111111", procStart: "Sat Jan  2 00:45:56 2027", status: "idle", statusUpdatedAt: 5 });
    const inv = inventory(box);
    assert.equal(inv.zellijReadable, true, inv.error ?? "");
    assert.equal(inv.panes.length, 1, "the other session's agent and the MCP server are not panes of their own");
    const [row] = inv.panes;
    assert.deepEqual(
      [row.paneId, row.pid, row.agent, row.sessionId, row.sessionReason, row.status, row.cwd, row.processStart, row.nested],
      [0, 36451, "claude", "11111111-1111-4111-8111-111111111111", null, "idle", "/private/tmp/work", "Sat Jan  2 00:45:56 2027", []],
    );
    const ps = box.calls.filter((call) => call.command === "/bin/ps");
    assert.equal(ps.length, 3, "one snapshot, whatever the number of processes");
    assert.deepEqual([ps[0].env.TZ, ps[0].env.LC_ALL], ["UTC", "C"], "dates as Claude writes them, whatever the Mac's own zone and language");
    const lsof = box.calls.filter((call) => call.command === "/usr/sbin/lsof");
    assert.equal(lsof.length, 1, "one lsof for every working directory");
    assert.equal(lsof[0].args.at(-1), "36451,36698,500", "only processes in a pane are looked up");
    assert.equal(lsof[0].env.LC_ALL, "en_US.UTF-8", "else an accented folder comes back as \\xc3\\xa9");

    sessionFile(36451, { kind: "interactive", sessionId: "11111111-1111-4111-8111-111111111111", procStart: "Sat Jan  2 00:45:55 2027", status: "idle" });
    assert.equal(inventory(box).panes[0].sessionReason, "stale-session-file", "one second apart is another process");
  }

  console.log("the agent in the pane's foreground wins over a newer one on another terminal, though the pane's shell is untagged");
  {
    const box = mac([
      server,
      proc(100, 36306, { tpgid: 110, comm: "zsh", args: "-zsh" }),
      proc(110, 100, { pgid: 110, tpgid: 110, stat: "S+", comm: "opencode", args: "opencode", env: tagged(2) }),
      // Claude's background sessions keep the tag of the pane that first started its daemon, on terminals of their own.
      proc(210, 1, { pgid: 210, tpgid: 210, tty: "ttys007", start: "Sat Jan  2 09:00:00 2027", comm: "claude", args: "claude", env: tagged(2) }),
    ]);
    const row = byPane(inventory(box))[2];
    assert.equal(row.pid, 110);
    assert.deepEqual(row.nested, [{ pid: 210, agent: "claude" }]);
  }

  console.log("with no agent in the foreground the newest wins, by date and not by spelling");
  {
    const background = (pid, start) => proc(pid, 100, { pgid: pid, tpgid: 100, stat: "S", start, comm: "opencode", args: "opencode", env: tagged(3) });
    const box = mac([server, proc(100, 36306, { comm: "zsh", args: "-zsh" }), background(300, "Fri Jan  1 23:59:59 2027"), background(301, "Thu Dec 31 23:59:59 2026")]);
    assert.equal(byPane(inventory(box))[3].pid, 300);
    assert.ok(startOrder("Fri Jan  1 23:59:59 2027") > startOrder("Thu Dec 31 23:59:59 2026"));
    assert.ok(startOrder("1000") > startOrder("999"), "Linux's clock ticks are numbers");
  }

  console.log("the tag: a session name with spaces, and text that only looks like a tag");
  {
    const odd = (pid, env) => proc(pid, 36306, { comm: "opencode", args: "opencode --note 'ZELLIJ_PANE_ID=3 '", env });
    const source = mac([
      server,
      odd(1, "A=b ZELLIJ_PANE_ID=1 ZELLIJ_SESSION_NAME=my café one SHELL=/bin/zsh"),
      odd(2, "NOTE=x ZELLIJ_PANE_ID=77 y ZELLIJ_PANE_ID=2 ZELLIJ_SESSION_NAME=pjan246"),
      odd(3, "NOTE=x ZELLIJ_SESSION_NAME=fake ZELLIJ_PANE_ID=3 ZELLIJ_SESSION_NAME=pjan246"),
      odd(4, "HOME=/Users/x"),
      odd(5, "ZELLIJ_PANE_ID=5"),
    ]).source;
    source.pids();
    assert.deepEqual(source.tag(1), { paneId: 1, session: "my café one" });
    assert.equal(source.tag(2), null, "two pane ids: which one is real cannot be told, so neither is used");
    assert.equal(source.tag(3), null, "two session names: the same");
    assert.equal(source.tag(4), null, "the arguments are not the environment");
    assert.deepEqual(source.tag(5), { paneId: 5, session: null });
    assert.equal(source.tag(99), undefined, "a process that came after the snapshot is unknown, not untagged");
  }

  console.log("a process that changed between the two ps calls is looked at again next time");
  {
    const agent = proc(400, 36306, { comm: "opencode", args: "opencode", env: tagged(1) });
    let settled = false;
    const box = mac([server, agent], { environmentArgs: (p) => (p === agent && !settled ? "sh -c opencode" : p.args) });
    const scanner = new ProcScanner({ source: box.source });
    assert.deepEqual(inventory(box, { scanner }).panes, []);
    settled = true;
    assert.equal(inventory(box, { scanner }).panes[0]?.pid, 400, "the same scanner, the same pid, start and name");
  }

  console.log("a working directory lsof cannot give is unknown; the agent is still listed");
  {
    const box = mac([server, proc(400, 36306, { comm: "opencode", args: "opencode", env: tagged(1) })], { fail: { lsof: { stdout: "", status: 127 } } });
    const [row] = inventory(box).panes;
    assert.deepEqual([row.pid, row.cwd, row.project], [400, null, null]);
  }

  console.log("processes that cannot be listed are an error, never an empty list");
  {
    const denied = inventory(mac([server], { fail: { ps: { stdout: "", status: 1, stderr: "ps: Operation not permitted\n" } } }));
    assert.deepEqual([denied.zellijReadable, denied.processesReadable, denied.panes], [false, false, []]);
    assert.match(denied.error, /cannot read this machine's processes: \/bin\/ps failed \(exit 1\): ps: Operation not permitted/);
    assert.match(inventory(mac([])).error, /\/bin\/ps failed/, "no process at all is not an answer");
    const strange = mac([server]);
    assert.throws(() => processSource(() => ({ ...EMPTY, stdout: "something else entirely\n" }), "darwin").pids(), /printed no line this version of pj understands/);
    const other = inventoryPanes({ session: SESSION, shell: strange.shell, sessionsDir, scanner: new ProcScanner({ source: processSource(strange.shell, "freebsd") }) });
    assert.deepEqual([other.zellijReadable, other.panes], [false, []]);
    assert.match(other.error, /on Linux and macOS, not on freebsd/);
    assert.throws(() => processSource(strange.shell, "win32").pids(), ProcessesUnreadable);
  }

  console.log("the real shell takes output past node's 1 MB and the environment it is given");
  {
    const long = defaultShell("sh", ["-c", "head -c 3000000 /dev/zero | tr '\\0' x"]);
    assert.deepEqual([long.status, long.stdout.length], [0, 3_000_000]);
    assert.equal(defaultShell("sh", ["-c", "echo $TZ"], { env: { PATH: process.env.PATH, TZ: "UTC" } }).stdout, "UTC\n");
  }
  console.log("ok - pjan-246 mac panes");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
