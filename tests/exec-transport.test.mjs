// exec + transport safety tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { run, runOk, runInputLease, ExecError, have, trim, withSignal } from "../src/exec.mjs";
import { safeRemotePath, b64, localExec, hdcExec, executorFor } from "../src/transport.mjs";
import { appRequest, appSessionRequest, ensureApp, helperHealth, liveHelperHealth, writeRegistration, setAppHostIdentity } from "../src/app-socket.mjs";

test("a missing helper falls back to direct in standard mode and refuses in strict mode",async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"cu-missing-app-"));
  const keys=["CODEWHALE_CU_STATE_DIR","CODEWHALE_CU_APP_SOCKET","CODEWHALE_CU_APP","CODEWHALE_CU_APPROVAL"];
  const previous=keys.map(key=>process.env[key]);
  process.env.CODEWHALE_CU_STATE_DIR=directory;
  delete process.env.CODEWHALE_CU_APP_SOCKET; delete process.env.CODEWHALE_CU_APP; delete process.env.CODEWHALE_CU_APPROVAL;
  t.after(()=>{
    keys.forEach((key,index)=>{if(previous[index]===undefined) delete process.env[key]; else process.env[key]=previous[index];});
    fs.rmSync(directory,{recursive:true,force:true});
  });
  assert.equal((await ensureApp({launch:false})).via,"direct");
  writeRegistration({path:path.join(directory,"missing.app"),launch:["must-not-launch"]});
  assert.equal((await ensureApp({launch:false})).via,"direct");
  process.env.CODEWHALE_CU_APPROVAL="strict";
  await assert.rejects(ensureApp({launch:false}),error=>error.code==="app_missing"&&/Reinstall/.test(error.message)&&/app\.json/.test(error.message));
  fs.rmSync(path.join(directory,"app.json"),{force:true});
  if(process.platform==="darwin") await assert.rejects(ensureApp({launch:false}),error=>error.code==="app_setup_required"&&/https:\/\/codewhale.net\/computer-use/.test(error.message));
  else assert.equal((await ensureApp({launch:false})).via,"direct");
});

test("macOS refuses a helper that lacks the background-control contract before any input", {skip:process.platform!=="darwin"}, async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"cu-old-helper-"));
  const savedSocket=process.env.CODEWHALE_CU_APP_SOCKET, savedApp=process.env.CODEWHALE_CU_APP;
  process.env.CODEWHALE_CU_APP_SOCKET=path.join(dir,"app.sock");
  delete process.env.CODEWHALE_CU_APP;
  const requests=[];
  const server=net.createServer(socket=>socket.once("data",data=>{
    requests.push(JSON.parse(data));
    socket.end(JSON.stringify({ok:true,app:{id:"old-fixture",sessionProtocol:2}})+"\n");
  }));
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    if(savedSocket===undefined) delete process.env.CODEWHALE_CU_APP_SOCKET; else process.env.CODEWHALE_CU_APP_SOCKET=savedSocket;
    if(savedApp===undefined) delete process.env.CODEWHALE_CU_APP; else process.env.CODEWHALE_CU_APP=savedApp;
    fs.rmSync(dir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.listen(process.env.CODEWHALE_CU_APP_SOCKET,resolve));
  await assert.rejects(executorFor({id:"local",transport:"local"}),error=>error.code==="app_upgrade_required" && /background/.test(error.message));
  assert.deepEqual(requests.map(request=>request.tool),["hello"]);
});

test("run captures stdout/stderr and exit codes without a shell", async () => {
  const r = await run("node", ["-e", "console.log('hello'); console.error('boo')"]);
  assert.equal(r.code, 0);
  assert.equal(r.stdout.trim(), "hello");
  assert.match(r.stderr, /boo/);
});

test("run reports missing executables as code -1 with ENOENT, never throws", async () => {
  const r = await run("definitely-not-a-real-tool-xyz", ["--version"]);
  assert.equal(r.code, -1);
  assert.match(r.stderr, /ENOENT/);
});

test("runOk throws ExecError on non-zero exit and includes stderr", async () => {
  await assert.rejects(() => runOk("node", ["-e", "console.error('reason-here'); process.exit(3)"]), (e) => {
    assert.ok(e instanceof ExecError);
    assert.match(e.message, /exited 3/);
    assert.match(e.message, /reason-here/);
    return true;
  });
});

test("run enforces timeouts", async () => {
  const r = await run("node", ["-e", "setInterval(()=>{},1000)"], { timeoutMs: 300 });
  assert.equal(r.timedOut, true);
});

test("run distinguishes an early cancellation from a child that was dispatched", async () => {
  const early = await withSignal(AbortSignal.abort(), () => run(process.execPath, ["-e", "process.exit(9)"]));
  assert.equal(early.aborted, true);
  assert.equal(early.spawned, false);
  const dispatched = await run(process.execPath, ["-e", "setInterval(()=>{}, 1000)"], { timeoutMs: 50 });
  assert.equal(dispatched.timedOut, true);
  assert.equal(dispatched.spawned, true);
});

test("cancelling a later pointer command closes its original input owner promptly", async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"cu-lease-cancel-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const released=path.join(dir,"released");
  const lease=await runInputLease(process.execPath,["-e",`
    const fs=require('node:fs');
    console.log(JSON.stringify({action_sent:true,input_lease:true}));
    process.stdin.resume();
    process.stdin.on('data',()=>{});
    process.stdin.on('end',()=>{fs.writeFileSync(process.argv[1],'released');process.exit(0);});
  `,released]);
  const controller=new AbortController();
  const started=Date.now();
  const motion=withSignal(controller.signal,()=>lease.send({point:{x:12,y:34}}));
  setTimeout(()=>controller.abort(),50);
  await assert.rejects(motion,error=>error.code==='cancelled');
  assert.equal(fs.readFileSync(released,'utf8'),'released');
  assert.ok(Date.now()-started<1500,'later request cancellation must not wait for the 20-second motion timeout');
  await lease.release();
});

test("an exited input owner rejects later movement immediately", async () => {
  const lease=await runInputLease(process.execPath,["-e",`
    console.log(JSON.stringify({action_sent:true,input_lease:true,pid:process.pid}));
    setTimeout(()=>process.kill(process.pid,'SIGTERM'),20);
  `]);
  const deadline=Date.now()+5000;
  while(true) {
    try { process.kill(lease.receipt.pid,0); }
    catch(error) { if(error.code==='ESRCH') break; throw error; }
    assert.ok(Date.now()<deadline,'the fixture owner must exit');
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  await new Promise(resolve=>setImmediate(resolve));
  const started=Date.now();
  await assert.rejects(lease.send({point:{x:1,y:2}}),error=>error.code==='input_owner_closed');
  assert.ok(Date.now()-started<500);
});

test("an unresponsive input helper is force-terminated within the MCP cleanup budget", async () => {
  const lease=await runInputLease(process.execPath,["-e",`
    process.on('SIGTERM',()=>{}); process.stdin.resume();
    process.stdin.on('data',()=>{}); process.stdin.on('end',()=>{});
    console.log(JSON.stringify({action_sent:true,input_lease:true}));
    setInterval(()=>{},1000);
  `]);
  const started=Date.now();
  await assert.rejects(lease.release(),error=>error.code==='input_release_failed' && error.result.signal===(process.platform==='win32'?'SIGTERM':'SIGKILL'));
  assert.ok(Date.now()-started<2500);
});

test("have() detects real and missing tools", async () => {
  assert.equal(await have("node"), true);
  assert.equal(await have("definitely-not-a-real-tool-xyz"), false);
});

test("safeRemotePath blocks traversal, metacharacters, and absolute escapes", () => {
  assert.equal(safeRemotePath(".codewhale-cu/agent/agent.mjs"), ".codewhale-cu/agent/agent.mjs");
  for (const bad of ["../../etc/passwd", "/etc/passwd", "a;rm -rf /", "a b", "$(id)", "a\nb", "a'b", ".codewhale-cu/../escape"]) {
    assert.throws(() => safeRemotePath(bad), ExecError, `should reject: ${bad}`);
  }
});

test("one-shot SSH agent refuses operations that outlive its request", async () => {
  for(const tool of ['left_mouse_down','recordingStart']) {
    const result=await run(process.execPath,['agent.mjs',b64({tool,args:{target:{x:1,y:2}}})]);
    assert.equal(result.code,0);
    assert.equal(JSON.parse(result.stdout).error.code,'persistent_session_required');
  }
});

test("b64 round-trips JSON payloads", () => {
  const obj = { tool: "screenshot", args: { region: [0, 0, 10, 10] } };
  assert.deepEqual(JSON.parse(Buffer.from(b64(obj), "base64").toString("utf8")), obj);
});

test("localExec provides run/runOk/tmpFile", async (t) => {
  const ex = localExec();
  const r = await ex.run(process.execPath, ["-e", "process.stdout.write(process.argv[1])", "hi"]);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "hi");
  const f = ex.tmpFile("cu-test-");
  t.after(() => fs.rmSync(path.dirname(f), { recursive: true, force: true }));
  assert.ok(typeof f === "string");
});

test("hdc readFile pulls into a private temp dir and cleans up only that dir", async (t) => {
  // Regression guard for the temp-dir deletion bug: readFile used to place the
  // pull directly in os.tmpdir() and then rm(dirname(tmp), {recursive}) —
  // deleting the ENTIRE user temp directory on every HDC read. The sentinel
  // proves sibling temp content now survives, and the pull must land inside a
  // private cu-hdc-* mkdtemp dir that is removed afterwards.
  const sentinel = path.join(os.tmpdir(), `cu-hdc-sentinel-${process.pid}-${Date.now()}.txt`);
  fs.writeFileSync(sentinel, "keep");
  t.after(() => fs.rmSync(sentinel, { force: true }));

  const ex = hdcExec({});
  let seenLocal = null;
  ex.pullFile = async (remote, local) => {
    seenLocal = local;
    fs.writeFileSync(local, Buffer.from("pulled-bytes"));
    return local;
  };
  const data = await ex.readFile("data/local/tmp/layout.json");
  assert.equal(data.toString(), "pulled-bytes");
  const pullDir = path.dirname(seenLocal);
  assert.equal(path.dirname(pullDir), os.tmpdir(), "pull must land in a direct child of tmpdir, never in tmpdir itself");
  assert.match(path.basename(pullDir), /^cu-hdc-/, "pull dir must be a private cu-hdc- mkdtemp dir");
  assert.ok(!fs.existsSync(pullDir), "private temp dir is removed after the read");
  assert.ok(fs.existsSync(sentinel), "sibling files in the user temp dir must survive an hdc read");
});

test("hdc readFile cleans up its private temp dir even when the pull fails", async () => {
  const ex = hdcExec({});
  let seenLocal = null;
  ex.pullFile = async (remote, local) => {
    seenLocal = local;
    throw new Error("hdc file recv failed");
  };
  await assert.rejects(() => ex.readFile("data/local/tmp/layout.json"), /hdc file recv failed/);
  assert.ok(seenLocal, "pull was attempted");
  assert.ok(!fs.existsSync(path.dirname(seenLocal)), "failed pull still cleans up its private temp dir");
});

test("hdc pullFile rejects traversal and shell metacharacters before execution", async () => {
  const ex = hdcExec({});
  for (const remote of ["/data/../secret", "/data/file;touch", "/data/$(touch)", "//data/file", null]) {
    await assert.rejects(ex.pullFile(remote, "/unused-fixture-output"), /refusing unsafe remote path/);
  }
});

test("helper authentication precedes actions and only a written action failure has an unknown outcome", {skip:process.platform==="win32"}, async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"cu-silent-helper-"));
  const saved=process.env.CODEWHALE_CU_APP_SOCKET;
  process.env.CODEWHALE_CU_APP_SOCKET=path.join(dir,"app.sock");
  const received=[];
  const sockets=new Set(), sessions=new Map();
  const domain="net.codewhale.computer-use.host.v1";
  const ledgerKey=Buffer.alloc(32,7);
  const seed=Buffer.from(crypto.hkdfSync("sha256",ledgerKey,Buffer.alloc(0),domain,32));
  const expectedKey=crypto.createPublicKey(crypto.createPrivateKey({key:Buffer.concat([Buffer.from("302e020100300506032b657004220420","hex"),seed]),format:"der",type:"pkcs8"})).export({format:"der",type:"spki"}).toString("base64");
  setAppHostIdentity({ledgerKey,label:"Fixture\nhost"});
  let authenticate=false;
  const server=net.createServer(socket=>{
    sockets.add(socket);
    socket.on("close",()=>sockets.delete(socket));
    socket.on("data",data=>{
      received.push(String(data));
      if(!authenticate) return;
      const req=JSON.parse(data);
      if(req.tool==="open_session") {
        const session={leaseToken:crypto.randomUUID(),challenge:crypto.randomBytes(32).toString("hex"),host:req.host};
        sessions.set(req.sessionId,session);
        socket.write(JSON.stringify({ok:true,hostTrustProtocol:1,leaseToken:session.leaseToken,challenge:req.sessionId==="bad-challenge"?"invalid":session.challenge})+"\n");
      } else if(req.tool==="authenticate_session") {
        const session=sessions.get(req.sessionId);
        const key=crypto.createPublicKey({key:Buffer.from(req.publicKey,"base64"),format:"der",type:"spki"});
        const message=Buffer.from([domain,req.sessionId,req.leaseToken,session.challenge,req.publicKey].join("\0"));
        assert.equal(req.publicKey,session.host.publicKey);
        assert.equal(req.leaseToken,session.leaseToken);
        assert.equal(crypto.verify(null,message,key,Buffer.from(req.proof,"base64")),true);
        session.authenticated=req.sessionId!=="refused-auth";
        socket.end(JSON.stringify(session.authenticated?{ok:true}:{ok:false,error:{code:"host_authentication_required",message:"fixture refusal"}})+"\n");
      } else {
        assert.equal(sessions.get(req.sessionId)?.authenticated,true);
        socket.end(JSON.stringify({ok:true,data:{authenticated:true}})+"\n");
      }
    });
  });
  await new Promise(resolve=>server.listen(process.env.CODEWHALE_CU_APP_SOCKET,resolve));
  t.after(async()=>{
    for(const socket of sockets) socket.destroy();
    server.close();
    if(saved===undefined) delete process.env.CODEWHALE_CU_APP_SOCKET; else process.env.CODEWHALE_CU_APP_SOCKET=saved;
    fs.rmSync(dir,{recursive:true,force:true});
  });
  await assert.rejects(appRequest({tool:"left_click",args:{}},{timeoutMs:80,signal:null}),error=>error.code==="app_timeout"&&error.requestDispatched===true);
  const controller=new AbortController();
  const pending=appRequest({tool:"left_click",args:{}},{timeoutMs:5_000,signal:controller.signal});
  while(received.length<2) await new Promise(resolve=>setTimeout(resolve,5));
  controller.abort();
  await assert.rejects(pending,error=>error.code==="cancelled"&&error.requestDispatched===true);
  assert.equal(received.length,2,"each request reached the helper before its failure");
  // Opening the session lease sends no input: its timeout is not outcome-unknown.
  await assert.rejects(appSessionRequest({tool:"left_click",args:{},sessionId:"silent-lease"},{timeoutMs:80,signal:null}),error=>error.code==="app_timeout"&&error.requestDispatched===undefined);
  authenticate=true;
  const signed=await appSessionRequest({tool:"list_apps",args:{},sessionId:"signed-lease"},{timeoutMs:1_000,signal:null});
  assert.equal(signed.data.authenticated,true);
  assert.deepEqual(sessions.get("signed-lease").host,{publicKey:expectedKey,label:"Fixture host",persistent:true});
  await appSessionRequest({tool:"close_session",sessionId:"signed-lease"},{timeoutMs:1_000,signal:null});
  await assert.rejects(appSessionRequest({tool:"left_click",args:{},sessionId:"refused-auth"},{timeoutMs:1_000,signal:null}),error=>error.code==="host_authentication_required"&&error.requestDispatched===undefined);
  await assert.rejects(appSessionRequest({tool:"left_click",args:{},sessionId:"bad-challenge"},{timeoutMs:1_000,signal:null}),error=>error.code==="app_bad_reply"&&error.requestDispatched===undefined);
  const refused=received.map(line=>JSON.parse(line)).filter(req=>["refused-auth","bad-challenge"].includes(req.sessionId));
  assert.equal(refused.some(req=>req.tool==="left_click"),false);
  assert.equal(refused.some(req=>req.sessionId==="bad-challenge"&&req.tool==="authenticate_session"),false);
  // Nothing written: an unreachable helper is a plain failure, safe to retry.
  process.env.CODEWHALE_CU_APP_SOCKET=path.join(dir,"absent.sock");
  await assert.rejects(appRequest({tool:"left_click",args:{}},{timeoutMs:1_000,signal:null}),error=>error.code==="app_unavailable"&&error.requestDispatched===undefined);
});

test("a registered helper that is gone is reported as needing repair at initialize and refused in strict mode",async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"cu-health-"));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const env={...process.env,CODEWHALE_CU_STATE_DIR:directory,CODEWHALE_CU_APP_SOCKET:path.join(directory,"app.sock"),CODEWHALE_CU_APPROVAL:"strict"};
  delete env.CODEWHALE_CU_APP;
  fs.writeFileSync(path.join(directory,"app.json"),JSON.stringify({path:path.join(directory,"Codewhale Computer Use.app")}));
  const server=spawn(process.execPath,[path.join(import.meta.dirname,"..","mcp","server.mjs")],{env,stdio:["pipe","pipe","ignore"]});
  t.after(()=>server.kill("SIGTERM"));
  const lines=[];let buffer="";
  server.stdout.on("data",chunk=>{buffer+=chunk;let i;while((i=buffer.indexOf("\n"))>=0){lines.push(JSON.parse(buffer.slice(0,i)));buffer=buffer.slice(i+1);}});
  const rpc=async(id,method,params)=>{server.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n");for(let n=0;n<200;n++){const found=lines.find(l=>l.id===id);if(found)return found.result;await new Promise(r=>setTimeout(r,50));}throw new Error(`no reply to ${method}`);};
  const init=await rpc(1,"initialize",{protocolVersion:"2025-06-18"});
  {
    assert.equal(init.serverInfo.health.status,"needs_repair");
    assert.equal(init.serverInfo.health.code,"app_missing");
    assert.match(init.serverInfo.health.repair,/Reinstall/);
    assert.match(init.instructions,/^Local Mac Computer Use helper is missing/);
    assert.match(init.instructions,/refusal-codes\.md/);
    assert.ok(Buffer.byteLength(init.instructions,"utf8")<=4096);
  }
  if(process.platform==="darwin"){
    const call=await rpc(2,"tools/call",{name:"list_apps",arguments:{}});
    const body=JSON.parse(call.content[0].text);
    assert.equal(body.error.code,"app_missing");
    assert.match(body.repair,/Reinstall/);
  }
});

test("helperHealth covers unmanaged and managed missing helpers and liveHelperHealth trusts a live socket",async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"cu-health-unit-"));
  const previous=process.env.CODEWHALE_CU_STATE_DIR, previousApp=process.env.CODEWHALE_CU_APP, previousSock=process.env.CODEWHALE_CU_APP_SOCKET;
  process.env.CODEWHALE_CU_STATE_DIR=directory; delete process.env.CODEWHALE_CU_APP;
  process.env.CODEWHALE_CU_APP_SOCKET=path.join(directory,"app.sock");
  t.after(()=>{if(previous===undefined) delete process.env.CODEWHALE_CU_STATE_DIR; else process.env.CODEWHALE_CU_STATE_DIR=previous;if(previousApp!==undefined) process.env.CODEWHALE_CU_APP=previousApp;if(previousSock===undefined) delete process.env.CODEWHALE_CU_APP_SOCKET; else process.env.CODEWHALE_CU_APP_SOCKET=previousSock;fs.rmSync(directory,{recursive:true,force:true});});
  const present=path.join(directory,"present.app");
  fs.mkdirSync(present);
  writeRegistration({path:present});
  assert.equal(helperHealth(),null);
  const gone=path.join(directory,"gone.app");
  writeRegistration({path:gone});
  const unmanaged=helperHealth();
  assert.equal(unmanaged.status,"needs_repair");
  assert.match(unmanaged.reason,/gone\.app, but that app is missing/);
  const publicKey=crypto.generateKeyPairSync("ed25519").publicKey.export({format:"der",type:"spki"}).toString("base64");
  const container=path.join(directory,"Codewhale.app");
  const helperBundle=path.join(directory,"Codewhale Computer Use.app");
  writeRegistration({path:helperBundle,managed:{protocol:1,publicKey,container,helperBundle}});
  const managed=helperHealth();
  assert.equal(managed.status,"needs_repair");
  assert.equal(managed.code,"app_missing");
  assert.match(managed.repair,/Codewhale\.app, go to Settings, Connectors, This Mac, and choose "Set up Computer Use on this Mac"/);
  assert.doesNotMatch(managed.repair,/reinstalling Codewhale/);
  const socketPath=process.platform==="win32"?`\\\\.\\pipe\\cu-health-live-${process.pid}-${Date.now()}`:path.join(directory,"live.sock");
  process.env.CODEWHALE_CU_APP_SOCKET=socketPath;
  const sockServer=net.createServer(conn=>{conn.once("data",()=>conn.end(JSON.stringify({ok:true,app:{version:"0.16.4"}})+"\n"));});
  await new Promise(resolve=>sockServer.listen(socketPath,resolve));
  t.after(()=>sockServer.close());
  assert.equal(await liveHelperHealth({timeoutMs:1_000}),null);
});
