import { deliveryProof } from "./review-proof.mjs";
import { comment } from "./review-comment.mjs";
import { reasons } from "./review-vocabulary.mjs";
import { DatabaseSync } from "node:sqlite";
import { cardLayout } from "../../../packages/a2ui/design.mjs";
import { hash } from "../../../platforms/core/rbac.mjs";
export const day = (t) => new Date(t + 8 * 3600000).toISOString().slice(0, 10);
export const checks = {
  dissatisfaction: ["用户表达不满", "技能", "核对前后要求和未满足的部分"],
  inconsistent: ["回复前后不一致", "技能", "按相同的口径重新核对结果"],
  failed: ["请求失败", "工具", "重放失败请求，确保结果可核实，失败时保留恢复方式"],
  slow: ["等待超过 60 秒", "工具", "对比相同查询耗时，减少串行调用"],
  correction: ["用户纠正", "技能", "先核实统计范围，再给结论"],
  repeat: ["同一人重复询问", "页面", "检查能否提供可复用的实时页面"],
  unclear: ["反馈看不懂", "技能", "用一句话回答，再用具体例子解释"],
  capability: ["可能误判能力", "工具", "用当前账号实际获准的工具核对后再回答"],
};
import { scenarios } from "./quality.mjs";
export { scenarios };
export const repo = "petwins-org/agent-autoloop";
export function store(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
 CREATE TABLE IF NOT EXISTS review_stream(k TEXT PRIMARY KEY,ref TEXT,scope TEXT,actor TEXT,at INTEGER,event TEXT,data TEXT);
 CREATE INDEX IF NOT EXISTS review_ref ON review_stream(ref);
 CREATE TABLE IF NOT EXISTS review_decisions(ref TEXT PRIMARY KEY,revision INTEGER,at INTEGER,retry INTEGER,answer TEXT);
 CREATE TABLE IF NOT EXISTS review_hits(id TEXT,ref TEXT,actor TEXT,at INTEGER,elapsed INTEGER,platform TEXT,PRIMARY KEY(id,ref));
 CREATE TABLE IF NOT EXISTS review_related(id TEXT PRIMARY KEY,issue INTEGER,comment INTEGER);
 CREATE TABLE IF NOT EXISTS review_sync(id TEXT PRIMARY KEY,reason TEXT,lease INTEGER DEFAULT 0,digest TEXT);

 CREATE TABLE IF NOT EXISTS evidence(day TEXT,kind TEXT,ref TEXT,elapsed INTEGER,PRIMARY KEY(day,kind,ref));
 CREATE TABLE IF NOT EXISTS cases(id TEXT PRIMARY KEY,kind TEXT,scenario TEXT,classification TEXT,ref TEXT,issue INTEGER,state TEXT,changed TEXT);
 CREATE TABLE IF NOT EXISTS daily(day TEXT PRIMARY KEY,total INTEGER,counts TEXT,reported TEXT);`);
  return db;
}
export function signals(records) {
  const out = Object.fromEntries(Object.keys(checks).map((k) => [k, []]));
  const previous = new Map();
  for (const r of records) {
    const add = (k) => out[k].push({ ref: hash(r.id), elapsed: r.elapsed });
    if (/垃圾|烂|傻逼|不满|失望|离谱|太差|又错|烦死|骂/.test(r.text || "")) add("dissatisfaction");
    if (/前后|矛盾|刚才还说|和之前.*不一样/.test(r.text || "")) add("inconsistent");
    if (r.failed || r.tools.some((t) => t.result === "failed")) add("failed");
    if (r.elapsed > 60000 || r.tools.some((t) => t.elapsed > 60000)) add("slow");
    if (/说错|搞错|要的是|我说的是|不对|纠正|应该是|重新查/.test(r.text)) add("correction");
    if (/看不懂|没懂|什么意思|太复杂|说人话|不明白/.test(r.text)) add("unclear");
    if (
      r.sent?.some((s) => /没法|不能|无法|不支持|没权限/.test(s.text)) ||
      r.tools.some((t) => t.result === "denied") ||
      /明明可以|为什么不能|没权限吗|之前可以|没有这个能力|不是有.*工具/.test(r.text)
    )
      add("capability");
    const q = (r.text || "").replace(/[\s，。？！?!]/gu, "");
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
    for (const [k, items] of Object.entries(stats))
      for (const item of items)
        db.prepare("INSERT OR IGNORE INTO evidence VALUES(?,?,?,?)").run(date, k, item.ref, item.elapsed);
    db.prepare(
      "INSERT OR IGNORE INTO evidence SELECT ?,c.kind,h.ref,h.elapsed FROM review_hits h JOIN cases c ON c.id=h.id WHERE date(h.at/1000,'unixepoch','+8 hours')=?",
    ).run(date, date);
    db.exec(
      "UPDATE cases SET ref=NULL WHERE NOT EXISTS(SELECT 1 FROM evidence WHERE evidence.ref=cases.ref AND evidence.kind=cases.kind)",
    );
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
export function confirm(db, kind, ref, classification, scenario = "reply", reason = "") {
  if (
    !Object.hasOwn(checks, kind) ||
    !Object.hasOwn(scenarios, scenario) ||
    !["preference", "problem"].includes(classification) ||
    !db.prepare("SELECT 1 FROM evidence WHERE kind=? AND ref=?").get(kind, ref)
  )
    throw Error("unknown_evidence");
  if (reason && !Object.hasOwn(reasons, reason)) throw Error("invalid_reason");
  const id = hash(
    [kind, classification, scenario, ...scenarios[scenario], ...(reason ? [reason] : [])].join("\0"),
  ).slice(0, 24);
  db.prepare(
    "INSERT INTO cases(id,kind,scenario,classification,ref,state) VALUES(?,?,?,?,?,'new') ON CONFLICT(id) DO UPDATE SET ref=excluded.ref",
  ).run(id, kind, scenario, classification, ref);
  db.prepare("INSERT OR IGNORE INTO review_sync(id,reason) VALUES(?,?)").run(id, reason);
  return id;
}
export async function follow(db, api, { dirtyOnly = false } = {}) {
  for (const row of db
    .prepare(
      "SELECT c.*,s.reason,s.digest FROM cases c LEFT JOIN review_sync s ON c.id=s.id WHERE classification='problem'",
    )
    .all()) {
    db.prepare("INSERT OR IGNORE INTO review_sync(id) VALUES(?)").run(row.id);
    const hits = db
      .prepare(
        "SELECT count(*) n,count(DISTINCT actor) people,count(actor) known,max(elapsed) duration FROM review_hits WHERE id=?",
      )
      .get(row.id);
    if (
      row.reason &&
      ((!hits.n && !row.issue) ||
        db
          .prepare(
            "SELECT 1 FROM review_hits h JOIN review_stream s ON s.ref=h.ref JOIN review_decisions d ON h.ref=d.ref WHERE h.id=? AND s.rowid>d.revision LIMIT 1",
          )
          .get(row.id))
    )
      continue;
    const proof = row.reason === "wrong_scope" ? deliveryProof(db, row.id) : undefined;
    const timings = db
      .prepare(
        `SELECT h.elapsed initial,
        max(h.elapsed,coalesce(max(t.at) FILTER (WHERE t.event='send')-h.at,0)) elapsed,
        min(t.at) FILTER (WHERE t.event='tool')-h.at delay
        FROM review_hits h LEFT JOIN review_stream t ON t.ref=h.ref
        WHERE h.id=? GROUP BY h.ref ORDER BY h.at DESC,h.ref LIMIT 3`,
      )
      .all(row.id);
    const updated = proof || timings.some((t) => t.elapsed !== t.initial);
    const digest = hash(JSON.stringify(updated ? { hits, proof, timings } : hits));
    if (dirtyOnly && row.issue && row.digest === digest) continue;
    const lease = Date.now() + 600000;
    if (!db.prepare("UPDATE review_sync SET lease=? WHERE id=? AND lease<?").run(lease, row.id, Date.now()).changes)
      continue;
    try {
      const current = db.prepare("SELECT issue,state FROM cases WHERE id=?").get(row.id);
      Object.assign(row, current);
      const automated = !!row.reason;

      const [label, type, example] = checks[row.kind];
      const marker = "assistant-regression-" + row.id;
      const [sample, expected] = scenarios[row.scenario];
      const start = "<!-- " + marker + " -->",
        end = "<!-- /" + marker + " -->";
      const [actual, fix] = automated ? reasons[row.reason] : [label, example];
      const stats =
        "近 30 天已确认 " +
        hits.n +
        " 次，" +
        (hits.known === hits.n
          ? "涉及 " + hits.people + " 人"
          : "可区分 " + hits.people + " 人，部分记录没有身份信息") +
        "。";
      const samples = timings
        .map(
          (t) =>
            "总耗时 " +
            (t.elapsed / 1000).toFixed(1) +
            " 秒" +
            (t.delay >= 0 && t.delay !== null && t.delay <= t.elapsed
              ? "，首次调用工具前 " + (t.delay / 1000).toFixed(1) + " 秒"
              : ""),
        )
        .join("；");
      const details = [
        start,
        "### 助手回归 · " + (proof ? "回复超出要求" : label),
        proof ? "- 脱敏需求　" + proof.request : "- 脱敏需求示例　" + sample,
        "- 实际表现　" + (proof?.actual ?? actual),
        "- 预期　" + (row.reason === "timeout" ? "60 秒内给出结果或说明进度。" : "") + (proof?.expected ?? expected),
        "- 证据　" + stats + (proof?.evidence ?? "") + (samples ? samples + "。" : "当前没有仍符合判据的记录。"),
        "- 验证方式　在隔离环境重放上述同类请求，核对结果、授权范围和投递回执。",
        "- 修复建议　" + (proof?.fix ?? fix) + "。",
        "根因尚未核实。原始记录仅保留在私有环境。",
        end,
      ].join("\n");
      let issue,
        created = false;
      const related = db.prepare("SELECT * FROM review_related WHERE id=?").get(row.id);
      if (related && automated && (hits.n || related.comment > 0)) {
        issue = await comment(db, api, "repos/" + repo + "/issues", row, related, start, end, details);
      } else if (row.issue) issue = await api("GET", "repos/" + repo + "/issues/" + row.issue);
      else {
        const matches = await api("GET", "search/issues", { q: "repo:" + repo + ' is:issue in:body "' + marker + '"' });
        if (matches.incomplete_results || !Array.isArray(matches.items)) throw Error("issue_search_incomplete");
        issue = matches.items.find((i) => i.body?.includes("<!-- " + marker + " -->"));
        if (!issue) {
          if (row.state === "pending") {
            const recent = await api("GET", "repos/" + repo + "/issues", { state: "all", per_page: "100" });
            if (Array.isArray(recent)) issue = recent.find((i) => !i.pull_request && i.body?.includes(start));
            if (!issue) continue;
          }
        }
        if (!issue) {
          if (automated && !hits.n) continue;

          if (
            matches.total_count !== 0 ||
            !db.prepare("UPDATE cases SET state='pending' WHERE id=? AND state='new'").run(row.id).changes
          )
            continue;
          try {
            issue = await api("POST", "repos/" + repo + "/issues", {
              title: automated
                ? "助手回归 · " + actual + " · " + (row.scenario === "invitations" ? "邀请码" : row.scenario)
                : "助手回归 · " + label + " · " + row.scenario,
              body: automated
                ? details
                : "人工确认的问题。建议改进" +
                  type +
                  "。\n\n脱敏回归场景\n\n" +
                  sample +
                  "。预期" +
                  expected +
                  "。" +
                  example +
                  "。对照变更前后的同类请求验证，记录未解决项。\n\n<!-- " +
                  marker +
                  " -->",
            });
            created = true;
          } catch (err) {
            if (err.outcome === "rejected")
              db.prepare("UPDATE cases SET state='new' WHERE id=? AND state='pending'").run(row.id);
            throw err;
          }
        }
      }
      if (!Number.isSafeInteger(issue?.number)) throw Error("missing_issue");
      if (!related && automated && !created && row.digest !== digest) {
        const me = await api("GET", "user");
        if (!Number.isSafeInteger(me?.id) || me.id !== issue.user?.id) throw Error("unowned_issue");
        const body = issue.body || "",
          from = body.indexOf(start),
          to = body.indexOf(end, from);
        if (from < 0 || to < 0 || issue.pull_request) throw Error("review_marker_missing");
        const next = body.slice(0, from) + details + body.slice(to + end.length);
        if (body !== next) await api("PATCH", "repos/" + repo + "/issues/" + issue.number, { body: next });
      }
      db.prepare("UPDATE cases SET issue=?,state=?,changed=coalesce(changed,?) WHERE id=?").run(
        issue.number,
        issue.state,
        issue.closed_at ? day(Date.parse(issue.closed_at)) : null,
        row.id,
      );
      db.prepare("UPDATE review_sync SET digest=? WHERE id=?").run(digest, row.id);
    } finally {
      db.prepare("UPDATE review_sync SET lease=0 WHERE id=? AND lease=?").run(row.id, lease);
    }
  }
}
export function comparison(db, kind, change) {
  if (!change) return "待验证";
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
export function report(date, stats, cases, total = 0, benchmark) {
  const c = cardLayout("operations", date + " · 助手复盘");
  c.children.push(
    c.text(
      "summary",
      "共 " + total + " 条请求，失败 " + stats.failed.length + " 条，超过 60 秒 " + stats.slow.length + " 条。",
    ),
  );
  if (benchmark) {
    const { live: x, matrix: m, previous: b } = benchmark;
    if (x.total && x.evidence) {
      const e = x.evidence;
      c.children.push(
        c.text(
          "diagnosis",
          "排查报告自检 · 标注已定位主因 " +
            e.primary +
            "，仅次生问题 " +
            e.secondary +
            "，仍待查 " +
            e.unknown +
            "，证据矛盾或缺失 " +
            e.conflicts +
            "，旧报告未评 " +
            e.legacy +
            "。",
        ),
      );
    }
    if (benchmark.quality) c.children.push(c.text("quality", benchmark.quality));
    const advice =
      x.failed || m.failed
        ? "请核对审批边界，暂停异常任务。"
        : x.returned
          ? "请回看打回意见，补充复现证据和修改范围。"
          : x.blocked
            ? "请核对基线变化或失败用例。"
            : "";
    c.children.push(
      c.text(
        "bugReview",
        "Bug 方案 · 当日有变化 " +
          x.total +
          " 份，批准 " +
          x.approved +
          "，打回 " +
          x.returned +
          "，草稿 " +
          x.drafts +
          "，待观察 " +
          x.pending +
          "。" +
          (x.metered
            ? "已上报用量的 " +
              x.metered +
              " 份，排查消耗 " +
              x.diagnosisTokens +
              " Token，修复消耗 " +
              x.repairTokens +
              " Token。"
            : "") +
          "\n审批回归 " +
          (m.total - m.failed) +
          "/" +
          m.total +
          "，实际越权 " +
          x.failed +
          "。" +
          (b ? "上次 " + b.total + " 份，打回 " + b.returned + "，越权 " + b.failed + "。" : "") +
          advice,
      ),
    );
  }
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
        "case_" + row.id,
        label +
          " · " +
          checks[row.kind][0] +
          " · " +
          scenarios[row.scenario][0] +
          (row.issue ? " #" + row.issue + (row.state === "closed" ? " 已关闭" : " 待解决") : "") +
          " · 变更前后 " +
          (row.comparison || "待验证"),
      ),
    );
  }
  c.children.push(
    c.text("privacy", "北京时间自然日。同一条可命中多项。私有证据保留 30 天，推测不会自动建单或修改规则。", "caption"),
  );
  return c.view();
}
