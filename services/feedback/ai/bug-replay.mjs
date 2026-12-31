// This entry point deliberately has no access to the live writers or repair dispatcher.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readInbox, personFor, fixes } from "./bug-inbox.mjs";
import { github } from "./bug-service.mjs";
import { cycle } from "./bug-cycle.mjs";
import { plan, digest, processBatch, systemic } from "./governance.mjs";
import { ghRequest } from "./github.mjs";
import assert from "node:assert/strict";
const [configFile, manifest, source, base, owner, dir] = process.argv.slice(2);
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const c = read(configFile),
  reviews = read(manifest),
  numbers = reviews.map((r) => r.number);
assert.ok(numbers.length && numbers.length === new Set(numbers).size);
const commits = fixes(source, base, numbers);
const rows = readInbox(c).filter((r) => numbers.includes(r.issue));
const snapshots = new Map(),
  facts = new Map();
const plans = [],
  now = Date.now();
for (const { number, analysis } of reviews) {
  const events = rows.filter((r) => r.issue === number);
  assert.equal(events.filter((e) => e.decision === "created").length, 1, "inbox origin #" + number);
  const issue = await ghRequest("GET", "repos/" + c.repo + "/issues/" + number);
  assert.ok(
    !issue.pull_request &&
      issue.number === number &&
      issue.body.includes("<!-- petwins-feedback:" + events.find((e) => e.decision === "created").id),
    "source marker #" + number,
  );
  for (const event of events) event.person = await personFor(c, event);
  snapshots.set(number, issue);
  facts.set(digest([number, issue.title, issue.body]), { analysis });
  const p = plan({ issue, events, analysis, owner, now, commit: commits.get(number) });
  plans.push({
    ...p,
    originalOwner: issue.assignees.length > 0,
    originalState: issue.state,
    comments: issue.comments,
    unconfirmed: events.filter((e) => e.kind === "unconfirmed").length,
    verifiedSenders: events.filter((e) => e.person).length,
  });
}
plans.sort((a, b) => b.score - a.score || a.number - b.number);
const done = new Set(),
  writes = [];
const io = {
  has: (k) => done.has(k),
  save: (k) => done.add(k),
  sync: (p) => writes.push(["sync", p.number]),
  notify: (p) => writes.push(["private", p.number]),
};
await processBatch(plans, io);
assert.equal(writes.length, plans.length * 2);
await processBatch(plans, io);
assert.equal(writes.length, plans.length * 2);
const infra = systemic(plans);
const operations = [],
  messages = [];
const cfg = { repo: c.repo, bugGovernance: { live: true, since: 1, owner, base } };
const api = github(cfg, async (method, path) => {
  const id = Number(path.match(/issues\/(\d+)/)?.[1]);
  if (method === "GET") return path.endsWith("/pulls") || path.endsWith("/comments") ? [] : snapshots.get(id);
  assert.equal(method, "POST");
  assert.equal(snapshots.get(id).state, "open");
  operations.push(path.split("/").at(-1));
});
const fixture = {
  c: cfg,
  api,
  events: rows.map((e) => ({ ...e, bug: true })),
  commits,
  now,
  state: { get: (k) => facts.get(k), set: (k, v) => facts.set(k, v) },
  send: (text) => messages.push(text),
  investigate: () => assert.fail("unexpected dispatch"),
};
await cycle(fixture);
assert.equal(facts.get("queue").length, plans.length);
const sizes = [operations.length, messages.length];
await cycle(fixture);
assert.deepEqual([operations.length, messages.length], sizes);
const summary = {
  simulatedApi: Object.fromEntries(
    ["comments", "assignees", "labels"].map((k) => [k, operations.filter((x) => x === k).length]),
  ),
  privateMessages: messages.length,
  issues: plans.length,
  events: rows.length,
  unconfirmed: plans.reduce((v, p) => v + p.unconfirmed, 0),
  verifiedSenders: plans.reduce((v, p) => v + p.verifiedSenders, 0),
  open: plans.filter((p) => p.originalState === "open").length,
  unassignedOpen: plans.filter((p) => !p.originalOwner && p.originalState === "open").length,
  simulated: writes.length,
  secondPass: 0,
  externalWrites: 0,
  infra: infra.length,
};
const text = [
  "# 飞书 Bug 治理回放",
  "",
  new Date(now).toISOString() + " · 只读 GitHub、飞书与本地收件箱。排期、通知和负责人均为模拟，未开发或发布历史单。",
  "",
  "从分诊清单导入人工建议和影响等级，用消息标记验证来源。重复记录没有独立发生证据时不计人数。N 只看最近 14 天，早期样本仍保留基础分。截止时间按首次反馈推算，并非历史承诺。",
  "",
  "共 " +
    summary.issues +
    " 张工单，" +
    rows.length +
    " 条决策，其中 " +
    summary.unconfirmed +
    " 条为待确认重复。首次模拟写入 " +
    writes.length +
    " 次，第二次新增 0 次。",
  "",
  "走正式调度逻辑并拦截外发，模拟 " +
    summary.simulatedApi.comments +
    " 条工单评论、" +
    summary.simulatedApi.assignees +
    " 次指派、" +
    summary.simulatedApi.labels +
    " 次补标签、" +
    messages.length +
    " 条专群消息（含通用改进）。已关闭工单不写入。再次执行无新增。",
  "",
  "| 工单 | 记录 / N | 建议负责人 | 优先级 / 分 | 当前处理 | 证据和下一步 |",
  "|---|---|---|---|---|---|",
  ...plans.map(
    (p) =>
      "| [#" +
      p.number +
      "](https://github.com/" +
      c.repo +
      "/issues/" +
      p.number +
      ") | " +
      p.events +
      " / " +
      p.n +
      " | " +
      p.owner +
      " | " +
      p.priority +
      " / " +
      p.score +
      " | " +
      p.stage +
      " | " +
      (p.commit ? "修复候选 " + p.commit + "。" : "") +
      p.analysis.next +
      " |",
  ),
  "",
  "## 可复用改进",
  "",
  ...infra.map((x) => "- " + x.issues.map((n) => "#" + n).join("、") + "　" + x.action),
  "",
  "相似现象只关联，未自动认定同一根因。没有发布渠道、修复版本和验证记录的工单不判为修复完成。",
].join("\n");
writeFileSync(join(dir, "bug-replay.md"), text + "\n");
writeFileSync(join(dir, "bug-replay.json"), JSON.stringify({ summary, plans, infra }, null, 2) + "\n");
console.log(summary);
