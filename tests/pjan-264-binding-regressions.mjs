import "./helpers/hermetic-suite.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { bundleDir, bundleSrc } from "./helpers/bundle-src.mjs";
import { hermeticEnv, hermeticScratch } from "./helpers/hermetic-env.mjs";

const work = hermeticScratch("pjan-264-");
const bundle = bundleDir("pjan-264-bundle-");
try {
  const bin = join(work, "path with spaces"); mkdirSync(bin, { recursive: true });
  const home = join(work, "home"); mkdirSync(home);
  const fake = join(bin, "krebs");
  writeFileSync(fake, `#!${process.execPath}\nlet s=''; process.stdin.on('data',x=>s+=x); process.stdin.on('end',()=>{const q=JSON.parse(s); if (process.env.MODE==='inherited') { require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'}); return; } if (process.env.MODE==='hang') { process.on('SIGTERM',()=>{}); setInterval(()=>{},1000); return; } if(process.env.MODE==='oversize'){process.stdout.write('x'.repeat(70000));return} if(process.env.MODE==='malformed'){process.stdout.write('{}{}');return} if(process.env.MODE==='exit'){process.exit(+process.env.CODE)} if(process.env.MODE==='invalid'){console.log(JSON.stringify({status:'bound'}));return} if(process.env.MODE==='echo'){console.log(JSON.stringify({status:'unknown',request:q,argv:process.argv.slice(2)}));return} console.log(process.env.RESPONSE);});\n`);
  chmodSync(fake, 0o755);
  const env = (extra = {}) => hermeticEnv({ HOME: home, XDG_CONFIG_HOME: join(work, "config"), XDG_STATE_HOME: join(work, "state"), PATH: bin, ...extra });
  const outfile = join(bundle, "lookup.mjs");
  bundleSrc({ entryPoints: [resolve("src/binding/lookup.ts")], outfile });
  const { lookupBinding } = await import(pathToFileURL(outfile).href);
  const request = { principal: { agent_id: "agent", plane_member_uuid: "member" }, identity: { harness: "hermes", native_session_id: "session with spaces", session_incarnation: "42:12345", certified: true }, turn: 6, as_of_binding_rev: 1 };
  const call = (opts = {}, req = request) => lookupBinding(req, { executable: fake, env: env(), timeoutMs: 300, ...opts });
  const echo = await call({env:env({MODE:"echo"})});
  assert.deepEqual(echo.argv, ["authority", "binding", "--json"]);
  assert.deepEqual(echo.request, {principal:request.principal,binding_key:"hermes:session with spaces:42:12345",turn:6,as_of_binding_rev:1});
  for (const status of ["unbound","pending","unknown"]) assert.deepEqual(await call({env:env({RESPONSE:JSON.stringify({status,ticket_key:null})})}), {status,ticket_key:null});
  const bound = {status:"bound",ticket_key:"plane:00000000-0000-0000-0000-000000000001:00000000-0000-0000-0000-000000000002",source:"correction",binding_rev:2,from_turn:5,to_turn:null,evidence:{ref:"V15 V34"}};
  assert.deepEqual(await call({env:env({RESPONSE:JSON.stringify(bound)})}), bound);
  // Read-side vectors only: authority supplies these answers; the adapter does not resolve tiers.
  for (const [vector, source, rev, from, to] of [["V14","explicit",2,1,null],["V15","correction",2,5,null],["V17","late_repair",3,1,2],["V18","inherited",1,1,3],["V18-explicit","explicit",2,3,null],["V34-pinned","match",1,1,null]]) {
    const answer = {...bound, source, binding_rev:rev, from_turn:from, to_turn:to, evidence:{vector}};
    assert.deepEqual(await call({env:env({RESPONSE:JSON.stringify(answer)})}), answer);
  }
  for (const [mode, diagnostic] of [["hang","timeout"],["inherited","timeout"],["oversize","output_oversized"],["malformed","malformed_response"],["invalid","invalid_bound_response"]]) assert.equal((await call({env:env({MODE:mode})})).diagnostic, diagnostic);
  for (const [code, diagnostic] of [[1,"internal_error"],[2,"bad_request"],[3,"refused_or_conflict"],[4,"upstream_unknown"],[7,"nonzero_exit"]]) assert.equal((await call({env:env({MODE:"exit",CODE:String(code)})})).diagnostic, diagnostic);
  assert.equal((await call({executable:join(work,"missing")})).diagnostic,"missing_executable");
  assert.equal((await call({}, {...request,identity:{...request.identity,certified:false}})).diagnostic,"uncertified_identity");
  const controller = new AbortController(); const pending = call({signal:controller.signal,env:env({MODE:"hang"}),timeoutMs:2000}); setTimeout(()=>controller.abort(),50); assert.equal((await pending).diagnostic,"cancelled");
  const cli = resolve("dist/index.js");
  const run = (req, extra = {}) => spawnSync(process.execPath, [cli,"binding","--json"], {cwd:work,env:env(extra),input:JSON.stringify(req),encoding:"utf8",timeout:8000});
  for (const session of ["one","two","one"]) {
    const result = run({...request,identity:{...request.identity,native_session_id:session}},{MODE:"echo"});
    assert.equal(result.status,0,result.stderr); assert.equal(JSON.parse(result.stdout).request.binding_key,`hermes:${session}:42:12345`);
  }
  for (const [mode, extra, expected] of [["malformed",{},"malformed_response"],["oversize",{},"output_oversized"],["invalid",{},"invalid_bound_response"],["hang",{},"timeout"],["exit",{CODE:"3"},"refused_or_conflict"],["exit",{CODE:"4"},"upstream_unknown"],["exit",{CODE:"2"},"bad_request"],["exit",{CODE:"1"},"internal_error"]]) {
    const result = run(request,{MODE:mode,...extra}); assert.equal(result.status,0,result.stderr); assert.equal(JSON.parse(result.stdout).diagnostic,expected);
  }
  for (const status of ["unbound","pending","unknown"]) assert.deepEqual(JSON.parse(run(request,{RESPONSE:JSON.stringify({status,ticket_key:null})}).stdout),{status,ticket_key:null});
  const missing = spawnSync(process.execPath,[cli,"binding","--json"],{cwd:work,env:env({PATH:join(work,"empty")}),input:JSON.stringify(request),encoding:"utf8",timeout:8000});
  assert.equal(JSON.parse(missing.stdout).diagnostic,"missing_executable");
  assert.deepEqual(JSON.parse(run(request,{RESPONSE:JSON.stringify(bound)}).stdout), bound);
  console.log("PJAN-264 adapter and built CLI fake subprocess checks passed");
} finally { rmSync(work,{recursive:true,force:true}); rmSync(bundle,{recursive:true,force:true}); }
