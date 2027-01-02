import "./helpers/hermetic-suite.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";
import { bundleDir, bundleSrc } from "./helpers/bundle-src.mjs";

const root = resolve(import.meta.dirname, "..");
const dir = hermeticScratch("pjan-250-");
after(() => rmSync(dir, { recursive: true, force: true }));
const bundle = join(dir, "rule.mjs");
bundleSrc({ entryPoints: [join(root, "src/parity/board-enrollment.ts")], outfile: bundle });
const runner = join(dir, "runner.mjs");
writeFileSync(runner, `import { ensureBoardMembership, createBoardMembershipChecks, BOARD_MEMBERSHIPS } from ${JSON.stringify(bundle)}; const kind = BOARD_MEMBERSHIPS[process.env.KIND === 'owner' ? 1 : 0]; const ctx = {repoRoot: process.env.REPO, dryRun: process.env.DRY === '1'}; console.log(JSON.stringify(await (process.env.AUDIT === '1' ? createBoardMembershipChecks().find((check) => check.id === kind.id).audit(ctx) : ensureBoardMembership(kind, ctx))));`);
const px = join(dir, "px.cjs");
writeFileSync(px, `#!${process.execPath}\nconst fs=require('node:fs'); fs.appendFileSync(process.env.LOG,JSON.stringify(process.argv.slice(2))+'\\n'); if(process.env.MODE==='exit') process.exit(1); if(process.env.MODE==='archived') { console.log(JSON.stringify({ok:false,error:'archived, so an employee there would read an empty board: TEST',code:'board_archived',boards:['TEST']})); process.exit(1); } if(process.env.MODE==='refused') { console.log(JSON.stringify({ok:false,error:'token rejected',code:'auth'})); process.exit(1); } if(process.env.MODE==='bad') { console.log('bad'); process.exit(0); } if(process.env.MODE==='false') { console.log(JSON.stringify({ok:false})); process.exit(0); } if(process.env.MODE==='inapplicable') { console.log(JSON.stringify({ok:true,applicable:false,reason:'outside workspace'})); process.exit(0); } console.log(JSON.stringify({ok:true,applied:true,user:{id:'user'},boards:[{identifier:'TEST',project_id:'board-1',role:15,action:process.env.MODE==='unchanged'?'unchanged':'created'}],verified:{boards:[{identifier:'TEST',project_id:'board-1'}]}}));`);
chmodSync(px, 0o755);
function fixture(name, manifest = {status:"active"}) {
  const repo = join(dir, name); mkdirSync(repo);
  writeFileSync(join(repo, ".project.json"), JSON.stringify({...manifest,ticket_provider:{type:"plane",state:"linked",board_id:"board-1",workspace:"33god",identifier:"TEST"}}));
  const state = join(repo, "state"), log = join(repo, "calls");
  const run = (extra = {}) => { const r = spawnSync(process.execPath, [runner], {encoding:"utf8",env:hermeticEnv({REPO:repo,LOG:log,PX_BIN:px,XDG_STATE_HOME:state,PJ_SKIP_AGENT_ENROLLMENT:undefined,...extra})}); assert.equal(r.status,0,r.stderr); return JSON.parse(r.stdout); };
  return {run, repo, log, record:join(state,"pjangler/agent-session-enrollment/board-1.json"), ownerRecord:join(state,"pjangler/owner-membership/board-1.json")};
}
test("verified creation reconciles again rather than trusting a stale record", () => {
  const f=fixture("create"); assert.equal(f.run().status,"applied");
  assert.deepEqual(JSON.parse(readFileSync(f.log,"utf8").trim()),["identity","enroll","--agent-session","--workspace","33god","--board","board-1","--apply","--json"]);
  assert.equal(JSON.parse(readFileSync(f.record,"utf8")).user_id,"user"); assert.equal(f.run({MODE:"unchanged",PX_AGENT_KEY_REF:"different-ref"}).status,"noop"); assert.equal(f.run().status,"applied", "removed membership is restored"); assert.equal(f.run({MODE:"inapplicable",PX_AGENT_KEY_REF:"none"}).status,"skipped"); assert.equal(f.run({DRY:"1"}).status,"applied"); assert.equal(readFileSync(f.log,"utf8").trim().split("\n").length,4); assert.equal(f.run({AUDIT:"1"}).status,"pass", "a confirmed record passes the offline audit"); rmSync(f.record); assert.equal(f.run({AUDIT:"1"}).status,"warn", "no record: membership is not confirmed");
});
test("PJAN-267: the operator is put on the board by px ensure-owner, with its own record and the same switch", () => {
  const f = fixture("owner");
  assert.equal(f.run({KIND:"owner",AUDIT:"1"}).status, "warn");
  assert.equal(f.run({KIND:"owner",DRY:"1"}).status, "applied"); assert.equal(existsSync(f.log), false);
  assert.equal(f.run({KIND:"owner",PJ_SKIP_AGENT_ENROLLMENT:"1"}).status, "skipped"); assert.equal(existsSync(f.log), false);
  const applied = f.run({KIND:"owner"});
  assert.equal(applied.status, "applied"); assert.match(applied.summary, /^Operator membership created for TEST$/);
  assert.deepEqual(JSON.parse(readFileSync(f.log,"utf8").trim()), ["identity","ensure-owner","--workspace","33god","--board","board-1","--apply","--json"]);
  assert.ok(existsSync(f.ownerRecord)); assert.equal(existsSync(f.record), false, "the Agent Session record is separate");
  assert.equal(f.run({KIND:"owner",AUDIT:"1"}).status, "pass"); assert.equal(f.run({AUDIT:"1"}).status, "warn");
  const na = fixture("owner-na").run({KIND:"owner",MODE:"inapplicable"});
  assert.equal(na.notApplicable, true); assert.match(na.summary, /^Operator not enrolled on TEST: outside workspace$/);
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
test("PJAN-251: a legacy lifecycle status never gates enrollment", () => {
  for (const [name, manifest] of [["planned", {status:"planned"}], ["active", {status:"active"}], ["archived", {status:"archived"}], ["no-status", {}]]) { const f = fixture(name, manifest); assert.equal(f.run().status, "applied", name); assert.ok(existsSync(f.record), name); }
});
test("synchronous spawn exception is blocked and never records membership", () => {
  const f = fixture("sync-exception");
  const manifest = JSON.parse(readFileSync(join(f.repo, ".project.json"), "utf8"));
  manifest.ticket_provider.workspace = "33god\u0000bad";
  writeFileSync(join(f.repo, ".project.json"), JSON.stringify(manifest));
  const result = f.run();
  assert.equal(result.status, "blocked");
  assert.match(result.summary, /enrollment failed/i);
  assert.equal(existsSync(f.log), false);
  assert.equal(existsSync(f.record), false);
});

test("unexpected enrollment exceptions are reported as blocked", async () => {
  const { ensureBoardMembership, BOARD_MEMBERSHIPS } = await import(bundle);
  const result = await ensureBoardMembership(BOARD_MEMBERSHIPS[0], { get repoRoot() { throw new Error("fixture failure"); }, dryRun:false });
  assert.equal(result.status, "blocked");
  assert.match(result.summary, /fixture failure/);
  assert.deepEqual(result.changedFiles, []);
  assert.equal(result.wroteNothing, true);
});

test("real init links before enrolling, reruns idempotently, and keeps exceptions advisory", async () => {
  const bundleHome = bundleDir("pjan-250-recipe-");
  try {
    const recipeBundle = join(bundleHome, "recipe.mjs");
    bundleSrc({ stdin: { contents: `export { ProjectRecipe } from './src/recipes/ProjectRecipe.ts'; export { NotebookRecipe } from './src/recipes/NotebookRecipe.ts';`, resolveDir: root }, outfile: recipeBundle });
    const { ProjectRecipe, NotebookRecipe } = await import(recipeBundle);
    const base = join(dir, "real-init"), repo = join(base, "repo"), state = join(base, "state"), log = join(base, "calls");
    mkdirSync(repo, { recursive: true });
    const linked = {type:"plane",state:"linked",workspace:"33god",identifier:"TEST",identifier_source:"provider",board_id:"board-1",board_confirmed_at:"2026-01-01"};
    const planned = {...linked, state:"planned"};
    const manifest = {project_id:"fixture",status:"active",ticket_provider:planned,agents:{}};
    const manifestPath = join(repo, ".project.json");
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const fake = join(base, "px.cjs");
    writeFileSync(fake, `#!${process.execPath}\nconst fs=require('node:fs'); const m=JSON.parse(fs.readFileSync('.project.json')); fs.appendFileSync(process.env.LOG,JSON.stringify({argv:process.argv.slice(2),state:m.ticket_provider.state})+'\\n'); if(process.env.MODE==='exit')process.exit(1); console.log(JSON.stringify({ok:true,applied:true,user:{id:'user'},boards:[{project_id:'board-1',role:15,action:process.env.MODE==='unchanged'?'unchanged':'created'}],verified:{boards:[{project_id:'board-1'}]}}));\n`);
    chmodSync(fake, 0o755);
    const calls = [];
    const runtime = {
      preflightBmad() { throw Error("unexpected preflight"); },
      runGit() { return {status:1,stdout:"",stderr:"fake git"}; },
      async executePlan(plan) {
        calls.push(plan.actions.map((action) => action.kind));
        if (plan.actions.some((action) => action.kind === "ticket-provider.create-or-link")) {
          manifest.ticket_provider = linked;
          plan.project.ticket_provider = linked;
          writeFileSync(manifestPath, JSON.stringify(manifest));
        }
        return {ok:true,logs:[],errors:[],changedFiles:[]};
      },
    };
    const recipe = new ProjectRecipe(runtime), notebook = new NotebookRecipe();
    notebook.applyLocal = async () => ({ok:true,logs:[],errors:[],changedFiles:[],phases:[]});
    recipe.attachRegistry({get() { return notebook; }, async initRecipe() { return {ok:true,errors:[],notebookPlan:{remote_effect:"none",reason:"fake"}}; }, async auditRecipes() { return {ok:true,rules:[]}; }});
    const ctx = {targetDir:repo,repoRoot:repo,dryRun:false,force:false,pjanglerRoot:repo,homeDir:base};
    const envKeys = ["PX_BIN", "XDG_STATE_HOME", "LOG", "PJ_SKIP_KREBS_SCOPE", "PJ_SKIP_AGENT_ENROLLMENT", "MODE"];
    const saved = envKeys.map((key) => [key, process.env[key]]);
    try {
      Object.assign(process.env, {PX_BIN:fake, XDG_STATE_HOME:state, LOG:log, PJ_SKIP_KREBS_SCOPE:"1"});
      delete process.env.PJ_SKIP_AGENT_ENROLLMENT;
      async function run(provider, external, mode) {
        process.env.MODE = mode;
        const plan = {project:{repo_path:repo,ticket_provider:provider},manifest,actions:[...(external ? [{kind:"ticket-provider.create-or-link",enabled:true}] : []),{kind:"registry.upsert"}],apply:true};
        return recipe.init(ctx, {plan,mode:"sync"});
      }
      const first = await run(planned, true, "ok");
      const second = await run(linked, false, "unchanged");
      const failure = await run(linked, false, "exit");
      for (const result of [first, second, failure]) assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.ok(failure.warnings.some((warning) => warning.includes("board.agent-session-enrollment")));
      const invocations = readFileSync(log,"utf8").trim().split("\n").map(JSON.parse);
      assert.equal(invocations.length, 6, "each init asks for both accounts");
      assert.ok(invocations.every((call) => call.state === "linked"));
      assert.deepEqual(invocations[0].argv.slice(0,3), ["identity","enroll","--agent-session"]);
      assert.deepEqual(invocations[1].argv.slice(0,2), ["identity","ensure-owner"]);
      assert.ok(failure.warnings.some((warning) => warning.includes("board.owner-membership")));
      assert.deepEqual(readdirSync(join(state,"pjangler/owner-membership")), ["board-1.json"]);
      assert.equal(second.phases.find((phase) => phase.id === "project.optional:owner-membership").status, "unchanged");
      assert.equal(JSON.parse(readFileSync(join(state,"pjangler/agent-session-enrollment/board-1.json"),"utf8")).px_action, "unchanged");
      assert.deepEqual(readdirSync(join(state,"pjangler/agent-session-enrollment")), ["board-1.json"]);
      assert.equal(second.phases.find((phase) => phase.id === "project.optional:agent-session-enrollment").status, "unchanged");
      const invalid = {...linked, workspace:"33god\u0000bad"};
      manifest.ticket_provider = invalid;
      writeFileSync(manifestPath, JSON.stringify(manifest));
      const finalizersBefore = calls.filter((actions) => actions.includes("registry.upsert")).length;
      const exceptional = await run(invalid, false, "ok");
      assert.equal(exceptional.ok, true, JSON.stringify(exceptional.errors));
      assert.ok(exceptional.warnings.some((warning) => /board\.agent-session-enrollment:.*failed/i.test(warning)));
      assert.equal(existsSync(manifestPath), true);
      assert.equal(JSON.parse(readFileSync(manifestPath,"utf8")).ticket_provider.workspace, invalid.workspace);
      assert.equal(calls.filter((actions) => actions.includes("registry.upsert")).length, finalizersBefore + 1);
      assert.equal(exceptional.phases.find((phase) => phase.id === "project.registry:finalizer").status, "unchanged");
      assert.equal(readFileSync(log,"utf8").trim().split("\n").length, 6, "exception cannot execute px");
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  } finally { rmSync(bundleHome, {recursive:true,force:true}); }
});

test("an archived Plane board is skipped by name; another px refusal says why", () => {
  const a = fixture("board-archived"); const r = a.run({MODE:"archived"}); assert.equal(r.status, "skipped"); assert.equal(r.summary, "Plane board TEST is archived; nothing to enrol"); assert.equal(existsSync(a.record), false);
  const b = fixture("refused"); const s = b.run({MODE:"refused"}); assert.equal(s.status, "blocked"); assert.equal(s.summary, "px enrollment failed (exit 1): token rejected"); assert.equal(existsSync(b.record), false);
});
