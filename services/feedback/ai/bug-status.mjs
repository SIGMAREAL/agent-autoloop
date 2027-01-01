import { source as platformSource } from "../../../platforms/core/policy.mjs";
import { issueResultView, saveView } from "@agent-autoloop/a2ui";
import { reportTable, reportCards } from "./operations-view.mjs";
import { ghRequest } from "./github.mjs";
import { privateData } from "./tools.mjs";
import { digest, plan, priorityLabel } from "./governance.mjs";
import { statusRequest } from "./bug-question.mjs";

export async function loadIssues(repo, numbers, request = ghRequest) {
  const [owner, name] = repo.split("/");
  const found = new Map();
  for (let i = 0; i < numbers.length; i += 25) {
    const part = numbers.slice(i, i + 25);
    if (!part.every((n) => Number.isSafeInteger(n) && n > 0)) throw Error("invalid_number");
    const fields = part
      .map(
        (n) =>
          "i" +
          n +
          ":issue(number:" +
          n +
          "){number title state updatedAt author{login avatarUrl} labels(first:50){nodes{name}} assignees(first:20){nodes{login}} comments{totalCount} timelineItems(last:20,itemTypes:[CROSS_REFERENCED_EVENT,CONNECTED_EVENT]){nodes{...on CrossReferencedEvent{source{...fix}} ...on ConnectedEvent{subject{...fix}}}}}",
      )
      .join(" ");
    const query =
      "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){" +
      fields +
      "}} fragment fix on PullRequest { number state isDraft baseRefName headRefName headRefOid reviewDecision repository{nameWithOwner} closingIssuesReferences(first:25){nodes{number repository{nameWithOwner}}} commits(last:1){nodes{commit{statusCheckRollup{state}}}} }";
    const result = await request("POST", "graphql", { query, variables: { owner, name } });
    for (const n of part) {
      const issue = result?.data?.repository?.["i" + n];
      if (
        result?.errors?.length ||
        issue?.number !== n ||
        !issue.labels?.nodes ||
        !issue.assignees?.nodes ||
        !issue.timelineItems?.nodes
      )
        throw Error("incomplete_issue_snapshot");
      found.set(n, issue);
    }
  }
  return found;
}
export function linkedFix(issue, repo, base) {
  for (const event of [...issue.timelineItems.nodes].reverse()) {
    const pr = event?.source ?? event?.subject;
    if (
      !pr?.number ||
      pr.repository.nameWithOwner !== repo ||
      pr.baseRefName !== base ||
      (pr.state === "CLOSED" && pr.headRefName !== "bug-feedback/" + issue.number)
    )
      continue;
    if (
      !event.subject &&
      pr.headRefName !== "bug-feedback/" + issue.number &&
      !pr.closingIssuesReferences.nodes.some((r) => r.number === issue.number && r.repository.nameWithOwner === repo)
    )
      continue;
    return {
      number: pr.number,
      state: pr.state,
      isDraft: pr.isDraft,
      headRefOid: pr.headRefOid,
      headRefName: pr.headRefName,
      linked: true,
      checks: pr.commits.nodes[0]?.commit?.statusCheckRollup?.state,
      review: pr.reviewDecision,
    };
  }
}
function titleOf(t) {
  if (!t || privateData(t) || /https?:|@|\/Users\/|(?:token|password|secret)\s*=/i.test(t)) return "标题已隐藏";
  return Array.from(t.replace(/^bug(?:\([^)]+\))?\s*[:：]\s*/i, "").replace(/[\r\n<>]/g, " "))
    .slice(0, 38)
    .join("");
}
export function describe({
  issue,
  events,
  impact = 3,
  obstacle = "none",
  title,
  pr,
  commit,
  now = Date.now(),
  release,
  accepted,
}) {
  const rows = [...new Map(events.map((e) => [e.key, e])).values()];
  const count = rows.filter((e) => ["report", "repeat"].includes(e.kind)).length;
  const unknown = rows.filter((e) => e.kind === "unconfirmed").length;
  const labels = issue.labels.nodes;
  const assigned = issue.assignees.nodes.map((a) => a.login).join("、");
  const explicit = labels
    .map((l) => /^(?:(?:priority|优先级)\s*[:/：-]?\s*)?(P[0-4]|高|中|低|critical|high|medium|low)$/i.exec(l.name)?.[1])
    .find(Boolean);
  const analysis = { impact, obstacle };
  const p = plan({
    issue: { number: issue.number, labels, assignees: issue.assignees.nodes, state: issue.state.toLowerCase() },
    events: rows,
    analysis,
    now,
    pr: pr && { ...pr, state: pr.state.toLowerCase(), merged_at: pr.state === "MERGED" },
    release,
    accepted,
    commit,
  });
  const ready =
    issue.state === "OPEN" &&
    pr?.linked &&
    pr.state === "OPEN" &&
    pr.isDraft === false &&
    !!pr.headRefOid &&
    pr.checks === "SUCCESS" &&
    pr.review !== "CHANGES_REQUESTED" &&
    pr.review !== "APPROVED";
  const progress = release
    ? (accepted ? "已验收 " : "待验收 ") + release
    : pr?.state === "MERGED" || commit
      ? "已合入，版本待核"
      : issue.state === "CLOSED"
        ? "已关闭" + (unknown ? "，复发待核" : "")
        : pr?.state === "CLOSED"
          ? "PR #" + pr.number + " 已关闭，未合并"
          : pr?.state === "OPEN"
            ? "PR #" +
              pr.number +
              (pr.isDraft
                ? " 草稿"
                : ready
                  ? " 待审核"
                  : pr.review === "CHANGES_REQUESTED"
                    ? " 待修改"
                    : pr.review === "APPROVED"
                      ? " 已审核"
                      : " 检查未通过或未确认")
            : labels.some((l) => l.name === "agent:needs-human")
              ? "需人工排查"
              : issue.comments.totalCount
                ? "有讨论，进度待核"
                : "待排查";
  return {
    ...p,
    author: issue.author?.login,
    avatarUrl: issue.author?.avatarUrl,
    updatedAt: issue.updatedAt,
    stage: progress,
    title: titleOf(title || issue.title),
    count,
    records: rows.length,
    unknown,
    priority: explicit || p.priority,
    suggested: !explicit,
    owner: assigned || "未指派",
    pr,
    ready,
    accepted,
    closed: issue.state === "CLOSED",
  };
}
export function issueCard(dir, repo, p, action) {
  const status = action ? (p.release ? "待验收" : "待审核") : p.stage;
  const summary = [
    p.detail,
    action ? (p.release ? "验收版本与渠道 · " + p.release : "修复检查已通过，请审核 PR #" + p.pr.number) : null,
    "反馈 " + p.count + " 次 · 关联 " + p.records + " 条" + (p.unknown ? "（" + p.unknown + " 条待核实）" : ""),
    (p.suggested ? "建议优先级" : "优先级") + " · " + priorityLabel(p.priority) + "　负责人 · " + p.owner,
  ]
    .filter(Boolean)
    .join("\n");
  const view = issueResultView({
    repo,
    number: p.number,
    title: p.title,
    author: p.author,
    avatarUrl: p.avatarUrl,
    updatedAt: p.updatedAt,
    status,
    summary,
    timeZone: "Asia/Shanghai",
    footerText: "关联修复",
    prUrl: p.pr?.linked ? "https://github.com/" + repo + "/pull/" + p.pr.number : undefined,
  });
  return { title: view.title, text: saveView(dir, view) };
}

export function queryCards(dir, repo, rows, q) {
  const heading = q.number ? "工单 #" + q.number : q.historical ? "历史 Bug" : q.repeated ? "重复反馈核查" : "Bug 进度";
  const message = (text) => reportCards(dir, heading, text, "", []);
  if (!rows) return message("未能取得完整的最新工单状态，请稍后再查。");
  const filtered = rows.filter(
    (p) =>
      (!q.repo || (p.repo ?? repo).toLowerCase() === q.repo.toLowerCase()) &&
      (!q.historical || p.historical) &&
      (!q.number || q.number === p.number) &&
      (!q.unassigned || (!p.closed && p.owner === "未指派")),
  );
  if (!filtered.length) return message("当前跟踪清单中没有符合条件的 Bug。");
  if (q.number && filtered.length === 1) return [issueCard(dir, filtered[0].repo ?? repo, filtered[0], false)];
  filtered.sort((a, b) => b.count - a.count || b.records - a.records || b.score - a.score || a.number - b.number);
  const repeats = filtered.filter((p) => p.count > 1),
    multiple = filtered.filter((p) => p.records > 1);
  const visible = q.repeated && !q.all ? multiple : filtered;
  const open = filtered.filter((p) => !p.closed);
  const stats =
    filtered.length +
    " 个 Bug　" +
    filtered.reduce((sum, p) => sum + p.records, 0) +
    " 条记录　" +
    open.length +
    " 个未关闭　" +
    open.filter((p) => p.owner === "未指派").length +
    " 个未指派";
  const notes = [
    repeats.length ? "确认多次独立报障 " + repeats.length + " 个。" : "暂未确认重复报障。",
    multiple.length ? multiple.length + " 个有多条记录，补图和追问不重复计次。" : "",
    visible.some((p) => p.suggested) ? "建议优先级依据影响和近 14 天有效反馈估算。" : "",
    visible.length ? "发送「#" + visible[0].number + " 进度」查看详情和工单链接。" : "",
  ];
  const suggested = visible.every((p) => p.suggested);
  const table = reportTable(
    q.repeated && !q.all ? "多条记录的工单" : "工单明细",
    ["工单与现象", suggested ? "反馈/记录 · 建议优先级" : "反馈/记录 · 优先级", "负责人 · 进度"],
    visible.map((p) => [
      (p.repo ?? "") + "#" + p.number + " " + p.title,
      `${p.count} 次/${p.records} 条 · ${!suggested && p.suggested ? "建议 " : ""}${priorityLabel(p.priority)}`,
      `${p.owner} · ${p.stage}` + (p.unknown ? "（" + p.unknown + " 条待核实）" : ""),
    ]),
  );
  return reportCards(
    dir,
    heading + " · " + filtered.length + " 个",
    stats,
    notes.filter(Boolean).join("\n"),
    visible.length ? [table] : [],
    [
      {
        component: "MetricStrip",
        payload: {
          items: [
            { label: "Bug 总数", value: filtered.length, unit: "个" },
            { label: "未关闭", value: open.length, unit: "个" },
            { label: "未指派", value: open.filter((p) => p.owner === "未指派").length, unit: "个" },
          ],
        },
      },
    ],
  );
}

export function finalNotices(c, rows, known) {
  const cards = [];
  for (const p of rows) {
    if (p.accepted || (!p.release && !p.ready)) continue;
    const key = digest(["final", p.repo ?? c.repo, p.number, p.release || [p.pr.number, p.pr.headRefOid]]);
    if (!known(key)) cards.push({ ...issueCard(c.stateDir, p.repo ?? c.repo, p, true), key, fyi: true });
  }
  return cards;
}

export async function answerQuestions({ c, events, read, known, snapshot }) {
  const notices = new Map();
  let rows;
  for (const event of events) {
    if (
      event.source !== c.bugGovernance.eventSource ||
      event.type !== platformSource().queryType ||
      event.subject !== c.allowedConversations[0]
    )
      throw Error("unexpected_query");
    const { deliveryId } = JSON.parse(event.detail);
    if (!/^[a-f0-9]{64}$/.test(deliveryId)) throw Error("invalid_delivery");
    const envelope = read(deliveryId);
    const q = statusRequest(envelope);
    if (envelope.source.conversationId !== event.subject || !q) throw Error("invalid_question");
    const key = digest(["question", deliveryId]);
    if (known(key) || notices.has(key)) continue;
    try {
      rows ??= await snapshot();
    } catch {
      rows = false;
    }
    for (const [i, card] of queryCards(c.stateDir, c.repo, rows, q).entries()) {
      const pageKey = i ? key + "-" + i : key;
      notices.set(pageKey, { ...card, key: pageKey, fyi: true });
    }
  }
  return [...notices.values()];
}
