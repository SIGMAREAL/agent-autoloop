// An offline or busy laptop must not steal work, replay a write, or get another node's session.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { randomBytes } from "node:crypto";
import WebSocket from "ws";
import { startPool } from "../pool-server.mjs";
import { joinPool } from "../pool-node.mjs";
import { launch } from "../bridge.mjs";

const key = () => randomBytes(32).toString("hex");
async function until(check) {
  for (let i = 0; i < 800; i++) {
    if (check()) return;
    await sleep(20);
  }
  assert.fail("no progress");
}
async function fixture(t) {
  const dir = mkdtempSync("/tmp/pool-");
  const save = (file, value, mode = 0o600) => {
    const path = join(dir, file);
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value), { mode });
    return path;
  };
  const socket = join(dir, "pool");
  const mini = key(),
    book = key();
  const audit = [];
  const params = {
    port: 0,
    socket,
    waitMs: 2500,
    nodes: [
      { id: "mini", token: mini },
      { id: "book", token: book },
    ],
  };
  const pool = await startPool(params, (event) => audit.push(event));
  const agents = [];
  t.after(async () => {
    for (const agent of agents) agent.close();
    await pool.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const url = "ws://127.0.0.1:" + pool.port + "/v1/executors";
  const config = save("ai", {
    model: "example",
    effort: "high",
    stateDir: dir,
    contextRoot: dir,
    repo: "example/app",
    allowedConversations: ["b".repeat(64)],
  });
  const old = process.env.AGENT_AUTOLOOP_CONTEXT;
  process.env.AGENT_AUTOLOOP_CONTEXT = save("ctx", { events: [], sample: "CENTRAL_ONLY" });
  t.after(() => {
    if (old === undefined) delete process.env.AGENT_AUTOLOOP_CONTEXT;
    else process.env.AGENT_AUTOLOOP_CONTEXT = old;
  });
  function node(id, opts = {}) {
    const program = save(
      id,
      `#!${process.execPath}
const args=process.argv;
const send=(event)=>console.log(JSON.stringify(event));
const prompt=require("fs").readFileSync(0,"utf8");
send({type:"thread.started",thread_id:"${id}-thread"});
if(args.includes("resume"))send({type:"resume",id:args.find(s=>s.endsWith("-thread"))});
function finish(){send({type:"turn.completed"});process.exit(0)}
if(prompt==="wait")setInterval(()=>{},1000);
else if(["read","write","inspect","write-then-inspect"].includes(prompt)){
 const a=JSON.parse(args.find(a=>a.startsWith("mcp_servers.feedback.args=")).split("=")[1]);
 const p=require("child_process").spawn(process.execPath,a);
 const call=(id,method,params)=>p.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\\n");
 call(1,"initialize",{protocolVersion:"2025-03-26",capabilities:{},clientInfo:{name:"test",version:"1"}});
 require("readline").createInterface({input:p.stdout}).on("line",s=>{
   const v=JSON.parse(s);
   if(v.id===1){call(undefined,"notifications/initialized",{});call(2,"tools/call",{name:prompt==="read"?"read_context":prompt==="inspect"?"inspect_bug":"create_issue",arguments:{}})}
   if(v.id===2&&prompt==="write-then-inspect"){call(3,"tools/call",{name:"inspect_bug",arguments:{}});return}
   if(v.id===3||(v.id===2&&prompt==="inspect")){send({type:"inspected"});return}
   if(v.id===2){p.kill();if(prompt==="write"||!s.includes("CENTRAL_ONLY"))process.exit(1);finish()}
 });
}else finish();`,
      0o700,
    );
    const peerFile = save(id + ".json", { cwd: dir, codexProgram: program });
    const agent = joinPool({ id, url, token: id === "mini" ? mini : book, peerFile, ...opts });
    agents.push(agent);
    return agent;
  }
  function run(prompt, resume) {
    const args = [
      "exec",
      "--ignore-user-config",
      "--ignore-rules",
      ...(resume ? ["resume"] : []),
      "--json",
      "--skip-git-repo-check",
      ...(resume ? [resume] : []),
      prompt,
    ];
    const r = launch({ socket }, args, config);
    r.text = "";
    r.stdout.on("data", (chunk) => (r.text += chunk));
    return r;
  }
  return { node, run, pool, url, mini, book, config, save, socket, audit, params };
}
const options = { skip: process.platform === "win32", timeout: 90000 };
test("concurrent claims, preferred node, safe failover and automatic rejoin", options, async (t) => {
  const { node, run, pool } = await fixture(t);
  const book = node("book"),
    mini = node("mini");
  await until(() => pool.status().idle.length === 2);
  const a = run("wait");
  await until(() => a.text.includes("mini-thread"));
  const b = run("read");
  assert.equal(await b.closed, 0);
  assert.match(b.text, /book-thread/);
  const session = JSON.parse(b.text.split("\n")[0]).thread_id;
  mini.close();
  assert.equal(await a.closed, 75);
  node("mini");
  await until(() => pool.status().idle.length === 2);
  const same = run("again", session);
  assert.equal(await same.closed, 0);
  assert.match(same.text, /"type":"resume","id":"book-thread"/);
  book.close();
  await until(() => pool.status().idle.join() === "mini");
  const moved = run("again", session);
  assert.equal(await moved.closed, 0);
  assert.match(moved.text, /mini-thread/);
  assert.doesNotMatch(moved.text, /resume/);
});
test("disconnect during bug triage hands off reads but never forgets an earlier write", options, async (t) => {
  const { node, run, pool } = await fixture(t);
  for (const [prompt, code] of [
    ["inspect", 75],
    ["write-then-inspect", 76],
  ]) {
    const mini = node("mini");
    await until(() => pool.status().idle.length === 1);
    const job = run(prompt);
    await until(() => job.text.includes("inspected"));
    mini.close();
    assert.equal(await job.closed, code);
    assert.equal(job.pending, code === 76);
  }
});
test("offline queue recovers and an interrupted write cannot be replayed", options, async (t) => {
  const { node, run, pool, audit } = await fixture(t);
  const a = run("write");
  await until(() => pool.status().waiting === 1);
  node("mini");
  assert.equal(await a.closed, 76);
  assert.equal(pool.status().waiting, 0);
  assert.equal(audit.filter((event) => event.type === "assigned").length, 1);
  assert.equal(JSON.stringify(audit).includes("write"), false);
});
test("node keys, capacity, drain and plaintext boundary", options, async (t) => {
  const { url, mini, node, pool, run } = await fixture(t);
  assert.throws(() =>
    joinPool({ id: "book", token: mini, url: "ws://example.org/v1/executors", peerFile: "/tmp/file" }),
  );
  const denied = async (id, token) => {
    const ws = new WebSocket(url, { headers: { authorization: "Bearer " + token, "x-node-id": id } });
    const [, res] = await once(ws, "unexpected-response");
    res.resume();
    return res.statusCode;
  };
  assert.equal(await denied("book", mini), 403);
  node("mini");
  await until(() => pool.status().idle.length === 1);
  assert.equal(await denied("mini", mini), 409);
  const first = run("wait");
  await until(() => first.text.includes("mini-thread"));
  const second = run("next");
  assert.equal(await second.closed, 75);
  first.child.kill();
  await first.closed;
  await until(() => pool.status().idle.length === 1);
});

test("real wrapper and status use the pool without a local login or tool credentials", options, async (t) => {
  const { node, pool, config, save, socket } = await fixture(t);
  node("mini");
  await until(() => pool.status().idle.length === 1);
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const peer = save("pool.json", { socket });
  const call = (...args) =>
    promisify(execFile)(process.execPath, [new URL("../codex-wrapper.mjs", import.meta.url).pathname, ...args], {
      env: { ...process.env, PETWINS_FEEDBACK_AI_CONFIG: config, AGENT_FEEDBACK_PEER: peer },
      timeout: 30000,
    });
  assert.deepEqual(JSON.parse((await call("login", "status")).stdout).idle, ["mini"]);
  const out = (await call("exec", "--json", "--skip-git-repo-check", "-c", 'sandbox_mode="read-only"', "read")).stdout;
  assert.match(out, /pool.mini.mini-thread/);
  assert.match(out, /bridge.verified/);
});
test("a remote job can only supply the fixed Codex argument subset", async () => {
  const { checkTurn } = await import("../pool-protocol.mjs");
  const cmd = ["exec", "--ignore-user-config", "--ignore-rules", "--json"];
  for (const option of [
    ["-c", 'mcp_servers.extra.command="/bin/echo"'],
    ["--enable", "shell_tool"],
    ["-c", 'sandbox_mode="danger-full-access"'],
    ["--cd", "/"],
    ["-m", "--help"],
  ]) {
    assert.throws(() => checkTurn([...cmd, ...option, "prompt"]));
  }
});

test("an overloaded node stays connected but new turns go to its sibling", options, async (t) => {
  const { node, run, pool, params } = await fixture(t);
  await assert.rejects(startPool(params), /address already in use|pool_socket_busy/);
  node("mini", { maxLoadPerCore: Number.MIN_VALUE });
  node("book");
  await until(() => pool.status().draining.includes("mini") && pool.status().idle.includes("book"));
  const r = run("one");
  assert.equal(await r.closed, 0);
  assert.match(r.text, /pool.book.book-thread/);
});

test("direct TLS never listens on a wildcard or LAN address", options, async (t) => {
  const { params, pool } = await fixture(t);
  for (const address of ["0.0.0.0", "192.168.1.1", "100.128.1.1", "100.63.0.1", "example.org"]) {
    await assert.rejects(
      startPool({ ...params, socket: params.socket + "other", tls: { address } }),
      /invalid_pool_tls/,
    );
  }
  assert.deepEqual(pool.status().offline, ["mini", "book"]);
});
