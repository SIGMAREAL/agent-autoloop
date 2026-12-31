import { DatabaseSync } from "node:sqlite";
import { cardLayout } from "../../../packages/a2ui/design.mjs";
import { hash } from "../../../platforms/core/rbac.mjs";
export const day = (t) => new Date(t + 8 * 3600000).toISOString().slice(0, 10);
const checks = {
  failed: ["请求失败", "工具", "重放失败请求，确保结果可核实，失败时保留恢复方式"],
  slow: ["等待超过 60 秒", "工具", "对比相同查询耗时，减少串行调用"],
  correction: ["用户纠正", "技能", "先核实统计范围，再给结论"],
  repeat: ["同一人重复询问", "页面", "检查能否提供可复用的实时页面"],
  unclear: ["反馈看不懂", "技能", "用一句话回答，再用具体例子解释"],
  capability: ["可能误判能力", "工具", "用当前账号实际获准的工具核对后再回答"],
};
const repo = "petwins-org/agent-autoloop";
export function store(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS evidence(day TEXT,kind TEXT,ref TEXT,elapsed INTEGER,PRIMARY KEY(day,kind,ref));
 CREATE TABLE IF NOT EXISTS cases(kind TEXT PRIMARY KEY,classification TEXT,ref TEXT,issue INTEGER,state TEXT,changed TEXT);
 CREATE TABLE IF NOT EXISTS daily(day TEXT PRIMARY KEY,total INTEGER,counts TEXT,reported TEXT);`);
  return db;
}
export function signals(records) {
  const out = Object.fromEntries(Object.keys(checks).map((k) => [k, []]));
  const previous = new Map();
  for (const r of records) {
    const add = (k) => out[k].push({ ref: hash(r.id), elapsed: r.elapsed });
    if (r.failed || r.tools.some((t) => t.result === "failed")) add("failed");
    if (r.elapsed > 60000 || r.tools.some((t) => t.elapsed > 60000)) add("slow");
    if (/说错|搞错|要的是|我说的是|不对|纠正|应该是|重新查/.test(r.text)) add("correction");
    if (/看不懂|没懂|什么意思|太复杂|说人话|不明白/.test(r.text)) add("unclear");
    if (/明明可以|为什么不能|没权限吗|之前可以|没有这个能力|不是有.*工具/.test(r.text)) add("capability");
    const q = r.text.replace(/[\s，。？！?!]/gu, "");
    if (r.actor && q) {
      if (previous.get(r.actor) === q || /再问一次|刚才问|怎么还没回/.test(q)) add("repeat");
      previous.set(r.actor, q);
    }
  }
  return out;
}
export function record(db, date, records) {
  const stats = signals(records);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM evidence WHERE day=? OR day<date(?,'-29 days')").run(date, date);
    db.prepare("DELETE FROM daily WHERE day<date(?,'-29 days')").run(date);
    db.prepare(
      "UPDATE cases SET ref=NULL WHERE NOT EXISTS(SELECT 1 FROM evidence WHERE evidence.ref=cases.ref) AND changed<date(?,'-29 days')",
    ).run(date);
    for (const [k, items] of Object.entries(stats))
      for (const item of items)
        db.prepare("INSERT OR IGNORE INTO evidence VALUES(?,?,?,?)").run(date, k, item.ref, item.elapsed);
    db.prepare(
      "INSERT INTO daily(day,total,counts) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET counts=excluded.counts,total=excluded.total",
    ).run(
      date,
      records.length,
      JSON.stringify(Object.fromEntries(Object.entries(stats).map(([k, items]) => [k, items.length]))),
    );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return stats;
}
export function confirm(db, kind, ref, classification) {
  if (
    !Object.hasOwn(checks, kind) ||
    !["preference", "problem"].includes(classification) ||
    !db.prepare("SELECT 1 FROM evidence WHERE kind=? AND ref=?").get(kind, ref)
  )
    throw Error("unknown_evidence");
  db.prepare(
    "INSERT INTO cases(kind,classification,ref,state,changed) VALUES(?,?,?,'new',?) ON CONFLICT(kind) DO UPDATE SET classification=excluded.classification,ref=excluded.ref",
  ).run(kind, classification, ref, day(Date.now()));
}
export async function follow(db, api) {
  for (const row of db.prepare("SELECT * FROM cases WHERE classification='problem'").all()) {
    const [label, type, example] = checks[row.kind];
    const marker = "assistant-regression-" + row.kind;
    let issue;
    if (row.issue) issue = await api("GET", "repos/" + repo + "/issues/" + row.issue);
    else {
      const matches = await api("GET", "search/issues", { q: "repo:" + repo + ' is:issue in:body "' + marker + '"' });
      if (matches.incomplete_results || !Array.isArray(matches.items)) throw Error("issue_search_incomplete");
      issue = matches.items[0];
      if (!issue) {
        if (
          matches.total_count !== 0 ||
          !db.prepare("UPDATE cases SET state='pending' WHERE kind=? AND state='new'").run(row.kind).changes
        )
          continue;
        issue = await api("POST", "repos/" + repo + "/issues", {
          title: "助手回归 · " + label,
          body:
            "人工确认的问题。建议改进" +
            type +
            "。\n\n脱敏回归场景\n\n" +
            example +
            "。对照变更前后的同类请求验证，记录未解决项。\n\n<!-- " +
            marker +
            " -->",
        });
      }
    }
    if (!Number.isSafeInteger(issue?.number)) throw Error("missing_issue");
    db.prepare("UPDATE cases SET issue=?,state=? WHERE kind=?").run(issue.number, issue.state, row.kind);
  }
}
export function comparison(db, kind, change) {
  const groups = [
    [0, 0],
    [0, 0],
  ];
  for (const row of db.prepare("SELECT * FROM daily WHERE day<>?").all(change)) {
    const g = groups[Number(row.day > change)];
    g[0] += JSON.parse(row.counts)[kind] || 0;
    g[1] += row.total;
  }
  return groups.map(([n, total]) => (total ? n + "/" + total : "待观察")).join(" → ");
}
export function report(date, stats, cases, total = 0) {
  const c = cardLayout("operations", date + " · 助手复盘");
  c.children.push(
    c.text(
      "summary",
      "共 " + total + " 条请求，失败 " + stats.failed.length + " 条，超过 60 秒 " + stats.slow.length + " 条。",
    ),
  );
  for (const [kind, [label, type, example]] of Object.entries(checks)) {
    if (!stats[kind].length) continue;
    const level = ["failed", "slow"].includes(kind) ? "已记录" : "待核实";
    c.children.push(
      c.text(kind, level + " · " + label + " " + stats[kind].length + " 条\n" + type + "建议 · " + example),
    );
  }
  if (!Object.values(stats).some((s) => s.length)) c.children.push(c.text("empty", "未发现符合条件的异常或追问信号。"));
  for (const row of cases) {
    const label = row.classification === "preference" ? "已确认偏好" : "已确认问题";
    c.children.push(
      c.text(
        "case_" + row.kind,
        label +
          " · " +
          checks[row.kind][0] +
          (row.issue ? " #" + row.issue + (row.state === "closed" ? " 已关闭" : " 待解决") : "") +
          " · 变更前后 " +
          (row.comparison || "待验证"),
      ),
    );
  }
  c.children.push(
    c.text(
      "privacy",
      "北京时间自然日。同一条可命中多项。仅保留 30 天脱敏依据，推测不会自动建单或修改规则。",
      "caption",
    ),
  );
  return c.view();
}
