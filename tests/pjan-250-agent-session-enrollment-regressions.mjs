import "./helpers/hermetic-suite.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";
import { bundleSrc } from "./helpers/bundle-src.mjs";

const root = resolve(import.meta.dirname, "..");
const dir = hermeticScratch("pjan-250-");
after(() => rmSync(dir, { recursive: true, force: true }));
const bundle = join(dir, "rule.mjs");
bundleSrc({ entryPoints: [join(root, "src/parity/board-enrollment.ts")], outfile: bundle });
const runner = join(dir, "runner.mjs");
writeFileSync(runner, `import { ensureAgentSessionEnrollment, createBoardAgentSessionEnrollmentChecks } from ${JSON.stringify(bundle)}; const ctx = {repoRoot: process.env.REPO, dryRun: process.env.DRY === '1'}; console.log(JSON.stringify(process.env.AUDIT === '1' ? createBoardAgentSessionEnrollmentChecks()[0].audit(ctx) : ensureAgentSessionEnrollment(ctx)));`);
const px = join(dir, "px.cjs");
writeFileSync(px, `#!${process.execPath}\nconst fs=require('node:fs'); fs.appendFileSync(process.env.LOG,JSON.stringify(process.argv.slice(2))+'\\n'); if(process.env.MODE==='exit') process.exit(1); if(process.env.MODE==='archived') { console.log(JSON.stringify({ok:false,error:'archived, so an employee there would read an empty board: TEST',code:'board_archived',boards:['TEST']})); process.exit(1); } if(process.env.MODE==='refused') { console.log(JSON.stringify({ok:false,error:'token rejected',code:'auth'})); process.exit(1); } if(process.env.MODE==='bad') { console.log('bad'); process.exit(0); } if(process.env.MODE==='false') { console.log(JSON.stringify({ok:false})); process.exit(0); } if(process.env.MODE==='inapplicable') { console.log(JSON.stringify({ok:true,applicable:false,reason:'outside workspace'})); process.exit(0); } console.log(JSON.stringify({ok:true,applied:true,user:{id:'user'},boards:[{identifier:'TEST',project_id:'board-1',role:15,action:process.env.MODE==='unchanged'?'unchanged':'created'}],verified:{boards:[{identifier:'TEST',project_id:'board-1'}]}}));`);
chmodSync(px, 0o755);
function fixture(name, manifest = {status:"active"}) {
  const repo = join(dir, name); mkdirSync(repo);
  writeFileSync(join(repo, ".project.json"), JSON.stringify({...manifest,ticket_provider:{type:"plane",state:"linked",board_id:"board-1",workspace:"33god",identifier:"TEST"}}));
  const state = join(repo, "state"), log = join(repo, "calls");
  const run = (extra = {}) => { const r = spawnSync(process.execPath, [runner], {encoding:"utf8",env:hermeticEnv({REPO:repo,LOG:log,PX_BIN:px,XDG_STATE_HOME:state,PJ_SKIP_AGENT_ENROLLMENT:undefined,...extra})}); assert.equal(r.status,0,r.stderr); return JSON.parse(r.stdout); };
  return {run, log, record:join(state,"pjangler/agent-session-enrollment/board-1.json")};
}
test("verified creation reconciles again rather than trusting a stale record", () => {
  const f=fixture("create"); assert.equal(f.run().status,"applied");
  assert.deepEqual(JSON.parse(readFileSync(f.log,"utf8").trim()),["identity","enroll","--agent-session","--workspace","33god","--board","board-1","--apply","--json"]);
  assert.equal(JSON.parse(readFileSync(f.record,"utf8")).user_id,"user"); assert.equal(f.run({MODE:"unchanged",PX_AGENT_KEY_REF:"different-ref"}).status,"noop"); assert.equal(f.run().status,"applied", "removed membership is restored"); assert.equal(f.run({MODE:"inapplicable",PX_AGENT_KEY_REF:"none"}).status,"skipped"); assert.equal(f.run({DRY:"1"}).status,"applied"); assert.equal(readFileSync(f.log,"utf8").trim().split("\n").length,4); assert.equal(f.run({AUDIT:"1"}).status,"pass", "a confirmed record passes the offline audit"); rmSync(f.record); assert.equal(f.run({AUDIT:"1"}).status,"warn", "no record: membership is not confirmed");
});
test("unchanged membership records noop",()=>{const f=fixture("unchanged"); assert.equal(f.run({MODE:"unchanged"}).status,"noop"); assert.ok(existsSync(f.record));});
for (const mode of ["exit","false","bad","missing"]) test(`${mode} blocks without record`,()=>{const f=fixture(mode); assert.equal(f.run(mode === "missing" ? {PX_BIN:join(dir,"missing-px")} : {MODE:mode}).status,"blocked"); assert.equal(existsSync(f.record),false);});
test("the board is addressed by UUID, and a renamed identifier still confirms by UUID", () => {
  const f = fixture("renamed");
  const fake = join(dir, "renamed.cjs");
  const data = { ok:true, applied:true, user:{id:"user"}, boards:[{identifier:"RENAMED",project_id:"board-1",role:15,action:"created"}], verified:{boards:[{identifier:"RENAMED",project_id:"board-1"}]} };
  writeFileSync(fake, `#!${process.execPath}\nrequire('node:fs').appendFileSync(process.env.LOG, JSON.stringify(process.argv.slice(2))+'\\n'); console.log(${JSON.stringify(JSON.stringify(data))});\n`); chmodSync(fake, 0o755);
  assert.equal(f.run({PX_BIN:fake}).status, "applied");
  const argv = JSON.parse(readFileSync(f.log, "utf8").trim());
  assert.equal(argv[argv.indexOf("--board") + 1], "board-1", "never the mutable identifier");
  assert.ok(existsSync(f.record));
});
test("an inapplicable workspace is reported as not enrolled", () => {
  const f = fixture("not-applicable");
  const r = f.run({MODE:"inapplicable"});
  assert.equal(r.status, "skipped"); assert.equal(r.notApplicable, true); assert.match(r.summary, /not enrolled on TEST: outside workspace/);
  assert.equal(existsSync(f.record), false);
});
test("wrong board and missing verification never produce records", () => {
  for (const mode of ["wrong-board", "no-verification"]) {
    const f = fixture(mode);
    const fake = join(dir, `${mode}.cjs`);
    const data = { ok:true, applied:true, user:{id:"user"}, boards:[{identifier:"TEST",project_id:mode === "wrong-board" ? "other" : "board-1",role:15,action:"created"}], verified:mode === "no-verification" ? {} : {boards:[{identifier:"TEST",project_id:"board-1"}]} };
    writeFileSync(fake, `#!${process.execPath}\nconsole.log(${JSON.stringify(JSON.stringify(data))});\n`); chmodSync(fake, 0o755);
    assert.equal(f.run({PX_BIN:fake}).status,"blocked"); assert.equal(existsSync(f.record),false);
  }
});
test("inapplicable, dry-run, gate and audit",()=>{const f=fixture("gates"); assert.equal(f.run({AUDIT:"1"}).status,"warn"); assert.equal(f.run({DRY:"1"}).status,"applied"); assert.equal(existsSync(f.log),false); assert.equal(f.run({PJ_SKIP_AGENT_ENROLLMENT:"1"}).status,"skipped"); assert.equal(f.run({PJ_SKIP_AGENT_ENROLLMENT:"1",AUDIT:"1"}).status,"skip"); assert.equal(f.run({MODE:"inapplicable"}).status,"skipped"); assert.equal(existsSync(f.record),false);});
test("a planned or status-less manifest still enrols; an archived project does not", () => {
  for (const [name, manifest] of [["planned", {status:"planned"}], ["no-status", {}]]) { const f = fixture(name, manifest); assert.equal(f.run().status, "applied", name); assert.ok(existsSync(f.record), name); }
  const f = fixture("archived", {status:"archived"}); const r = f.run(); assert.equal(r.status, "skipped"); assert.equal(r.summary, "Project is archived"); assert.equal(existsSync(f.log), false);
});
test("an archived Plane board is skipped by name; another px refusal says why", () => {
  const a = fixture("board-archived"); const r = a.run({MODE:"archived"}); assert.equal(r.status, "skipped"); assert.equal(r.summary, "Plane board TEST is archived; nothing to enrol"); assert.equal(existsSync(a.record), false);
  const b = fixture("refused"); const s = b.run({MODE:"refused"}); assert.equal(s.status, "blocked"); assert.equal(s.summary, "px enrollment failed (exit 1): token rejected"); assert.equal(existsSync(b.record), false);
});
