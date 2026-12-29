import { ghRequest } from "./github.mjs";
import { privateData } from "./tools.mjs";
import { digest, plan } from "./governance.mjs";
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
          "){number title state labels(first:50){nodes{name}} assignees(first:20){nodes{login}} comments{totalCount} timelineItems(last:20,itemTypes:[CROSS_REFERENCED_EVENT,CONNECTED_EVENT]){nodes{...on CrossReferencedEvent{source{...fix}} ...on ConnectedEvent{subject{...fix}}}}}",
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
    if (!pr?.number || pr.repository.nameWithOwner !== repo || pr.baseRefName !== base || pr.state === "CLOSED")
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
export function reportText(rows, q) {
  const filtered = rows.filter(
    (p) =>
      (!q.historical || p.historical) &&
      (!q.number || q.number === p.number) &&
      (!q.unassigned || (!p.closed && p.owner === "未指派")),
  );
  if (!filtered.length) return "当前跟踪清单中没有符合条件的 Bug。";
  filtered.sort((a, b) => b.count - a.count || b.records - a.records || b.score - a.score || a.number - b.number);
  const repeats = filtered.filter((p) => p.count > 1),
    multiple = filtered.filter((p) => p.records > 1);
  const lines = [
    (q.historical ? "历史 " : "跟踪中共 ") +
      filtered.length +
      " 个 Bug，" +
      filtered.reduce((s, p) => s + p.records, 0) +
      " 条关联记录。",
    repeats.length ? "确认有多次报障的 Bug 共 " + repeats.length + " 个。" : "暂未发现可确认的第二次独立报障。",
  ];
  if (multiple.length) lines.push(multiple.length + " 个有多条记录。补图、转述和待核实线索不重复计次。");
  const visible = q.repeated && !q.all && !q.number ? multiple : filtered;
  if (visible.length) lines.push("\n工单 · 反馈次数 / 记录数 · 优先级 · 负责人 · 进度");
  for (const p of visible) {
    lines.push(
      "#" +
        p.number +
        " " +
        p.title +
        " · " +
        p.count +
        " 次 / " +
        p.records +
        " 条 · " +
        (p.suggested ? "建议 " : "") +
        p.priority +
        " · " +
        p.owner +
        " · " +
        p.stage +
        (p.unknown ? "（" + p.unknown + " 条待核实）" : ""),
    );
  }
  if (visible.some((p) => p.suggested)) lines.push("\n「建议」根据影响和近 14 天有效反馈估算，未写入正式排期。");
  return lines.join("\n");
}
export async function notifyFinal(rows, state, send, repo) {
  for (const p of rows) {
    if (p.accepted || (!p.release && !p.ready)) continue;
    const key = digest(["final", repo, p.number, p.release || [p.pr.number, p.pr.headRefOid]]);
    if (state.get(key)) continue;
    const text =
      "#" +
      p.number +
      " " +
      p.title +
      "\n" +
      (p.release
        ? "待验收 · " + p.release + "\nhttps://github.com/" + repo + "/issues/" + p.number
        : "修复检查已通过，待你审核\nhttps://github.com/" + repo + "/pull/" + p.pr.number);
    state.set(key, (await send(text, key)) || true);
  }
}
export async function answerQuestions({ c, events, read, state, snapshot, send }) {
  let rows;
  for (const event of events) {
    if (
      event.source !== c.bugGovernance.eventSource ||
      event.type !== "feishu.bug.query" ||
      event.subject !== c.allowedConversations[0]
    )
      throw Error("unexpected_query");
    const { deliveryId } = JSON.parse(event.detail);
    if (!/^[a-f0-9]{64}$/.test(deliveryId)) throw Error("invalid_delivery");
    const envelope = read(deliveryId);
    const q = statusRequest(envelope);
    if (envelope.source.conversationId !== event.subject || !q) throw Error("invalid_question");
    const key = digest(["question", deliveryId]);
    if (state.get(key)) continue;
    try {
      rows ??= await snapshot();
    } catch {
      rows = false;
    }
    const text = rows ? reportText(rows, q) : "未能取得完整的最新工单状态，请稍后再查。";
    state.set(key, (await send(text, key)) || true);
  }
}
