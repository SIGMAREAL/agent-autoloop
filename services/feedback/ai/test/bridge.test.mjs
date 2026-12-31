// Do not leak hub credentials, let an offline model rerun writes, or reuse a model catalog from another computer.
import test from "node:test";
import assert from "node:assert/strict";
import { remoteArgs, command, safeToRepeat } from "../bridge.mjs";
test("only model settings and tool allowlist travel to the other Mac", () => {
  const args = remoteArgs([
    "exec",
    "--ignore-user-config",
    "-c",
    'model_catalog_json="/private/model"',
    "-c",
    'mcp_servers.feedback.command="node"',
    "-c",
    'mcp_servers.feedback.args=["config"]',
    "-c",
    'mcp_servers.feedback.env.AGENT_AUTOLOOP_CONTEXT="/private/context"',
    "-c",
    'mcp_servers.feedback.enabled_tools=["read_context"]',
    "prompt",
  ]);
  assert.deepEqual(args, [
    "exec",
    "--ignore-user-config",
    "-c",
    'mcp_servers.feedback.enabled_tools=["read_context"]',
    "prompt",
  ]);
  assert.throws(() => command({ host: "-oProxyCommand=xxx", peer: "/fixed/file.mjs", node: "/bin/node" }));
  assert.throws(() => command({ host: "mini", peer: "/bad path", node: "/bin/node" }));
});
test("only known read calls can be handed off on disconnect", () => {
  const call = (name) => JSON.stringify({ method: "tools/call", params: { name } });
  assert.ok(safeToRepeat(call("read_context")));
  for (const name of ["assign_role", "create_issue", "develop_assistant", "unregistered"])
    assert.equal(safeToRepeat(call(name)), false);
});

import { launch } from "../bridge.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
test(
  "peer passes a real MCP read across the isolated socket, offline and ambiguous writes diverge",
  { skip: process.platform === "win32", timeout: 15000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "bridge-test-"));
    const cfg = join(dir, "ai.json"),
      peer = join(dir, "peer.mjs"),
      cli = join(dir, "fake-codex"),
      ssh = join(dir, "test-ssh");
    const old = process.env.AGENT_AUTOLOOP_CONTEXT;
    t.after(() => {
      if (old === undefined) delete process.env.AGENT_AUTOLOOP_CONTEXT;
      else process.env.AGENT_AUTOLOOP_CONTEXT = old;
      rmSync(dir, { recursive: true, force: true });
    });
    const save = (p, value) => writeFileSync(p, JSON.stringify(value), { mode: 0o600 });
    process.env.AGENT_AUTOLOOP_CONTEXT = join(dir, "ctx.json");
    save(process.env.AGENT_AUTOLOOP_CONTEXT, { events: [], sample: "ONLY_THIS_TURN" });
    save(cfg, { stateDir: dir, contextRoot: dir, repo: "example/app", allowedConversations: ["b".repeat(64)] });
    save(join(dir, "peer.private"), { cwd: dir, codexProgram: cli });
    copyFileSync(new URL("../bridge-peer.mjs", import.meta.url), peer);
    writeFileSync(ssh, '#!/bin/sh\nexec "' + process.execPath + '" "' + peer + '"\n', { mode: 0o700 });
    writeFileSync(
      cli,
      `#!${process.execPath}
 const {spawn}=require("node:child_process");
 const args=JSON.parse(process.argv.find(a=>a.startsWith("mcp_servers.feedback.args=")).split("=")[1]);
 const p=spawn(process.execPath,args);
 const send=(id,method,params)=>p.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\\n");
 send(1,"initialize",{protocolVersion:"2025-03-26",capabilities:{},clientInfo:{name:"test",version:"1"}});
 require("node:readline").createInterface({input:p.stdout}).on("line",s=>{
  const v=JSON.parse(s);
  if(v.id===1){send(undefined,"notifications/initialized",{});send(2,"tools/call",{name:"read_context",arguments:{}})}
  if(v.id===2){
   if(!s.includes("ONLY_THIS_TURN"))process.exit(1);
   console.log(JSON.stringify({type:"turn.completed"}));p.kill();process.exit(0);
  }
 });
 `,
      { mode: 0o700 },
    );
    const run = () =>
      launch(
        { host: "mini", node: "/usr/bin/node", peer },
        ["exec", "--ignore-rules", "--ignore-user-config", "test"],
        cfg,
        ssh,
      );
    const ok = run();
    let lines = "";
    ok.stdout.on("data", (b) => (lines += b));
    assert.equal(await ok.closed, 0);
    assert.match(lines, /turn.completed/);
    writeFileSync(ssh, "#!/bin/sh\nexit 255\n");
    assert.equal(await run().closed, 75);
    const request = JSON.stringify({ method: "tools/call", params: { name: "create_issue" } });
    writeFileSync(ssh, "#!/bin/sh\necho '" + JSON.stringify({ request }) + "'\nexit 255\n");
    assert.equal(await run().closed, 76);
  },
);
