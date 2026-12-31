// Keep both webhook scopes separate, preserve native report links, and reject uncertain acknowledgments.
import { test } from "node:test";
import assert from "node:assert/strict";
test("two notification subscriptions, independent delivery and authenticated destination", async () => {
  const { deliver } = await import("../services/notifications/index.mjs");
  const hooks = ["a", "b"].map((k) => "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=" + k);
  const config = {
    platform: "wecom",
    grants: ["send"],
    destinations: { ops: hooks[0], review: hooks[1] },
    routes: {
      creation_started: ["ops", "review"],
      mail_reply_review_required: ["ops"],
      daily: ["ops"],
      weekly: ["ops"],
    },
    adminOrigin: "https://admin.example.org",
  };
  const event = {
    type: "creation_started",
    title: "新宠物",
    message: "hello",
    url: "https://admin.example.org/handle?wjt=fixture",
  };
  const sent: any[] = [];
  const send = async (url: string, opts: any) => {
    sent.push([url, JSON.parse(opts.body)]);
    return Response.json({ errcode: 0 });
  };
  for (const id of ["ops", "review"]) await deliver(config, event, id, send);
  assert.deepEqual(
    sent.map((s) => s[0]),
    hooks,
  );
  assert.match(sent[0][1].markdown.content, /wjt=fixture/);
  for (const type of ["daily", "weekly", "mail_reply_review_required"])
    await assert.rejects(deliver(config, { ...event, type }, "review", send));
  await assert.rejects(deliver(config, { ...event, url: "https://admin.example.org.evil/x" }, "ops", send));
  await assert.rejects(deliver({ ...config, grants: [] }, event, "ops", send));
  for (const target of ["https://example.com/cgi-bin/webhook/send?key=a", hooks[0] + "&key=b"])
    await assert.rejects(deliver({ ...config, destinations: { ops: target } }, event, "ops", send));
  for (const type of ["daily", "weekly"]) {
    await assert.rejects(deliver(config, { ...event, type }, "ops", send));
    await assert.rejects(
      deliver(config, { ...event, type, url: undefined, metrics: [{ label: "A", value: 1 }] }, "ops", send),
    );
  }
  assert.equal(sent.length, 2);
  await deliver(
    config,
    {
      ...event,
      type: "daily",
      metrics: [
        { label: "活跃", value: "123" },
        { label: "D1", value: "12%" },
      ],
    },
    "ops",
    send,
  );
  assert.equal(sent[2][1].template_card.emphasis_content.title, "123");
  assert.equal(sent[2][1].template_card.card_action.url, event.url);
  for (const response of [{}, { errcode: 400 }])
    await assert.rejects(deliver(config, event, "ops", async () => Response.json(response)));
});
