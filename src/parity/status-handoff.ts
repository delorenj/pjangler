import { spawnSync } from "node:child_process";
import { closeSync, fsyncSync, ftruncateSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Validate JSON, then remove only top-level member spans without serializing values. */
export function stripLifecycleStatus(text: string): string {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("expected JSON object");
  let p = text.indexOf("{") + 1;
  const ws = () => { while (/[\t\n\r ]/.test(text[p] ?? "\0")) p++; };
  const stringEnd = () => {
    p++;
    while (p < text.length) {
      if (text[p] === "\\") { p += 2; continue; }
      if (text[p++] === '"') return;
    }
    throw new Error("unterminated string");
  };
  const members: { start: number; end: number; status: boolean }[] = [];
  ws();
  while (text[p] !== "}") {
    const start = p;
    stringEnd();
    const key = JSON.parse(text.slice(start, p));
    ws(); p++; ws();
    let depth = 0;
    while (p < text.length) {
      const c = text[p];
      if (c === '"') { stringEnd(); continue; }
      if (c === "{" || c === "[") { depth++; p++; continue; }
      if (c === "}" || c === "]") { if (depth === 0) break; depth--; p++; continue; }
      if (c === "," && depth === 0) break;
      p++;
    }
    let end = p;
    while (end > start && /[\t\n\r ]/.test(text[end - 1]!)) end--;
    members.push({ start, end, status: key === "status" });
    if (text[p] === ",") { p++; ws(); } else break;
  }
  let output = text;
  for (let i = members.length - 1; i >= 0;) {
    if (!members[i]!.status) { i--; continue; }
    const last = i;
    while (i >= 0 && members[i]!.status) i--;
    const first = i + 1;
    const start = first === 0 ? members[first]!.start : members[first - 1]!.end;
    const end = first === 0 && last + 1 < members.length ? members[last + 1]!.start : members[last]!.end;
    output = output.slice(0, start) + output.slice(end);
  }
  JSON.parse(output);
  return output;
}
function syncDirectory(path: string): void { const fd = openSync(path, "r"); try { fsyncSync(fd); } finally { closeSync(fd); } }

function metadata(path: string): string {
  const stat = lstatSync(path);
  const attrs = spawnSync("getfattr", ["--absolute-names", "--dump", "--match=-", "--encoding=hex", "--", path], { encoding: "utf8", timeout: 5000 });
  if (attrs.error || attrs.status !== 0) throw new Error(`cannot verify extended attributes: ${attrs.error?.message ?? attrs.stderr}`);
  const values = attrs.stdout.split("\n").filter(line => line && !line.startsWith("# file:")).sort();
  return JSON.stringify({ uid: stat.uid, gid: stat.gid, mode: stat.mode & 0o7777, values });
}

/** Handoff preserves the displaced inode, including writes from open descriptors.
 * Publication uses hard-link no-replace. Recovery persists even on success: a
 * late fd write cannot otherwise be detected after return. This is not CAS. */
export function migrateStatusFile(repo: string, home: string): { ok: boolean; recovery: string; moved: boolean; published: boolean; changed: boolean; problem?: string } {
  const path = join(repo, ".project.json");
  let recovery = "";
  let moved = false;
  let published = false;
  let resultFd: number | undefined;
  let initial: ReturnType<typeof lstatSync> | undefined;
  try {
    const before = lstatSync(path);
    initial = before;
    if (!before.isFile() || before.isSymbolicLink()) throw new Error("manifest is not a regular file");
    const sourceMetadata = metadata(path);
    const root = join(home, ".local", "state", "pjangler", "status-recovery");
    mkdirSync(root, { recursive: true, mode: 0o700 });
    recovery = mkdtempSync(join(root, "operation-"));
    const original = join(recovery, "original");
    const receipt = join(recovery, "receipt.json");
    writeFileSync(receipt, JSON.stringify({ manifest: path, original, reconciliationRequired: true, note: "Original inode retained indefinitely, including on success. Open-descriptor writers can still modify it; reconcile before manual cleanup." }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    const receiptFd = openSync(receipt, "r"); try { fsyncSync(receiptFd); } finally { closeSync(receiptFd); }
    syncDirectory(recovery); syncDirectory(root);
    const anchor = join(recovery, "anchor");
    linkSync(path, anchor);
    const anchored = lstatSync(anchor);
    if (!anchored.isFile() || anchored.isSymbolicLink() || anchored.ino !== before.ino || anchored.dev !== before.dev) throw new Error("manifest replaced while anchoring");
    syncDirectory(recovery);
    // Build and verify an exact metadata copy before removing the source path.
    // GNU cp's explicit preserve list makes inability to copy xattrs fatal.
    const temp = join(recovery, "result");
    // Preallocate privately so the metadata copier cannot expose its temporary
    // umask-filtered inode, even when the source is world-readable.
    const reserve = openSync(temp, "wx", 0o600); closeSync(reserve);
    const copied = spawnSync("cp", ["--preserve=mode,ownership,xattr", "--reflink=never", "--", anchor, temp], { encoding: "utf8", timeout: 5000 });
    if (copied.error || copied.status !== 0) throw new Error(`cannot preserve manifest metadata: ${copied.error?.message ?? copied.stderr}`);
    resultFd = openSync(temp, "r+");
    if (metadata(anchor) !== sourceMetadata || metadata(temp) !== sourceMetadata) throw new Error("cannot preserve manifest metadata exactly");
    renameSync(path, original);
    moved = true;
    syncDirectory(repo); syncDirectory(recovery);
    const displaced = lstatSync(original);
    if (!displaced.isFile() || displaced.isSymbolicLink() || displaced.ino !== before.ino || displaced.dev !== before.dev) throw new Error("manifest was replaced during handoff");
    const inputBytes = readFileSync(original);
    const input = inputBytes.toString("utf8");
    if (!Buffer.from(input, "utf8").equals(inputBytes)) throw new Error("manifest is not valid UTF-8");
    const originalFd = openSync(original, "r"); try { fsyncSync(originalFd); } finally { closeSync(originalFd); }
    if (metadata(original) !== sourceMetadata) throw new Error("manifest metadata changed during handoff");
    const output = stripLifecycleStatus(input);
    ftruncateSync(resultFd, 0);
    writeFileSync(resultFd, output);
    fsyncSync(resultFd);
    if (metadata(temp) !== sourceMetadata || metadata(original) !== sourceMetadata) throw new Error("manifest metadata changed before publication");
    closeSync(resultFd); resultFd = undefined;
    if (!readFileSync(original).equals(inputBytes)) throw new Error("displaced manifest changed before publication");
    linkSync(temp, path);
    published = true;
    syncDirectory(repo);
    if (!readFileSync(original).equals(inputBytes)) throw new Error("displaced manifest changed during publication");
    const current = lstatSync(path), result = statSync(temp);
    if (current.dev !== result.dev || current.ino !== result.ino || readFileSync(path, "utf8") !== output) throw new Error("published manifest changed during migration");
    unlinkSync(temp);
    syncDirectory(recovery);
    return { ok: true, recovery, moved, published, changed: true };
  } catch (error) {
    if (resultFd !== undefined) { try { closeSync(resultFd); } catch { /* already closed */ } }
    if (moved && !published) {
      try { linkSync(join(recovery, "original"), path); syncDirectory(repo); } catch { /* never overwrite a writer */ }
    }
    let changed = published;
    if (moved && !published) {
      try { const current = lstatSync(path); changed = !initial || current.dev !== initial.dev || current.ino !== initial.ino; }
      catch { changed = true; }
    }
    return { ok: false, recovery, moved, published, changed, problem: (error as Error).message };
  }
}
