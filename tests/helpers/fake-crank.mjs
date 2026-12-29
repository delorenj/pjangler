import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A stand-in for the `crank` command (delorenj/crank), which CI does not have. It answers in the
 * shapes the real one prints and logs every call as {args, input}:
 *   - `policy` resolves project block > crank.toml > default, enough for what pj shows
 *   - everything else prints `crank: <args>`, or `[]` with --json
 * `answers` overrides a command: {sessions: {code, stdout, stderr, hang}}. How crank itself decides is
 * tested in its own repo.
 */
export function fakeCrank(dir) {
  const path = join(dir, "fake-crank");
  const log = join(dir, "fake-crank.calls");
  const answers = join(dir, "fake-crank.answers.json");
  writeFileSync(path, `#!${process.execPath}
const fs = require("node:fs"), { join } = require("node:path");
const { parse } = require(${JSON.stringify(fileURLToPath(import.meta.resolve("smol-toml")).replace(/index\.js$/, "index.cjs"))});
const args = process.argv.slice(2), json = args.includes("--json");
const input = args.includes("--hook") || args.includes("--batch") ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, input }) + "\\n");
const answer = (fs.existsSync(${JSON.stringify(answers)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(answers)}, "utf8")) : {})[args[0]];
if (answer) {
  process.stdout.write(answer.stdout ?? "");
  process.stderr.write(answer.stderr ?? "");
  process.exitCode = answer.code ?? 0;
  if (answer.hang) setInterval(() => {}, 1000);
} else if (args[0] === "policy") {
  const globalPath = join(process.env.XDG_CONFIG_HOME, "33god", "crank.toml");
  const own = JSON.parse(fs.readFileSync(join(args[args.indexOf("--root") + 1], ".project.json"), "utf8")).crank;
  const all = fs.existsSync(globalPath) ? parse(fs.readFileSync(globalPath, "utf8")) : {};
  const pick = (mine, theirs, otherwise) => mine !== undefined ? [mine, "project"] : theirs !== undefined ? [theirs, "global"] : [otherwise, "default"];
  const [enabled, enabledSource] = pick(own?.enabled, all.enabled_by_default, false);
  const [interval, intervalSource] = pick(own?.interval, all.default_interval, "5m");
  const [prompt, promptSource] = pick(own?.prompt, all.prompt);
  const [goal, goalSource] = pick(own?.goal, all.goal);
  console.log(JSON.stringify({ enabled, enabledSource, interval, intervalSource, ...(prompt ? { prompt, promptSource } : {}), ...(goal ? { goal, goalSource } : {}),
    rules: own?.rules ?? [], zellijSession: all.zellij_session ?? "Workspace", globalPath, globalInterval: all.default_interval ?? "5m", declared: own !== undefined }));
} else console.log(json ? "[]" : "crank: " + args.join(" "));
`);
  chmodSync(path, 0o755);
  return {
    path,
    /** Every call since the last look. */
    calls() {
      const rows = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
      writeFileSync(log, "");
      return rows;
    },
    /** Set what each named command answers; `{}` clears. */
    answer: (by) => writeFileSync(answers, JSON.stringify(by)),
  };
}
