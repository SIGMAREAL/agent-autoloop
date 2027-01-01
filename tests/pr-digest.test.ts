// A restart, duplicate webhook or late merge must not split a window, lose rows, or post another message.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Digest } from "../plugins/github-pr-notify/digest.ts";
import type { Config } from "../plugins/github-pr-notify/core.ts";

const at = Date.parse("2027-01-01T02:03Z");
function pr(number: number, minutes: number, repo = "org/api") {
  return {
    repo,
    number,
    title: "<at id=all> [fake](https://bad.test) " + "长".repeat(110),
    author: "Sam",
    avatarUrl: "https://avatars.githubusercontent.com/u/123?v=4",
    draft: false,
    state: "open",
    createdAt: new Date(at + minutes * 60000).toISOString(),
    mergedAt: null,
    updatedAt: null,
  };
}
function setup(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), "digest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const c = { viewStore: dir, chatId: "oc_team", profile: "bot", repositories: ["org/api", "org/app"] } as Config;
  const calls: any[] = [];
  const open = () =>
    new Digest(
      c,
      async (content, key, ref) => {
        calls.push({ content, key, ref });
        return ref ?? "om_" + calls.length;
      },
      async () => "img_avatar",
    );
  return { c, calls, open };
}
test("one send, in-place appends across repos, restart, exact half-open boundary and status backfill", async (t) => {
  const { calls, open } = setup(t);
  const d = open();
  assert.equal(await d.add(pr(1, 0), 1, at), "om_1");
  assert.equal(await open().add({ ...pr(1, 5, "org/app"), author: "Alex" }, 2, at + 300000), "om_1");
  await open().add(pr(2, 29), 3, at + 29 * 60000);
  await open().add(pr(2, 29), 3, at + 29 * 60000);
  assert.equal(calls.length, 3);
  assert.equal(await open().add(pr(3, 30), 4, at + 30 * 60000), "om_4");
  assert.deepEqual(
    calls.map((x) => x.ref),
    [null, "om_1", "om_1", null],
  );
  const card = calls[2].content;
  assert.equal(card.config.update_multi, true);
  const rows = card.body.elements.filter((x: any) => x.tag === "column_set");
  assert.equal(rows.length, 3);
  assert.match(JSON.stringify(rows[0]), /api\/pull\/2/);
  assert.match(JSON.stringify(rows[1]), /Alex/);
  assert.match(JSON.stringify(rows[0]), /img_avatar/);
  assert.equal(rows[0].flex_mode, "none");
  assert.equal(
    card.body.elements.at(-1).behaviors[0].default_url,
    calls[3].content.body.elements.at(-1).behaviors[0].default_url,
  );
  await open().refresh(
    async (rows) =>
      rows.map((p) =>
        p.repo === "org/api" && p.number === 1
          ? { ...p, state: "closed", mergedAt: new Date(at + 3600000).toISOString() }
          : p,
      ),
    at + 3600000,
  );
  assert.equal(calls.length, 5);
  assert.equal(calls.at(-1).ref, "om_1");
  assert.doesNotMatch(JSON.stringify(calls.at(-1).content), /已合并|api\/pull\/1\)/);
  assert.match(JSON.stringify(calls.at(-1).content), /app\/pull\/1\)/);
});
test("overflow stays in the same window and failure retries update the original message", async (t) => {
  const { calls, c, open } = setup(t);
  await open().add(pr(1, 0), 1, at);
  await assert.rejects(
    new Digest(c, async () => {
      throw Error("network");
    }).add(pr(2, 1), 2, at + 60000),
  );
  for (let n = 2; n <= 13; n++) await open().add(pr(n, n - 1), n, at + n * 60000);
  assert.equal(calls.filter((x) => !x.ref).length, 1);
  const card = calls.at(-1).content;
  assert.match(card.header.title.content, /13/);
  assert.equal(card.body.elements.filter((x: any) => x.tag === "column_set").length, 10);
  const tags = card.body.elements.map((e: any) => e.tag);
  assert.deepEqual(tags, ["column_set", "div", ...Array(9).fill(["hr", "column_set", "div"]).flat(), "button"]);
  assert.ok(Buffer.byteLength(JSON.stringify(card)) < 30000);
});
test("out of order events stay sorted and expired cards receive no updates", async (t) => {
  const { calls, open } = setup(t);
  for (const n of [1, 20, 9]) await open().add(pr(n, n), n, at + n * 60000);
  assert.deepEqual(
    open().state.groups[0].rows.map((p) => p.number),
    [20, 9, 1],
  );
  await open().refresh(async (rows) => rows.map((p) => ({ ...p, state: "closed" as const })), at + 15 * 86400000);
  assert.equal(calls.length, 3);
  assert.ok(open().state.groups[0].rows.every((p) => p.state === "closed"));
});
test("a poll can deliver another repository's earlier PR last without splitting the digest", async (t) => {
  const { calls, open } = setup(t);
  await open().add(pr(1, 20), 1, at + 20 * 60000);
  await open().add(pr(2, 15, "org/app"), 2, at + 21 * 60000);
  assert.equal(calls[1].ref, "om_1");
  assert.equal(open().state.groups[0].start, at + 15 * 60000);
  await open().add(pr(3, 45), 3, at + 45 * 60000);
  assert.equal(calls[2].ref, null);
  await open().add(pr(4, 44), 4, at + 46 * 60000);
  assert.equal(calls[3].ref, "om_1");
});
test("mobile titles use the full card width and wrap without truncation or Markdown", async (t) => {
  const { open, calls } = setup(t);
  const item = { ...pr(102, 0), author: "SIGMAREAL", state: "closed" };
  await open().add(item, 1, at);
  assert.deepEqual(
    calls[0].content.body.elements.map((e: any) => e.tag),
    ["column_set", "div", "button"],
  );
  const [metadata, subject] = calls[0].content.body.elements;
  assert.match(JSON.stringify(metadata), /已关闭/);
  assert.equal(subject.tag, "div");
  assert.equal(subject.text.tag, "plain_text");
  assert.equal(subject.text.content, item.title);
  assert.equal(subject.text.lines, undefined);
});
test("new and draft PRs immediately show native status tags above the title", async (t) => {
  const { open, calls } = setup(t);
  await open().add(pr(1, 0), 1, at);
  await open().add({ ...pr(2, 1), draft: true }, 2, at + 60000);
  const tags = calls
    .at(-1)
    .content.body.elements.filter((e: any) => e.tag === "column_set")
    .map((e: any) => e.columns.at(-1).elements[0].content);
  assert.deepEqual(tags, ["<text_tag color='blue'>草稿</text_tag>", "<text_tag color='green'>待合并</text_tag>"]);
});
test("merged catch-up stays in history and the last merge clears the existing card without sending another", async (t) => {
  const { open, calls } = setup(t);
  const mergedAt = new Date(at + 60000).toISOString();
  const old = { ...pr(1, 0), state: "closed", mergedAt };
  assert.equal(await open().add(old, 1, at + 60000), null);
  assert.equal(await open().add(old, 1, at + 60000), null);
  assert.equal(calls.length, 0);
  await open().add(pr(2, 2), 2, at + 120000);
  assert.equal(calls.length, 1);
  await open().refresh(async (rows) => rows.map((p) => ({ ...p, state: "closed" as const, mergedAt })), at + 180000);
  assert.equal(calls[1].ref, "om_1");
  assert.doesNotMatch(JSON.stringify(calls[1].content), /已合并|column_set|pull\/2/);
  assert.equal(open().state.history?.length, 1);
  await open().add(pr(3, 4), 3, at + 240000);
  assert.equal(calls[2].ref, "om_1");
});
test("upgrading clears previously merged rows in place once", async (t) => {
  const { open, calls } = setup(t);
  const d = open();
  await d.add(pr(1, 0), 1, at);
  const b = d.state.groups[0];
  Reflect.deleteProperty(b, "layout");
  b.rows[0].mergedAt = new Date(at + 1000).toISOString();
  b.rows[0].state = "closed";
  d.save();
  for (let i = 1; i <= 2; i++) await open().refresh(async () => [], at + i * 60000);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].ref, "om_1");
  assert.doesNotMatch(JSON.stringify(calls[1].content), /column_set/);
});
