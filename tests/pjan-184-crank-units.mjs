import "./helpers/hermetic-suite.mjs";
// PJAN-184 — the small contracts the crank command leans on that no other suite pins:
//   - src/tui/load.ts: the TTY test and the lazy screen loader's three outcomes (a module,
//     "not built" as a TuiUnavailableError, any other import failure passed through);
//   - src/crank/zellij.ts: which project a directory belongs to, the time one scan may spend
//     asking git, and what the shell seam reports when a command cannot run at all.
//
// Everything runs real: real files in a temp dir, a real dynamic import, real git repos. The
// bundle carries an inline source map so the lines these tests execute count toward c8 as src/
// lines, not as a scratch file.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";
import { bundleSrcCli } from "./helpers/bundle-src.mjs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const workspace = mkdtempSync(join(tmpdir(), "pjan-184-units-"));
symlinkSync(join(root, "node_modules"), join(workspace, "node_modules"), "dir");

writeFileSync(
  join(workspace, "entry.ts"),
  [
    `export { defaultShell, projectIdentity } from ${JSON.stringify(join(root, "src/crank/zellij.ts"))};`,
    `export { isInteractive, loadScreen, TuiUnavailableError } from ${JSON.stringify(join(root, "src/tui/load.ts"))};`,
  ].join("\n"),
);
const kitOut = join(workspace, "kit.mjs");
const built = bundleSrcCli(join(workspace, "entry.ts"), { outfile: kitOut });
if (built.status !== 0) {
  console.error(`failed to bundle the units kit:\n${built.stderr}`);
  process.exit(1);
}
const { defaultShell, isInteractive, loadScreen, TuiUnavailableError, projectIdentity } = await import(kitOut);

try {
  console.log("isInteractive: only a terminal on BOTH ends");
  {
    assert.equal(isInteractive({ stdin: { isTTY: true }, stdout: { isTTY: true } }), true);
    assert.equal(isInteractive({ stdin: { isTTY: true }, stdout: { isTTY: false } }), false, "piped stdout");
    assert.equal(isInteractive({ stdin: { isTTY: false }, stdout: { isTTY: true } }), false, "piped stdin");
    assert.equal(isInteractive({ stdin: {}, stdout: { isTTY: true } }), false, "unknown is not a terminal");
  }

  console.log("loadScreen: imports a built module, relative to the base it is given");
  {
    mkdirSync(join(workspace, "dist", "crank"), { recursive: true });
    writeFileSync(join(workspace, "dist", "crank", "tui.js"), "export const marker = 'screen-ok';\n");
    const mod = await loadScreen("./crank/tui.js", pathToFileURL(join(workspace, "dist", "index.js")).href);
    assert.equal(mod.marker, "screen-ok");
  }

  console.log("loadScreen: a screen that is not built is a TuiUnavailableError that says what to run");
  {
    const base = pathToFileURL(join(workspace, "dist", "index.js")).href;
    await assert.rejects(
      loadScreen("./crank/missing.js", base),
      (error) => {
        assert.ok(error instanceof TuiUnavailableError);
        assert.match(error.message, /TUI screen \.\/crank\/missing\.js is not built \(run: npm run build\)/);
        assert.match(error.message, new RegExp(`looked for .*${join("dist", "crank", "missing.js").replace(/[.\\]/g, "\\$&")}`));
        return true;
      },
    );
  }

  console.log("loadScreen: a screen that exists but is broken is NOT reported as 'not built'");
  {
    writeFileSync(join(workspace, "dist", "crank", "broken.js"), "throw new Error('screen blew up on load');\n");
    writeFileSync(join(workspace, "dist", "crank", "needs.js"), "import 'no-such-package-pjan-184';\n");
    const base = pathToFileURL(join(workspace, "dist", "index.js")).href;
    await assert.rejects(loadScreen("./crank/broken.js", base), (error) => {
      assert.ok(!(error instanceof TuiUnavailableError), "a thrown error is its own error");
      assert.match(error.message, /screen blew up on load/);
      return true;
    });
    // a missing DEPENDENCY of an existing screen is also ERR_MODULE_NOT_FOUND: the screen is
    // built, so since PJAN-187 the loader names the missing package and an install remedy
    // instead of telling the operator to rebuild.
    await assert.rejects(loadScreen("./crank/needs.js", base), (error) => {
      assert.ok(error instanceof TuiUnavailableError);
      assert.match(error.message, /is built but its dependencies are not installed/);
      assert.match(error.message, /cannot find package 'no-such-package-pjan-184'/);
      assert.doesNotMatch(error.message, /npm run build/);
      return true;
    });
  }

  console.log("projectIdentity: a repo, its linked worktree, a subdirectory and a symlink all name the MAIN worktree; a submodule is its own repo");
  {
    const base = hermeticScratch("pjan-201-identity");
    try {
      const env = hermeticEnv({ GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_CEILING_DIRECTORIES: base });
      const git = (cwd, ...args) => {
        const r = spawnSync("git", args, { cwd, encoding: "utf8", env });
        assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
      };
      const lib = join(base, "lib");
      mkdirSync(lib);
      git(lib, "init", "-q");
      git(lib, "commit", "-q", "--allow-empty", "-m", "lib");
      const main = join(base, "main");
      mkdirSync(main);
      git(main, "init", "-q");
      git(main, "commit", "-q", "--allow-empty", "-m", "init");
      git(main, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "sub");
      git(main, "worktree", "add", "-q", join(main, ".worktrees", "x"), "-b", "x");
      mkdirSync(join(main, "deep", "er"), { recursive: true });
      symlinkSync(main, join(base, "link"), "dir");
      mkdirSync(join(base, "plain"));

      const mainReal = realpathSync(main);
      assert.equal(projectIdentity(main), mainReal);
      assert.equal(projectIdentity(join(main, "deep", "er")), mainReal, "a subdirectory");
      assert.equal(projectIdentity(join(main, ".worktrees", "x")), mainReal, "a linked worktree maps to its main repo");
      assert.equal(projectIdentity(join(base, "link")), mainReal, "realpath'd through a symlink");
      // The pinned rule is the first `worktree <path>` line verbatim. For a submodule whose gitdir was
      // absorbed into the superproject (`submodule add`), that line is the gitdir, not the checkout:
      // still its own identity, never the superproject's, but the value is .git/modules/<name>.
      assert.equal(projectIdentity(join(main, "sub")), realpathSync(join(main, ".git", "modules", "sub")), "an absorbed submodule is its own repo, never the superproject");
      assert.notEqual(projectIdentity(join(main, "sub")), mainReal);
      // a nested repo with its own .git directory (how the 33GOD components live on this box) is its checkout path
      const nested = join(main, "nested");
      mkdirSync(nested);
      git(nested, "init", "-q");
      assert.equal(projectIdentity(nested), realpathSync(nested), "a standalone repo nested in another is its own identity");
      assert.equal(projectIdentity(join(base, "plain")), undefined, "not a git dir");
      assert.equal(projectIdentity(join(base, "missing")), undefined, "a directory that does not exist");
      assert.equal(projectIdentity(undefined), undefined);
      assert.equal(projectIdentity("  "), undefined);

      // the Shell seam: exact command (bounded by timeout 2s), a timeout is no identity, results are memoised per cwd
      const calls = [];
      const cache = new Map();
      const shell = (command, args) => {
        calls.push([command, ...args]);
        return args.includes("/slow") ? { stdout: "", status: 124 } : { stdout: `worktree ${main}\nHEAD abc\nbranch refs/heads/main\n\nworktree /elsewhere\n`, status: 0 };
      };
      assert.equal(projectIdentity(main, { shell, cache }), mainReal);
      assert.equal(projectIdentity(main, { shell, cache }), mainReal);
      assert.equal(projectIdentity("/slow", { shell, cache }), undefined, "timeout (124) => no identity");
      assert.equal(projectIdentity("/slow", { shell, cache }), undefined);
      assert.equal(calls.length, 2, "one git call per cwd within a scan");
      assert.deepEqual(calls[0], ["timeout", "2s", "git", "-C", main, "worktree", "list", "--porcelain"]);
      assert.equal(projectIdentity(main, { shell: () => ({ stdout: "worktree /nowhere/at/all\n", status: 0 }) }), undefined, "an identity that cannot be realpath'd is none");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }

  console.log("git budget: past it, no more identity lookups (not cached); within it, normal");
  {
    const cache = new Map();
    assert.equal(projectIdentity("/tmp", { cache, budget: { totalMs: -1 } }), undefined, "budget already spent");
    assert.equal(cache.has("/tmp"), false, "an out-of-budget lookup is not cached as 'no identity'");
    const spent = { totalMs: 60_000 };
    projectIdentity(process.cwd(), { budget: spent });
    assert.ok(spent.untilMs > Date.now(), "the first git call starts the clock");
  }

  console.log("defaultShell: a command that could not run says why, so nobody guesses 'not installed'");
  {
    assert.deepEqual(defaultShell("true", []), { stdout: "", status: 0, stderr: "" });
    const missing = defaultShell("no-such-command-pjan-184", []);
    assert.deepEqual([missing.status, missing.errorCode], [127, "ENOENT"]);
    const tooLong = defaultShell("true", ["x".repeat(200_000)]);
    assert.deepEqual([tooLong.status, tooLong.errorCode], [127, "E2BIG"], "an argument too long is not a missing command");
  }
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
console.log("PJAN-184 crank units: ok");
