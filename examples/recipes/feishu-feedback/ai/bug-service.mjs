import { execFileSync } from "node:child_process";
import { z } from "zod/v4";
import { measures } from "./governance.mjs";
import { ghRequest } from "./github.mjs";
import { privateData } from "./tools.mjs";
export function canDispatch(events, since, live) {
  return live === true && events.some((e) => e.at > since && e.decision === "created" && e.bug);
}
export function assertTarget(g, app, chat) {
  if (
    !/^oc_[a-zA-Z0-9_]+$/.test(g.target) ||
    app !== g.tenantApp ||
    !g.ownerOpenId ||
    chat.owner_id !== g.ownerOpenId ||
    chat.name !== "BUG反馈" ||
    chat.external !== false ||
    chat.chat_type !== "private"
  )
    throw Error("bug_destination_mismatch");
}
export function receipt(r) {
  if (!r.ok || r.identity !== "bot" || !/^om_[\w-]+$/.test(r.data?.message_id)) throw Error("bug_send_unconfirmed");
  return r.data.message_id;
}
const safe = z
  .string()
  .max(300)
  .refine((t) => !privateData(t) && !/[\n\r@]|https?:|\/Users\/|!\[|#\d+|(?:token|password|secret)\s*=/i.test(t))
  .transform((t) => t.replaceAll(">", "＞").replaceAll("<", "＜").replaceAll("\x60", ""));
const report = z.strictObject({
  impact: z
    .number()
    .int()
    .refine((n) => [1, 3, 8].includes(n)),
  emergency: z.boolean(),
  ready: z.boolean(),
  obstacle: z.enum([...Object.keys(measures), "none"]),
  related: z.array(z.number().int().positive()).max(8),
  root: safe,
  evidence: safe,
  test: safe,
  next: safe,
  gap: safe,
});
export function outputSchema(review) {
  const schema = z.toJSONSchema(review ? z.strictObject({ verified: z.boolean() }) : report, { io: "input" });
  if (!review) schema.properties.impact.enum = [1, 3, 8];
  delete schema.$schema;
  return JSON.stringify(schema);
}
export function validateAnalysis(input, candidates) {
  const result = report.safeParse(input);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((i) => String(i.path[0] ?? "object")))];
    const code = "invalid_analysis_" + fields.join("_");
    throw Object.assign(Error(code), { code });
  }
  const a = result.data;
  a.related = a.related.filter((n) => candidates.includes(n));
  if (!a.next || !a.test || a.gap) a.ready = false;
  return a;
}
export function transport(c) {
  const g = c.bugGovernance;
  function lark(args, input) {
    return JSON.parse(
      execFileSync(c.cardNotifications.program, [...args, "--profile", g.profile, "--as", "bot"], {
        input,
        stdio: ["pipe", "pipe", "ignore"],
        encoding: "utf8",
        timeout: 20000,
      }),
    );
  }
  function check() {
    const app = lark(["whoami"]);
    const chat = lark(["im", "chats", "get", "--params", JSON.stringify({ chat_id: g.target })]);
    assertTarget(g, app.appId, chat.data);
  }
  function send(text, key) {
    check();
    return receipt(
      lark(
        [
          "im",
          "+messages-send",
          "--chat-id",
          g.target,
          "--text",
          "-",
          "--idempotency-key",
          "bug-" + key.slice(0, 44),
          "--json",
        ],
        text,
      ),
    );
  }
  return { send, check };
}
export function buildNotice(p, repo) {
  const a = p.analysis;
  return [
    "Bug #" + p.number + " · " + p.priority + " · " + p.stage,
    "负责人 " + p.owner + "　近 14 天有效样本 " + p.n + "　得分 " + p.score,
    "下次核对 " + p.check + (p.overdue ? "（已到期）" : ""),
    a.gap && "待补充 " + a.gap,
    a.root && "定位 " + a.root,
    a.evidence && "证据 " + a.evidence,
    a.related.length && "关联候选 " + a.related.map((n) => "#" + n).join("、"),
    p.commit && "主线修复候选 " + p.commit,
    p.pr && "修复 PR https://github.com/" + repo + "/pull/" + p.pr,
    p.release && "发布 " + p.release,
    "下一步 " +
      ({
        人工接手: "核对失败记录和复现条件，暂停自动开发",
        待审: "人工审查，确认合并和发布",
        待发布: "确认包含修复的版本与渠道",
        待验收: "按原场景复测并登记结果",
        已验收: "保留回归用例，观察复发",
        回归复查: "核对回报版本与修复范围",
        已关闭待核对: "核对原关闭范围与反馈版本",
      }[p.stage] || a.next),
    "验收 " + a.test,
    "https://github.com/" + repo + "/issues/" + p.number,
  ]
    .filter(Boolean)
    .join("\n");
}
export function github(c, request = ghRequest) {
  const prefix = "repos/" + c.repo + "/";
  const get = (path, data) => request("GET", prefix + path, data);
  async function assign(p) {
    const path = "issues/" + p.number;
    const issue = await get(path);
    if (issue.pull_request || issue.number !== p.number) throw Error("issue_mismatch");
    if (issue.state !== "open") return;
    if (!issue.assignees.length)
      await request("POST", prefix + path + "/assignees", { assignees: [c.bugGovernance.owner] });
    if (!issue.labels.some((l) => l.name === "bug"))
      await request("POST", prefix + path + "/labels", { labels: ["bug"] });
    return { issue, path };
  }
  async function sync(p, id) {
    const result = await assign(p);
    if (!result) return;
    const { issue, path } = result;
    const marker = "<!-- bug-review:" + id + " -->";
    const comments = await get(path + "/comments", {
      per_page: 100,
      page: Math.max(1, Math.ceil(issue.comments / 100)),
    });
    if (!comments.some((x) => x.body?.includes(marker)))
      await request("POST", prefix + path + "/comments", { body: buildNotice(p, c.repo) + "\n\n" + marker });
  }
  async function candidates(issue) {
    const term =
      issue.title.match(/^bug\(([\w./ -]+)\)/i)?.[1] || issue.title.slice(0, 50).replace(/[^\p{L}\d ]/gu, " ");
    const result = await request("GET", "search/issues", {
      q: "repo:" + c.repo + " is:issue in:title " + term,
      per_page: 20,
    });
    return result.items
      .filter((i) => i.number !== issue.number)
      .map(({ number, title, state }) => ({ number, title, state }));
  }
  return { get, sync, assign, candidates };
}
