// Receipt loss, concurrent requests, or restart must not duplicate a group send.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { request } from "node:http";
import { createHash } from "node:crypto";
import { listen } from "./relay.mjs";
const hook = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=";
const config = {
  platform: "wecom",
  grants: ["send"],
  adminOrigin: "https://admin.example.org",
  destinations: { ops: hook + "a", review: hook + "b" },
  routes: { creation_started: ["ops", "review"], mail_reply_review_required: ["ops"], daily: ["ops"], weekly: ["ops"] },
};
const event = {
  id: "item-1",
  channel: "wechat_work",
  type: "creation_started",
  title: "宠物",
  message: "消息",
  url: config.adminOrigin + "/admin/path?wjt=fake",
};
const key =
  "wechat_work:" +
  createHash("sha256")
    .update("wechat_work" + String.fromCharCode(0) + config.destinations.ops)
    .digest("hex");
function fixture(t) {
  const dir = mkdtempSync("/tmp/notify-"),
    socket = join(dir, "notify.sock"),
    db = join(dir, "ledger");
  const actor = "a".repeat(64),
    realm = "b".repeat(64),
    file = join(dir, "policy");
  const creator = { platform: "feishu", route: "dm", realm, actor, conversation: actor };
  const policy = {
    owner: [realm + ":" + actor],
    jobs: { wecom: { enabled: true, creator, actions: ["notify"] } },
    routes: { dm: { platform: "feishu", realm, direct: true, allow: ["jobs", "notify"] } },
  };
  const save = () => writeFileSync(file, JSON.stringify(policy), { mode: 0o600 });
  save();
  let server;
  const start = async (send) => {
    if (server) await server.close();
    server = await listen({ ...config, authority: { file, job: "wecom" } }, socket, db, send);
  };
  const post = (body = event, ready = false) =>
    new Promise((resolve, reject) => {
      const r = request(
        {
          socketPath: socket,
          method: ready ? "GET" : "POST",
          path: ready ? "/v1/readiness" : "/v1/notifications",
          agent: false,
          headers: { "Content-Type": "application/json" },
        },
        (res) => {
          let data = "";
          res.on("data", (d) => (data += d));
          res.on("end", () => resolve([res.statusCode, JSON.parse(data)]));
        },
      );
      r.on("error", reject);
      r.end(ready ? undefined : JSON.stringify(body));
    });
  t.after(async () => {
    await server?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    post,
    start,
    socket,
    revoke: () => {
      policy.jobs.wecom.enabled = false;
      save();
    },
  };
}
test("a replay confirms one delivery per backend channel even after restart and a fresh magic link", async (t) => {
  const { post, start, socket } = fixture(t);
  const sent = [];
  const send = async (url) => {
    sent.push(url);
    return Response.json({ errcode: 0 });
  };
  await start(send);
  assert.equal(statSync(socket).mode & 511, 384);
  const results = await Promise.all([post(), post()]);
  assert.ok(results.some(([code]) => code === 200));
  await start(send);
  assert.deepEqual(await post({ ...event, url: event.url + "2" }), [
    200,
    { status: "delivered", id: event.id, channel: event.channel },
  ]);
  assert.equal((await post({ ...event, channel: "wechat_work_morph_review" }))[0], 200);
  assert.deepEqual(sent, [hook + "a", hook + "b"]);
});
test("wrong destination, unsupported event, malformed report and forged target are rejected before sending", async (t) => {
  const { post, start } = fixture(t);
  const sent = [];
  await start(async (url, o) => {
    sent.push(JSON.parse(o.body));
    return Response.json({ errcode: 0 });
  });
  const daily = {
    ...event,
    type: "daily",
    metrics: [{ label: "活跃用户", value: "12" }],
    subtitle: "摘要",
    destinationKey: key,
  };
  for (const bad of [
    { ...event, type: "unknown" },
    { ...event, target: "review" },
    { ...event, url: "https://invalid.example" },
    { ...event, channel: "wechat_work_morph_review", type: "mail_reply_review_required" },
    { ...daily, metrics: undefined },
    { ...daily, destinationKey: "wrong" },
  ])
    assert.equal((await post(bad))[0], 400);
  assert.equal(sent.length, 0);
  assert.equal((await post(daily))[0], 200);
  assert.equal(sent[0].template_card.sub_title_text, "摘要");
  assert.equal(sent[0].template_card.main_title.desc, event.message);
});
test("explicit rejection can retry, ambiguous outcome remains held without leaking payload", async (t) => {
  const { post, start } = fixture(t);
  let n = 0;
  await start(async () => {
    n++;
    if (n === 1) return Response.json({ errcode: 45009 });
    if (n === 2) return Response.json({ errcode: 0 });
    throw Error(event.url);
  });
  assert.equal((await post())[0], 502);
  assert.equal((await post())[0], 200);
  const next = { ...event, id: "other" };
  assert.deepEqual(await post(next), [409, { status: "unconfirmed" }]);
  assert.deepEqual(await post(next), [409, { status: "unconfirmed" }]);
  assert.equal(n, 3);
});

test("readiness verifies both destinations and admin origin without sending or disclosing credentials", async (t) => {
  const { post, start } = fixture(t);
  let attempts = 0;
  await start(async () => {
    attempts++;
  });
  const review = "wechat_work_morph_review";
  assert.deepEqual(await post(null, true), [
    200,
    {
      ops: key,
      review:
        review +
        ":" +
        createHash("sha256")
          .update(review + String.fromCharCode(0) + config.destinations.review)
          .digest("hex"),
      adminOrigin: config.adminOrigin,
    },
  ]);
  assert.equal(attempts, 0);
});

test("revocation blocks later sends on a running relay", async (t) => {
  const { post, start, revoke } = fixture(t);
  let n = 0;
  await start(() => {
    n++;
  });
  revoke();
  assert.notEqual((await post())[0], 200);
  assert.equal(n, 0);
});

test("a tabular notification is readable without a native table or interpreted mentions", async () => {
  const { render } = await import("../../platforms/wecom/ports.mjs");
  const { messageView } = await import("../../packages/a2ui/design.mjs");
  const card = await render(messageView("盘点", "|项目|个数|\n|---|---|\n|<样品>|3|"), undefined);
  const text = JSON.stringify(card);
  assert.match(text, /个数：3/);
  assert.doesNotMatch(text, /---|<样品>/);
});
