import { readFileSync } from "node:fs";
import { join } from "node:path";
import { githubItem, time, repositoryBadge } from "../../packages/a2ui/github-view.mjs";
import { reportView } from "../../packages/a2ui/design.mjs";
import { deny } from "./access.mjs";

export function pullFeed(c, store, plan, id) {
  if (!c.notificationChat || plan.scope !== c.notificationChat || !/^oc_[\w]+$/.test(plan.scope)) deny();
  const allowed = new Set((c.notificationRepos?.() ?? []).map((x) => x.toLowerCase()));
  const state = JSON.parse(readFileSync(join(store, "pulls-" + id + ".json"), "utf8"));
  const records = state.groups
    .filter((g) => g.ref)
    .flatMap((g) => g.rows)
    .concat(state.history ?? [])
    .filter((p) => allowed.has(p.repo))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const items = [...new Map(records.map((p) => [p.repo + "#" + p.number, p])).values()];
  const headers = ["仓库", "PR", "作者", "内容", "状态", "创建时间", "更新时间"];
  const rows = items.map((p) => [
    p.repo,
    "#" + p.number,
    p.author,
    p.title,
    githubItem("pr", p.repo, p).status,
    time(p.createdAt),
    time(p.updatedAt),
  ]);
  const badges = Object.fromEntries(
    [...new Set(items.map((p) => p.repo))].map((repo) => [repo, repositoryBadge(repo)]),
  );
  const title = "开发动态";
  const view = reportView(title, rows.length + " 个 PR · " + Object.keys(badges).length + " 个仓库 · 上海时间", null, [
    { component: "DataTable", payload: { kind: "pulls", headers, rows, badges, align: headers.map(() => "left") } },
  ]);
  return { status: 200, data: { title, surface: view.messages[0], document: true, live: true, pulls: true } };
}
