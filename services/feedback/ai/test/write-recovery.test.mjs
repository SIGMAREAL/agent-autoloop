// Prevent discarded GitHub errors, permanent locks after explicit rejection, duplicate unknown writes,
// unaudited recovery, and successful actions being hidden by an endlessly retried partial batch.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Inbox } from "../intake.mjs";
import { FeedbackTools, ghRequest } from "../tools.mjs";
import { verifyDecisions, partialReceipt } from "../completion.mjs";
import { createMediaIssue } from "../media.mjs";

const id = "a".repeat(64),
  conversation = "b".repeat(64);
function fixture(t, request) {
  const dir = mkdtempSync(join(tmpdir(), "issue-write-recovery-"));
  const inbox = new Inbox(dir, [conversation]);
  inbox.accept({
    schema: "petwins.feishu.message.v1",
    deliveryId: id,
    source: { conversationId: conversation, createdAt: String(Date.now() - 600000) },
    message: { type: "text", text: "逐项处理反馈", content: {} },
    attachments: [],
  });
  t.after(() => {
    inbox.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, inbox, tools: new FeedbackTools(inbox, { repo: "example/app", multiIssue: true, github: request }) };
}
const draft = { deliveryId: id, title: "颜色偏差", body: "已确认的颜色反馈。" };

test("GitHub rejection retains HTTP/request details and redacts credentials", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "github-errors-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const program = join(dir, "gh");
  writeFileSync(
    program,
    `#!/usr/bin/env node\nprocess.stdout.write('HTTP/2.0 422 Unprocessable Entity\\nX-GitHub-Request-Id: request-123\\n\\n'+JSON.stringify({message:'Validation Failed'}));process.stderr.write('gh: Validation Failed; Bearer ghp_1234567890abcdefghijklmnop');process.exitCode=1;`,
    { mode: 0o700 },
  );
  await assert.rejects(ghRequest("POST", "repos/example/app/issues", {}, { program }), (e) => {
    assert.equal(e.outcome, "rejected");
    assert.equal(e.diagnostics.httpStatus, 422);
    assert.equal(e.diagnostics.requestId, "request-123");
    assert.match(e.diagnostics.message, /Validation Failed/);
    assert.ok(!JSON.stringify(e.diagnostics).includes("ghp_1234567890"));
    return true;
  });
});

test("an explicit rejected write is durable and can be retried with the original marker", async (t) => {
  let posts = 0;
  const f = fixture(t, async (method, path) => {
    if (method === "POST") {
      posts++;
      if (posts === 1)
        throw Object.assign(Error("github_request_failed"), {
          outcome: "rejected",
          diagnostics: { httpStatus: 403, message: "permission denied" },
        });
      return { number: 501 };
    }
    return path === "search/issues" ? { items: [] } : [];
  });
  await f.tools.findIssues({ deliveryId: id, query: "颜色" });
  await assert.rejects(f.tools.createIssue(draft), /issue_write_rejected/);
  assert.equal(f.inbox.get(id).creationState, null);
  assert.equal(f.inbox.get(id).writeFailure.diagnostics.httpStatus, 403);
  assert.deepEqual(f.inbox.issueDraft(id), { title: draft.title, body: draft.body, attachments: [] });
  assert.equal((await f.tools.createIssue(draft)).issueNumber, 501);
  assert.equal(posts, 2);
});

test("unknown writes stay held and recovery restores a matching receipt without a second POST", async (t) => {
  let posts = 0,
    landed = false;
  const f = fixture(t, async (method, path) => {
    if (method === "POST") {
      posts++;
      throw Error("connection lost");
    }
    if (path === "search/issues") return { items: [] };
    return landed ? [{ number: 502, body: `<!-- petwins-feedback:${id} -->` }] : [];
  });
  await f.tools.findIssues({ deliveryId: id, query: "颜色" });
  await assert.rejects(f.tools.createIssue(draft), /issue_write_uncertain/);
  await assert.rejects(f.tools.createIssue(draft), /issue_write_uncertain/);
  landed = true;
  const result = await f.tools.recoverIssue({
    deliveryId: id,
    reason: "operator checked original request",
    retryAbsent: true,
  });
  assert.equal(result.issueNumber, 502);
  assert.equal(posts, 1);
});

test("legacy uncertain recovery requires operator confirmation and a complete absence check", async (t) => {
  const f = fixture(t, async () => []);
  f.inbox.searched(id);
  f.inbox.claimCreate(id);
  f.inbox.uncertain(id);
  await assert.rejects(
    f.tools.recoverIssue({ deliveryId: id, reason: "check" }),
    /operator_retry_confirmation_required/,
  );
  const result = await f.tools.recoverIssue({
    deliveryId: id,
    reason: "user requested fix and recovery",
    retryAbsent: true,
  });
  assert.equal(result.retryAuthorized, true);
  assert.equal(f.inbox.get(id).creationState, null);
  assert.equal(f.inbox.db.prepare("SELECT COUNT(*) AS n FROM issue_write_recoveries").get().n, 1);
  assert.equal(f.inbox.get(id).searched, true);
});

test("an incomplete or failed readback never releases an uncertain claim", async (t) => {
  const f = fixture(t, async () =>
    Array.from({ length: 100 }, (_, i) => ({ number: i + 1, created_at: new Date().toISOString(), body: "other" })),
  );
  f.inbox.searched(id);
  f.inbox.claimCreate(id);
  f.inbox.uncertain(id);
  await assert.rejects(
    f.tools.recoverIssue({ deliveryId: id, reason: "check", retryAbsent: true }),
    /issue_readback_incomplete/,
  );
  assert.equal(f.inbox.get(id).creationState, "uncertain");
});

test("a batch with a recorded blocker yields a partial receipt without hiding unfinished decisions", async (t) => {
  const f = fixture(t, async (method, path) => {
    if (method === "POST") throw Error("connection lost");
    return path === "search/issues" ? { items: [] } : [];
  });
  f.inbox.planActions(id, [
    { key: "done", description: "已完成事项" },
    { key: "color", description: "颜色问题" },
  ]);
  f.inbox.decide(id, "duplicate", "已核实", 446, "done");
  await f.tools.findIssues({ deliveryId: id, actionKey: "color", query: "颜色" });
  await assert.rejects(f.tools.createIssue({ ...draft, actionKey: "color" }), /issue_write_uncertain/);
  const context = join(f.dir, "context.json");
  writeFileSync(
    context,
    JSON.stringify({ events: [{ type: "feishu.feedback", detail: JSON.stringify({ deliveryId: id }) }] }),
  );
  const config = { stateDir: f.dir, contextRoot: f.dir, repo: "example/app", multiIssue: true };
  const result = verifyDecisions(config, context);
  assert.equal(result.partialResults.length, 1);
  assert.equal(result.partialResults[0].completed.length, 1);
  assert.equal(result.partialResults[0].blocked[0].actionKey, "color");
  assert.equal(f.inbox.get(id).decision, null, "partial work must not claim all business decisions completed");
  const fake = join(f.dir, "codex"),
    cfg = join(f.dir, "config.json");
  writeFileSync(
    fake,
    "#!/usr/bin/env node\nconsole.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'其他问题回答\\n```agent-autoloop\\n'+JSON.stringify({notice:[{title:'其他回答',text:'保留这个独立问题的答案',key:'other-answer',fyi:true}]})+'\\n```'}}));console.log(JSON.stringify({type:'turn.completed',usage:{}}));",
    {
      mode: 0o700,
    },
  );
  writeFileSync(cfg, JSON.stringify({ ...config, codexProgram: fake, model: "example", effort: "high" }), {
    mode: 0o600,
  });
  const output = execFileSync(
    process.execPath,
    [new URL("../codex-wrapper.mjs", import.meta.url).pathname, "exec", "--json", "task"],
    { env: { ...process.env, PETWINS_FEEDBACK_AI_CONFIG: cfg, AGENT_AUTOLOOP_CONTEXT: context }, encoding: "utf8" },
  );
  assert.match(output, /部分完成/);
  assert.match(output, /颜色问题/);
  assert.match(output, /446/);
  assert.ok(!output.includes('"type":"turn.failed"'));
  const final = JSON.parse(output.trim().split("\n").at(-1)).item.text;
  assert.match(final, /other-answer/);
  assert.match(final, /保留这个独立问题的答案/);
});

test("HTTP 5xx and a failed recovery read keep unknown writes locked", async (t) => {
  const f = fixture(t, async (method, path) => {
    if (method === "POST")
      throw Object.assign(Error("github_request_failed"), {
        outcome: "uncertain",
        diagnostics: { httpStatus: 503, message: "Service Unavailable" },
      });
    if (path === "search/issues") return { items: [] };
    throw Error("readback connection lost");
  });
  await f.tools.findIssues({ deliveryId: id, query: "颜色" });
  await assert.rejects(f.tools.createIssue(draft), /issue_write_uncertain/);
  assert.equal(f.inbox.get(id).writeFailure.diagnostics.httpStatus, 503);
  await assert.rejects(
    f.tools.recoverIssue({ deliveryId: id, retryAbsent: true, reason: "operator checks" }),
    /readback connection lost/,
  );
  assert.equal(f.inbox.get(id).creationState, "uncertain");
});

test("partial receipts preserve another answer containing a Markdown code fence", () => {
  const notice = { title: "其他回答", text: "示例：\n```sh\necho hello\n```", key: "other-answer", fyi: true };
  const original = "答复\n```agent-autoloop\n" + JSON.stringify({ notice: [notice] }) + "\n```";
  const result = partialReceipt(
    { repo: "example/app" },
    [
      {
        deliveryId: id,
        completed: [],
        blocked: [{ description: "颜色问题", outcome: "uncertain", diagnostics: { message: "connection lost" } }],
      },
    ],
    original,
  );
  assert.match(result, /other-answer/);
  assert.match(result, /echo hello/);
});

test("recovered media writes retain original attachment references instead of becoming text-only Issues", async (t) => {
  let mediaWrites = 0,
    plainWrites = 0;
  const f = fixture(t, async (method, path) => {
    if (method === "POST") {
      plainWrites++;
      return { number: 504 };
    }
    return path === "search/issues" ? { items: [] } : [];
  });
  const another = "c".repeat(64);
  f.inbox.accept({
    schema: "petwins.feishu.message.v1",
    deliveryId: another,
    source: { conversationId: conversation, createdAt: String(Date.now() - 600000) },
    message: { type: "image", text: "截图反馈", content: {} },
    attachments: [
      {
        status: "available",
        base64: Buffer.from("stored image").toString("base64"),
        mimeType: "image/png",
        name: "evidence.png",
      },
    ],
  });
  const tools = new FeedbackTools(f.inbox, {
    repo: "example/app",
    github: f.tools.github,
    media: { ghProgram: "/test/gh" },
    mediaCreate: async ({ files }) => {
      mediaWrites++;
      assert.equal(files.length, 1);
      if (mediaWrites === 1) throw Error("upload connection lost");
      return { number: 504, attachmentsComplete: true };
    },
  });
  await tools.findIssues({ deliveryId: another, query: "截图" });
  const original = { ...draft, deliveryId: another, attachments: [{ deliveryId: another, index: 0 }] };
  await assert.rejects(tools.createIssue(original), /issue_write_uncertain/);
  const saved = f.inbox.issueDraft(another);
  await tools.recoverIssue({ deliveryId: another, retryAbsent: true, reason: "operator verified absence" });
  await tools.createIssue({ ...saved, deliveryId: another });
  assert.equal(mediaWrites, 2);
  assert.equal(plainWrites, 0);
});

test("media creation retains CLI errors while keeping a possible partial write uncertain", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "media-write-diagnostic-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const program = join(dir, "gh");
  writeFileSync(
    program,
    "#!/usr/bin/env node\nprocess.stderr.write('HTTP 503: upload connection interrupted');process.exitCode=1;",
    { mode: 0o700 },
  );
  await assert.rejects(
    createMediaIssue(
      {
        repo: "example/app",
        title: "反馈",
        body: "问题描述",
        files: [{ mimeType: "image/png", bytes: Buffer.from("stored image") }],
      },
      { ghProgram: program },
    ),
    (e) => {
      assert.equal(e.outcome, "uncertain");
      assert.match(e.diagnostics.message, /upload connection interrupted/);
      return true;
    },
  );
});
