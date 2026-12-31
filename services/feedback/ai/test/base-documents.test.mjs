// Prevent Base links losing records/pictures, selected views expanding to the whole Base,
// or model-supplied image identifiers escaping the original shared message and private snapshot.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Inbox } from "../intake.mjs";
import { Documents, documentLink } from "../../../../platforms/feishu/documents.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const deliveryId = "a".repeat(64),
  conversation = "b".repeat(64);
const base = "https://my.feishu.cn/base/abcdefghijklmnopqrstuvwxy1";
const wiki = "https://my.feishu.cn/wiki/abcdefghijklmnopqrstuvwxy2";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jTQAAAABJRU5ErkJggg==";

export function baseFixture(t, url = base, extra = "") {
  const dir = mkdtempSync(join(tmpdir(), "base-reader-"));
  const inbox = new Inbox(dir, [conversation]);
  inbox.accept({
    schema: "petwins.feishu.message.v1",
    deliveryId,
    source: { conversationId: conversation },
    message: { type: "text", text: url, content: {} },
    attachments: [],
  });
  const calls = join(dir, "calls.jsonl"),
    source = join(dir, "source.txt"),
    cli = join(dir, "cli.mjs");
  writeFileSync(source, "猫毛色贴错");
  writeFileSync(
    cli,
    `import {appendFileSync,readFileSync,writeFileSync,symlinkSync} from 'node:fs';
const args=process.argv.slice(2);appendFileSync(${JSON.stringify(calls)},JSON.stringify(args)+'\\n');
const path=args[2]||'', params=args.includes('--params')?JSON.parse(args[args.indexOf('--params')+1]):{};
const result=data=>console.log(JSON.stringify({ok:true,identity:'bot',data}));
${extra}
if(args.includes('+fetch')) console.log(JSON.stringify({ok:false,identity:'bot',error:{code:3380002,message:"Unsupported document type 'bitable'. Only docx is supported."}}));
else if(args.includes('+inspect')) result({type:'bitable',token:'abcdefghijklmnopqrstuvwxy1',title:'反馈'});
else if(path.endsWith('/tables')) result({items:[{table_id:'tblOne123456',name:'反馈'}],has_more:false});
else if(path.endsWith('/fields')) result({items:[{field_id:'fldTitle123',field_name:'问题',type:1},{field_id:'fldImage123',field_name:'截图',type:17}],has_more:false});
else if(path.endsWith('/records')) result({items:[{record_id:params.page_token?'recTwo12345':'recOne12345',fields:{'问题':params.page_token?'分享不了':readFileSync(${JSON.stringify(source)},'utf8'),'截图':params.page_token?[]:[{file_token:'privateFileToken1234',name:'截图.png',type:'image/png',size:70}]}}],has_more:!params.page_token,page_token:params.page_token?undefined:'next-page'});
else if(path.endsWith('/download')) {const bytes=Buffer.from('${png}','base64');writeFileSync(args[args.indexOf('--output')+1],bytes);console.log(JSON.stringify({saved_path:args[args.indexOf('--output')+1],content_type:'image/png',size_bytes:bytes.length}));}
else if(path.endsWith('/abcdefghijklmnopqrstuvwxy1')) result({app:{name:'反馈',revision:9}});
else throw Error('unexpected command '+JSON.stringify(args));`,
  );
  const config = {
    stateDir: dir,
    documents: { enabled: true, identity: "bot", profile: "test-bot", command: [process.execPath, cli] },
  };
  const reader = new Documents(inbox, config);
  t.after(() => {
    inbox.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, inbox, reader, calls, source, cli, config };
}

test("Base records page completely and expose snapshot-bound image references", async (t) => {
  const f = baseFixture(t);
  const read = await f.reader.read({ deliveryId, url: base });
  assert.equal(read.kind, "base");
  assert.equal(read.partial, false);
  assert.match(read.text, /猫毛色贴错/);
  assert.match(read.text, /分享不了/);
  assert.equal(read.images.length, 1);
  assert.equal(read.images[0].recordId, "recOne12345");
  assert.equal(read.images[0].field, "截图");
  assert.ok(!JSON.stringify(read).includes("privateFileToken"));
  writeFileSync(f.source, "changed after snapshot");
  const replay = await f.reader.read({ deliveryId, url: base });
  assert.equal(replay.snapshotId, read.snapshotId);
  assert.ok(!replay.text.includes("changed after snapshot"));
  const image = await f.reader.readImage({ deliveryId, url: base, imageIndex: 0 });
  assert.equal(image.content[1].type, "image");
  assert.equal(image.content[1].mimeType, "image/png");
  assert.deepEqual(Buffer.from(image.content[1].data, "base64"), Buffer.from(png, "base64"));
  const calls = readFileSync(f.calls, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls.filter((a) => a[2]?.endsWith("/records")).length, 2);
  assert.ok(calls.every((a) => a[a.indexOf("--as") + 1] === "bot"));
  assert.ok(calls.every((a) => a[0] !== "api" || a[1] === "GET"));
});

test("a shared table/view stays selected and cannot be widened by rewriting its URL", async (t) => {
  const url = base + "?table=tblOne123456&view=vewOne123456&from=copy";
  const f = baseFixture(t, url);
  const read = await f.reader.read({ deliveryId, url });
  assert.equal(read.coverage, "shared_view_records");
  const calls = readFileSync(f.calls, "utf8").trim().split("\n").map(JSON.parse);
  for (const args of calls.filter((a) => a[2]?.endsWith("/records")))
    assert.equal(JSON.parse(args[args.indexOf("--params") + 1]).view_id, "vewOne123456");
  await assert.rejects(f.reader.read({ deliveryId, url: base }), /document_not_shared/);
  await assert.rejects(f.reader.readImage({ deliveryId, url: base, imageIndex: 0 }), /document_not_shared/);
  assert.throws(() => documentLink(base + "?table=evil/../../escape"), /invalid_document_link/);
});

test("a Wiki-wrapped Base resolves its real type before reading records", async (t) => {
  const f = baseFixture(t, wiki);
  const read = await f.reader.read({ deliveryId, url: wiki });
  assert.equal(read.kind, "base");
  assert.match(read.text, /猫毛色贴错/);
  assert.equal(read.url, wiki);
  assert.ok(readFileSync(f.calls, "utf8").includes("+inspect"));
});

test("image reads require an existing source snapshot and reject unrelated indexes and revoked groups", async (t) => {
  const f = baseFixture(t);
  await assert.rejects(f.reader.readImage({ deliveryId, url: base, imageIndex: 0 }), /document_snapshot_required/);
  await f.reader.read({ deliveryId, url: base });
  await assert.rejects(f.reader.readImage({ deliveryId, url: base, imageIndex: 1 }), /document_image_not_found/);
  f.inbox.allowed.clear();
  await assert.rejects(f.reader.readImage({ deliveryId, url: base, imageIndex: 0 }), /unauthorized_conversation/);
});

test("a failed Base page reports permissions instead of presenting the first page as complete", async (t) => {
  const f = baseFixture(
    t,
    base,
    `if(params.page_token){console.log(JSON.stringify({ok:false,identity:'bot',error:{type:'authorization',missing_scopes:['bitable:app:readonly']}}));process.exit(0);}`,
  );
  await assert.rejects(
    f.reader.read({ deliveryId, url: base }),
    (e) => e.message === "document_permission_required" && e.requiredScopes.includes("bitable:app:readonly"),
  );
});

test("bounded large tables report partial coverage instead of an all-clear", async (t) => {
  const f = baseFixture(
    t,
    base,
    `if(path.endsWith('/records')){
    const start=Number(params.page_token||0);
    result({items:Array.from({length:100},(_,i)=>({record_id:'recItem'+String(start+i).padStart(6,'0'),fields:{'问题':'反馈'}})),has_more:true,page_token:String(start+100)});
    process.exit(0);
  }`,
  );
  const result = await f.reader.read({ deliveryId, url: base });
  assert.equal(result.partial, true);
  assert.equal(result.incompleteReason, "base_read_limit_reached");
});

test("a non-image response and a symlinked download cannot be returned as an image", async (t) => {
  const f = baseFixture(
    t,
    base,
    `if(path.endsWith('/download')){writeFileSync(args[args.indexOf('--output')+1],'<html>login</html>');result({});process.exit(0);}`,
  );
  await f.reader.read({ deliveryId, url: base });
  await assert.rejects(f.reader.readImage({ deliveryId, url: base, imageIndex: 0 }), /invalid_document_image/);
  const s = baseFixture(
    t,
    base,
    `if(path.endsWith('/download')){symlinkSync(process.execPath,args[args.indexOf('--output')+1]);result({});process.exit(0);}`,
  );
  await s.reader.read({ deliveryId, url: base });
  await assert.rejects(s.reader.readImage({ deliveryId, url: base, imageIndex: 0 }), /unsafe_document_image_path/);
});

test("the real MCP transport returns Base text and actual image content with read-only annotations", async (t) => {
  const f = baseFixture(t);
  const config = join(f.dir, "config.json");
  writeFileSync(
    config,
    JSON.stringify({ ...f.config, allowedConversations: [conversation], contextRoot: f.dir, repo: "example/app" }),
    { mode: 0o600 },
  );
  const client = new Client({ name: "base-reader-test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [new URL("../mcp.mjs", import.meta.url).pathname, "--config", config],
      stderr: "pipe",
    }),
  );
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.equal(tools.find((t) => t.name === "read_shared_document_image")?.annotations.readOnlyHint, true);
  const read = await client.callTool({ name: "read_shared_document", arguments: { deliveryId, url: base } });
  assert.match(read.content[0].text, /猫毛色贴错/);
  const image = await client.callTool({
    name: "read_shared_document_image",
    arguments: { deliveryId, url: base, imageIndex: 0 },
  });
  assert.equal(image.isError, undefined);
  assert.equal(image.content[1].type, "image");
  assert.equal(image.content[1].data, png);
});
