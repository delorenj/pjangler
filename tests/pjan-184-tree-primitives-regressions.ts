import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";
import {
  chmodSync, existsSync, lstatSync, lutimesSync, utimesSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { changedTreePaths, excludedFromTreeSnapshot, snapshotTree } from "../src/utils/tree-diff";
import { evictReservedModuleEntries, isLegacyReservedModuleEntry, stripReservedModuleEntries } from "../src/bmad/reserved-modules";
import YAML from "yaml";

// PJAN-184: direct regressions for the byte-exact tree primitive (tree-diff)
// and the manifest line editor in reserved-modules.ts. The big BMAD
// suites reach them only through whole updates; the error and ancestor
// branches below are the ones damage detection depends on and no
// update scenario provokes. Everything is real: real files, real modes, real
// symlinks, a real fifo. Scratch lives in /tmp with
// GIT_CEILING_DIRECTORIES pinned.
const scratch = realpathSync(mkdtempSync("/tmp/pjan-184-tree-primitives-"));
process.env.GIT_CEILING_DIRECTORIES = "/tmp";
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
const put = (path: string, text: string, mode?: number) => {
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); if (mode !== undefined) chmodSync(path, mode);
};
// Node 24.6's rmSync leaves a dangling symlink in place without an error (every
// option combination), so a scratch entry that may be a link is removed with
// unlink; only a real directory goes through rmSync.
const drop = (path: string) => {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isDirectory()) rmSync(path, { recursive: true, force: true });
  else unlinkSync(path);
};
let seq = 0;
const fresh = (label: string) => join(scratch, `${label}-${++seq}`);
const codeOf = (action: () => unknown): string | undefined => {
  try { action(); } catch (error) { return (error as NodeJS.ErrnoException).code; }
  return undefined;
};
const sorted = (snapshot: Map<string, string>) => [...snapshot.entries()].sort(([a], [b]) => a.localeCompare(b));

try {
  // 1. snapshotTree: an entry it may not read is a fingerprint under tolerateUnreadable and a throw otherwise.
  if (!isRoot) {
    const dir = fresh("unreadable");
    put(join(dir, "locked-file.txt"), "secret", 0o000);
    put(join(dir, "locked-dir", "inner.txt"), "inner");
    chmodSync(join(dir, "locked-dir"), 0o000);
    put(join(dir, "ok.txt"), "fine");
    try {
      assert.equal(codeOf(() => snapshotTree(dir)), "EACCES", "strict mode throws on an unreadable file");
      const tolerant = snapshotTree(dir, { tolerateUnreadable: true });
      assert.match(tolerant.get("locked-file.txt") ?? "", /^file:unreadable:EACCES:0:6:/, "unreadable file -> metadata fingerprint (mode 0, size 6)");
      assert.match(tolerant.get("locked-dir") ?? "", /^dir:unreadable:EACCES:0:/, "unreadable dir -> metadata fingerprint");
      assert.ok(!tolerant.has("locked-dir/inner.txt"), "an unreadable dir is not entered");
      assert.match(tolerant.get("ok.txt") ?? "", /^file:[0-9a-f]{64}:\d+$/, "readable files keep their sha256 form");
      // The fingerprint moves when the entry changes, so a write to it is still a change.
      chmodSync(join(dir, "locked-file.txt"), 0o200);
      const changed = snapshotTree(dir, { tolerateUnreadable: true });
      assert.deepEqual(changedTreePaths(dir, tolerant, changed), [join(dir, "locked-file.txt")]);
      // lstat itself denied: a scoped root beneath a non-searchable dir.
      chmodSync(join(dir, "locked-file.txt"), 0o600);
      assert.equal(codeOf(() => snapshotTree(dir, { roots: ["locked-dir/inner.txt"] })), "EACCES", "strict: lstat denied is thrown");
      assert.equal(snapshotTree(dir, { roots: ["locked-dir/inner.txt"], tolerateUnreadable: true }).get("locked-dir/inner.txt"), "unreadable:EACCES");
    } finally { chmodSync(join(dir, "locked-dir"), 0o700); }
    console.log("PASS tree-diff: unreadable entries are fingerprints under tolerateUnreadable and errors otherwise");
  }

  // 2. snapshotTree: exclusions, other kinds, and scoped roots behind non-directory ancestors.
  {
    const dir = fresh("shapes");
    put(join(dir, "kept.txt"), "k");
    put(join(dir, "node_modules", "dep", "index.js"), "x");
    put(join(dir, "agents", "hermes", "pm", "runtime", "state.sqlite"), "db");
    put(join(dir, "agents", "hermes", "pm", "SOUL.md"), "soul");
    put(join(dir, "live.db"), "db"); put(join(dir, "live.db-wal"), "wal");
    put(join(dir, "plain.db"), "db");
    put(join(dir, "daemon.pid"), "1");
    mkdirSync(join(dir, ".git")); put(join(dir, ".git", "HEAD"), "ref");
    assert.equal(spawnSync("mkfifo", [join(dir, "pipe")], { env: hermeticEnv() }).status, 0, "mkfifo");
    symlinkSync("kept.txt", join(dir, "link"));
    put(join(dir, "file-ancestor"), "i am a file");
    symlinkSync(join(dir, "kept.txt"), join(dir, "link-ancestor"));
    const keys = [...snapshotTree(dir).keys()].sort();
    assert.deepEqual(keys, [".", "agents", "agents/hermes", "agents/hermes/pm", "agents/hermes/pm/SOUL.md", "file-ancestor", "kept.txt", "link", "link-ancestor", "pipe", "plain.db"],
      `runtime state, .git, node_modules and a journaled .db are excluded; a bare .db and a fifo are not: ${keys}`);
    assert.match(snapshotTree(dir).get("pipe") ?? "", /^other:\d+$/, "a fifo is recorded as `other`");
    assert.equal(snapshotTree(dir).get("link"), "link:kept.txt");
    assert.equal(excludedFromTreeSnapshot("live.db", join(dir, "live.db")), true);
    assert.equal(excludedFromTreeSnapshot("plain.db", join(dir, "plain.db")), false);
    assert.equal(excludedFromTreeSnapshot("live.db"), false, "without a full path the sibling check cannot run");
    // A scoped root under a file or symlink ancestor records the ancestor and stops; an absent ancestor records nothing.
    const scoped = snapshotTree(dir, { roots: ["file-ancestor/deeper/x", "link-ancestor/deeper", "missing/deeper", "kept.txt"] });
    assert.deepEqual(sorted(scoped).map(([key]) => key), ["file-ancestor", "kept.txt", "link-ancestor"]);
    console.log("PASS tree-diff: exclusions, fifo, and scoped roots behind file/symlink/absent ancestors");
  }

  // 3. The manifest line editor drops only legacy reserved-name records and keeps every other byte.
  {
    const legacy = "  - name: custom\n    version: null\n    source: unknown\n";
    const real = "  - name: bmm\n    version: 6.12.0\n    source: built-in\n";
    // A header comment, a blank line and a comment after the list, and the keys around it must survive verbatim.
    const manifest = `installation:\n  version: 6.12.0\nmodules:  # installed\n${real}${legacy}\n# after the list\nides:\n  - claude\n`;
    const stripped = stripReservedModuleEntries(manifest)!;
    assert.deepEqual(stripped.evicted, ["custom"]);
    assert.equal(stripped.text, `installation:\n  version: 6.12.0\nmodules:  # installed\n${real}\n# after the list\nides:\n  - claude\n`);
    // Nothing legacy, no modules key, or a non-list value: undefined, never a rewrite.
    assert.equal(stripReservedModuleEntries(`modules:\n${real}`), undefined, "no legacy entry");
    assert.equal(stripReservedModuleEntries("ides:\n  - claude\n"), undefined, "no modules key");
    assert.equal(stripReservedModuleEntries("modules: []\n"), undefined, "an inline value is not a block list");
    assert.equal(stripReservedModuleEntries("modules:\nother: 1\n"), undefined, "a sibling key right after modules");
    // A mapping-style item list ends at the first line left of the items; a bare `- custom` is the operator's own.
    assert.equal(stripReservedModuleEntries("modules:\n  - custom\nnext: 1\n"), undefined, "a bare scalar item is a hand-written selection");
    assert.deepEqual(stripReservedModuleEntries(`modules:\n${legacy}next: 1\n`)!.evicted, ["custom"]);
    assert.equal(stripReservedModuleEntries(`modules:\n${legacy}next: 1\n`)!.text, "modules:\nnext: 1\n");
    // An item that is not valid YAML is skipped and the rest of the list is still processed.
    const broken = `modules:\n  - name: [unclosed\n${legacy}`;
    assert.deepEqual(stripReservedModuleEntries(broken)!.evicted, ["custom"], "an unparseable item does not hide a legacy one");
    assert.equal(stripReservedModuleEntries(broken)!.text, "modules:\n  - name: [unclosed\n");
    // The record shape predicate.
    assert.equal(isLegacyReservedModuleEntry({ name: "custom", version: "", source: "Unknown" }), true, "empty version and a case-insensitive `unknown` source");
    assert.equal(isLegacyReservedModuleEntry({ name: "custom", version: "1.0.0" }), false);
    assert.equal(isLegacyReservedModuleEntry({ name: "custom", source: "built-in" }), false);
    assert.equal(isLegacyReservedModuleEntry({ name: "bmm" }), false, "not a reserved name");
    assert.equal(isLegacyReservedModuleEntry(["custom"]), false);
    assert.equal(isLegacyReservedModuleEntry(null), false);

    // PJAN-185: a comment inside the modules list used to hide legacy entries (split lines keep
    // their line ending, which the blank/comment test never spanned), blocking the eviction that
    // keeps the BMAD installer from deleting _bmad/custom.
    {
      const crlf = (text: string) => text.replace(/\n/g, "\r\n");
      // A comment between `modules:` and the first item: the entry below it is evicted.
      const lead = `modules:\n  # note\n${legacy}ides:\n  - claude\n`;
      assert.deepEqual(stripReservedModuleEntries(lead)!.evicted, ["custom"]);
      assert.equal(stripReservedModuleEntries(lead)!.text, "modules:\n  # note\nides:\n  - claude\n");
      // A comment between items at item indent no longer ends the block early.
      const mid = `modules:\n${real}  # note\n${legacy}`;
      assert.deepEqual(stripReservedModuleEntries(mid)!.evicted, ["custom"]);
      assert.equal(stripReservedModuleEntries(mid)!.text, `modules:\n${real}  # note\n`);
      // CRLF manifests: comments recognized, and the output keeps CRLF byte for byte.
      assert.deepEqual(stripReservedModuleEntries(crlf(lead))!.evicted, ["custom"]);
      assert.equal(stripReservedModuleEntries(crlf(lead))!.text, crlf("modules:\n  # note\nides:\n  - claude\n"));
      // The last line without its newline (comment or entry) is still handled.
      assert.deepEqual(stripReservedModuleEntries(`modules:\n  # note\n${legacy.replace(/\n$/, "")}`)!.evicted, ["custom"]);
      assert.equal(stripReservedModuleEntries(`modules:\n${legacy}# section note\n${real}`)!.text, `modules:\n# section note\n${real}`, "an unindented comment between items is kept");

      // Comment ownership: a comment at or left of the item indent annotates the NEXT entry and
      // always survives -- above a kept entry, and even above an evicted one.
      assert.equal(stripReservedModuleEntries(`modules:\n${legacy}  # the real module\n${real}`)!.text, `modules:\n  # the real module\n${real}`);
      assert.equal(stripReservedModuleEntries(`modules:\n${real}  # legacy junk\n${legacy}`)!.text, `modules:\n${real}  # legacy junk\n`);
      assert.equal(stripReservedModuleEntries(`modules:\n${legacy}  # odd spot\n  - name: scripts\n    version: null\n    source: unknown\nnext: 1\n`)!.text,
        "modules:\n  # odd spot\nnext: 1\n", "a comment between two evicted entries is kept");
      // A comment deeper than the item indent is inside the previous item's body and follows it:
      assert.equal(stripReservedModuleEntries(`modules:\n${legacy}    # body trailer\n${real}`)!.text, `modules:\n${real}`);
      assert.equal(stripReservedModuleEntries(`modules:\n  - name: custom\n    # why null\n    version: null\n    source: unknown\n${real}`)!.text, `modules:\n${real}`);
      // PJAN-190: the run before the next entry is classified line by line. A deeper comment after
      // an at-indent annotation no longer drags the annotation out with the evicted entry above.
      const mixed = `modules:\n${legacy}  # about next\n    # deeper\n${real}`;
      assert.equal(stripReservedModuleEntries(mixed)!.text, `modules:\n  # about next\n${real}`, "the at-indent annotation survives a deeper comment below it");
      assert.equal(stripReservedModuleEntries(crlf(mixed))!.text, crlf(`modules:\n  # about next\n${real}`));
      // PJAN-190: a blank line between entries is a separator and survives, LF or CRLF, bare or
      // whitespace-only, at any depth; the line terminator is not indentation.
      const legacy0 = "- name: custom\n  version: null\n  source: unknown\n";
      const real0 = "- name: bmm\n  version: 6.12.0\n  source: built-in\n";
      const columnZero = `modules:\n${legacy0}\n${real0}ides:\n- claude\n`;
      assert.equal(stripReservedModuleEntries(columnZero)!.text, `modules:\n\n${real0}ides:\n- claude\n`, "a bare blank line between column-zero items survives");
      assert.equal(stripReservedModuleEntries(crlf(columnZero))!.text, crlf(`modules:\n\n${real0}ides:\n- claude\n`));
      const deepBlank = `modules:\n${legacy}      \n${real}`;
      assert.equal(stripReservedModuleEntries(deepBlank)!.text, `modules:\n      \n${real}`, "a whitespace-only separator deeper than the items survives byte for byte");
      assert.equal(stripReservedModuleEntries(crlf(deepBlank))!.text, crlf(`modules:\n      \n${real}`));
      assert.equal(stripReservedModuleEntries(`modules:\n${legacy}\n${real.replace(/\n$/, "")}`)!.text, `modules:\n\n${real.replace(/\n$/, "")}`, "no final newline");
      assert.equal(stripReservedModuleEntries(`modules:\n${legacy}\n  - name: scripts\n    version: null\n    source: unknown\nnext: 1\n`)!.text,
        "modules:\n\nnext: 1\n", "a separator between two evicted entries is kept");
      // A whitespace-only line holding a tab goes with the evicted record: kept, it would leave YAML
      // that refuses to parse ("tabs are not allowed as indentation"), LF or CRLF.
      for (const tabbed of [`modules:\n${legacy}\t\n  - name: scripts\n    version: null\n    source: unknown\nnext: 1\n`]) {
        for (const text of [tabbed, crlf(tabbed)]) {
          const out = stripReservedModuleEntries(text)!.text;
          assert.equal(out, text.includes("\r") ? "modules:\r\nnext: 1\r\n" : "modules:\nnext: 1\n");
          assert.doesNotThrow(() => YAML.parse(out));
        }
      }
      // A blank line INSIDE an evicted body (between its own fields) is the body's, and goes with it.
      assert.equal(stripReservedModuleEntries(`modules:\n  - name: custom\n\n    version: null\n    source: unknown\n${real}`)!.text, `modules:\n${real}`);
      // Parse equality for the PJAN-190 shapes: the original minus exactly the evicted entry.
      for (const text of [mixed, columnZero, deepBlank, crlf(mixed), crlf(columnZero)]) {
        const before = YAML.parse(text) as { modules: Array<{ name: string }>; ides?: unknown };
        const after = YAML.parse(stripReservedModuleEntries(text)!.text) as typeof before;
        assert.deepEqual(after.modules, before.modules.filter((module) => module.name !== "custom"));
        assert.deepEqual(after.ides, before.ides);
      }
      // A bare `- custom` scalar stays an operator selection, byte for byte, comment or not.
      assert.equal(stripReservedModuleEntries("modules:\n  # pick\n  - custom\nnext: 1\n"), undefined);
      assert.equal(stripReservedModuleEntries(`modules:\n${legacy}  - custom\n`)!.text, "modules:\n  - custom\n");

      // Parse equality: the edited manifest parses as the original minus exactly the evicted
      // entry, every other key unchanged, comments and all.
      const original = "installation:\n  version: 6.12.0\nmodules:\n  # lead\n" +
        `${real}  # kept note\n${legacy}    # deep trailer\nides:\n  - claude\n`;
      const edited = stripReservedModuleEntries(original)!;
      assert.deepEqual(edited.evicted, ["custom"]);
      const before = YAML.parse(original) as { installation: unknown; modules: Array<{ name: string }>; ides: unknown };
      const after = YAML.parse(edited.text) as typeof before;
      assert.deepEqual(after.installation, before.installation);
      assert.deepEqual(after.ides, before.ides);
      assert.deepEqual(after.modules, before.modules.filter((module) => module.name !== "custom"));
    }

    // evictReservedModuleEntries: dry run reports without writing; a real run writes; an unreadable manifest is left alone.
    const repo = fresh("manifest"); const path = join(repo, "_bmad", "_config", "manifest.yaml");
    assert.deepEqual(evictReservedModuleEntries(repo, false), { evicted: [], changedFiles: [], details: [] }, "no manifest");
    put(path, manifest);
    const dry = evictReservedModuleEntries(repo, true);
    assert.deepEqual(dry.evicted, ["custom"]); assert.deepEqual(dry.changedFiles, [path]); assert.equal(dry.original, manifest);
    assert.match(dry.details.join("\n"), /would remove legacy manifest module "custom"[\s\S]*_bmad\/custom/);
    assert.equal(readFileSync(path, "utf8"), manifest, "a dry run writes nothing");
    const wet = evictReservedModuleEntries(repo, false);
    assert.match(wet.details.join("\n"), /^removed legacy manifest module "custom"/);
    assert.equal(readFileSync(path, "utf8"), stripped.text, "a real run writes exactly the stripped text");
    assert.deepEqual(evictReservedModuleEntries(repo, false), { evicted: [], changedFiles: [], details: [] }, "a second run has nothing left to do");
    const unreadableRepo = fresh("manifest-dir"); mkdirSync(join(unreadableRepo, "_bmad", "_config", "manifest.yaml"), { recursive: true });
    assert.deepEqual(evictReservedModuleEntries(unreadableRepo, false), { evicted: [], changedFiles: [], details: [] }, "an unreadable manifest is skipped, not thrown");
    console.log("PASS reserved-modules: only legacy reserved records are dropped, every other byte survives, dry run writes nothing");
  }

  // 4. Inside a git work tree, git-ignored files are fingerprinted by metadata, never read;
  //    tracked and untracked non-ignored files stay sha256; a write to an ignored file is still a change.
  {
    const repo = fresh("git-ignored");
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => {
      const out = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env: hermeticEnv({ GIT_CEILING_DIRECTORIES: "/tmp" }) });
      assert.equal(out.status, 0, `git ${args.join(" ")}: ${out.stderr}`);
    };
    git("init", "-q");
    put(join(repo, ".gitignore"), "target/\n*.bin\n");
    put(join(repo, "src", "main.rs"), "fn main() {}\n");
    put(join(repo, "notes.txt"), "untracked, not ignored\n");
    put(join(repo, "target", "debug", "huge.o"), "build output");
    put(join(repo, "blob.bin"), "ignored by glob");
    put(join(repo, "skills", "x", "SKILL.md"), "scoped under ignored");
    put(join(repo, ".git", "info", "exclude"), "skills/\n");
    git("add", ".gitignore", "src/main.rs");
    const snap = snapshotTree(repo);
    assert.match(snap.get("src/main.rs") ?? "", /^file:[0-9a-f]{64}:\d+$/, "a tracked file stays sha256");
    assert.match(snap.get("notes.txt") ?? "", /^file:[0-9a-f]{64}:\d+$/, "an untracked non-ignored file stays sha256");
    assert.match(snap.get("target/debug/huge.o") ?? "", /^file:meta:\d+:12:/, "a file under an ignored dir is metadata");
    assert.match(snap.get("blob.bin") ?? "", /^file:meta:\d+:15:/, "a file matched by an ignore glob is metadata");
    assert.match(snap.get("skills/x/SKILL.md") ?? "", /^file:meta:/, "info/exclude counts as ignored");
    assert.match(snapshotTree(repo, { roots: ["skills/x"] }).get("skills/x/SKILL.md") ?? "", /^file:meta:/, "a scoped root below an ignored dir is metadata");
    assert.match(snapshotTree(repo, { hashIgnored: true }).get("target/debug/huge.o") ?? "", /^file:[0-9a-f]{64}:\d+$/, "hashIgnored restores sha256");
    // Unreadable ignored files are never opened, so they need no tolerance.
    if (!isRoot) {
      chmodSync(join(repo, "blob.bin"), 0o000);
      assert.match(snapshotTree(repo).get("blob.bin") ?? "", /^file:meta:0:15:/, "an unreadable ignored file is not read");
      chmodSync(join(repo, "blob.bin"), 0o644);
    }
    const before = snapshotTree(repo);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); // past coarse timestamp granularity
    writeFileSync(join(repo, "target", "debug", "huge.o"), "build output"); // same bytes, new write
    put(join(repo, "target", "debug", "new.o"), "fresh");
    const after = snapshotTree(repo);
    assert.deepEqual(changedTreePaths(repo, before, after), [join(repo, "target", "debug", "huge.o"), join(repo, "target", "debug", "new.o")],
      "a rewrite and a new file under an ignored dir are both changes");
    assert.deepEqual(changedTreePaths(repo, after, snapshotTree(repo)), [], "an untouched tree has no changes");
    console.log("PASS snapshotTree: git-ignored files are metadata-fingerprinted, tracked/untracked stay byte-exact");
  }
} finally {
  try { chmodSync(scratch, 0o700); } catch { /* gone */ }
  rmSync(scratch, { recursive: true, force: true });
}
console.log("PJAN-184 tree primitives: 8 checkpoint groups passed");
