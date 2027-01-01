// Only the private approval page can enqueue a fixed tree. The worker never loads proposed code.
import { workspace, notice } from "./workspace.mjs";
import { hash, requireRight } from "../../../platforms/core/rbac.mjs";
import { cardLayout } from "../../../packages/a2ui/design.mjs";
import { origin, savePlan, loadPlan } from "../../../packages/a2ui/pages.mjs";
import { ghRequest } from "./github.mjs";

function authorize(c, r) {
  if (
    !c.access.direct ||
    r.route !== c.access.route ||
    r.realm !== c.access.realm ||
    r.platform !== c.platform ||
    r.actor !== r.conversation ||
    requireRight(c.access.file, r, "develop").role !== "superadmin" ||
    !/^[\w-]+\/[\w.-]+$/.test(c.development?.repository ?? "")
  )
    throw Error("access_denied");
  requireRight(c.access.file, r, "pages");
}
function orders(c, fn) {
  return workspace(c, (db) => {
    db.exec(
      "CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,draft TEXT,owner TEXT,status TEXT,data TEXT,updated INTEGER)",
    );
    return fn(db);
  });
}
const states = {
  proposed: "等你确认",
  approved: "已批准，等待提交",
  working: "正在核对提交",
  blocked: "提交受阻，重试前会先核对已有记录",
  review: "已提交，等待测试和独立审查",
  merged: "已合并，尚未核实部署",
  closed: "已关闭",
  cancelled: "已取消",
  superseded: "方案已更新，请打开最新版本",
  changed: "代码或目标版本已变化，请重新核对",
};
export function proposal(c, r, job) {
  authorize(c, r);
  if (
    !job.changes?.length ||
    !job.diff ||
    Buffer.byteLength(job.diff) > 120000 ||
    job.changes.length > 30 ||
    Buffer.byteLength(JSON.stringify(job)) > 900000
  )
    throw Error("split_proposal");
  const record = { ...job, repository: c.development.repository, revision: c.development.revision, actor: r };
  const id = savePlan(c.viewStore, {
    source: "order",
    scope: "dm:" + r.actor,
    realm: r.realm,
    key: hash(JSON.stringify(record)),
  });
  const status = orders(c, (db) => {
    const existing = db.prepare("SELECT status FROM orders WHERE id=?").get(id);
    if (existing) return existing.status;
    if (
      db
        .prepare(
          "SELECT 1 FROM orders WHERE draft=? AND owner=? AND status IN ('approved','working','blocked','review')",
        )
        .get(job.draft, r.actor)
    )
      throw Error("order_in_progress");
    db.prepare("UPDATE orders SET status='superseded' WHERE owner=? AND draft=? AND status='proposed'").run(
      r.actor,
      job.draft,
    );
    db.prepare("INSERT INTO orders VALUES(?,?,?,'proposed',?,unixepoch())").run(
      id,
      job.draft,
      r.actor,
      JSON.stringify(record),
    );
    return "proposed";
  });
  return {
    id,
    status,
    ...notice(c, job.title, states[status] + "。" + job.plan.slice(0, 160), origin + "/v/" + id, "查看完整方案和代码"),
  };
}
export function decision(c, r, id, choice) {
  authorize(c, r);
  const plan = loadPlan(c.viewStore, id);
  if (plan.source !== "order" || plan.scope !== "dm:" + r.actor || plan.realm !== r.realm) throw Error("access_denied");
  return orders(c, (db) => {
    const row = db.prepare("SELECT * FROM orders WHERE id=? AND owner=?").get(id, r.actor);
    if (!row) throw Error("access_denied");
    const data = JSON.parse(row.data);
    const stale = data.revision !== c.development.revision || data.repository !== c.development.repository;
    let status = row.status;
    if (choice !== undefined) {
      if (choice === "cancel" && ["proposed", "blocked"].includes(status)) status = "cancelled";
      else if (
        ((choice === "approve" && status === "proposed") || (choice === "retry" && status === "blocked")) &&
        !stale &&
        Date.now() / 1000 - row.updated < 86400
      )
        status = "approved";
      else throw Error("stale_approval");
      db.prepare("UPDATE orders SET status=?,updated=unixepoch() WHERE id=?").run(status, id);
    }
    const layout = cardLayout("reply", data.title);
    const pending = ["proposed", "blocked"].includes(status);
    const expired = pending && (stale || Date.now() / 1000 - row.updated >= 86400);
    const url = data.pr ? "https://github.com/" + data.repository + "/pull/" + data.pr : null;
    layout.children.push(layout.text("status", expired ? "本次批准已失效，请重新生成方案。" : states[status]));
    if (url) layout.children.push(layout.link("review", "查看代码审查 #" + data.pr, url, true));
    layout.children.push(
      layout.text("plan", "## 改动方案\n" + data.plan + "\n\n## 如何验证\n" + data.tests),
      layout.text(
        "scope",
        "## 批准范围\n在 GitHub 的 " +
          data.repository +
          " 提交以下代码供审查。提交内容会随仓库公开。合并和上线需另经验证。\n基于 " +
          data.revision.slice(0, 10) +
          "，共涉及 " +
          data.changes.length +
          " 个文件。",
      ),
    );
    return {
      title: data.title,
      document: true,
      live: true,
      surface: layout.view().messages[0],
      status,
      order: {
        diff: data.diff,
        choice: pending && !expired ? (status === "proposed" ? "approve" : "retry") : null,
        cancel: pending,
      },
    };
  });
}
export function recent(c, r) {
  authorize(c, r);
  return orders(c, (db) =>
    db
      .prepare(
        "SELECT id,draft,status,json_extract(data,'$.title') title FROM orders WHERE owner=? ORDER BY updated DESC LIMIT 20",
      )
      .all(r.actor)
      .map((row) => ({ ...row, url: origin + "/v/" + row.id })),
  );
}
export async function publish(c, id, data, call = ghRequest) {
  const { repository, revision, actor } = data;
  const branch = "assistant/" + id.slice(0, 24);
  const base = "repos/" + repository + "/";
  const api = (method, path, body) => {
    authorize(c, actor);
    if (repository !== c.development.repository) throw Error("repository_changed");
    return call(method, base + path, body, { timeoutMs: 20000 });
  };
  const status = (pr) => {
    if (
      pr.head.ref !== branch ||
      pr.head.repo?.full_name !== repository ||
      pr.base.ref !== "main" ||
      pr.base.repo?.full_name !== repository ||
      (data.head && data.head !== pr.head.sha)
    )
      return { status: "changed" };
    return {
      status: pr.merged_at ? "merged" : pr.state === "closed" ? "closed" : "review",
      pr: pr.number,
      head: pr.head.sha,
    };
  };
  if (data.pr) return status(await api("GET", "pulls/" + data.pr));
  if (c.development.revision !== revision) return { status: "changed" };
  const baseCommit = await api("GET", "git/ref/heads/main");
  if (baseCommit.object.sha !== revision) return { status: "changed" };
  const tree = await api("POST", "git/trees", { base_tree: data.baseTree, tree: data.changes });
  if (tree.sha !== data.tree) throw Error("tree_changed");
  const refs = await api("GET", "git/matching-refs/heads/" + branch);
  const ref = refs.find((r) => r.ref === "refs/heads/" + branch);
  let head = ref?.object.sha;
  if (head) {
    const commit = await api("GET", "git/commits/" + head);
    if (commit.tree.sha !== tree.sha || commit.parents.length !== 1 || commit.parents[0].sha !== revision)
      return { status: "changed" };
  } else {
    const commit = await api("POST", "git/commits", { message: data.title, tree: tree.sha, parents: [revision] });
    head = commit.sha;
    await api("POST", "git/refs", { ref: "refs/heads/" + branch, sha: head });
  }
  const prior = await api("GET", "pulls", {
    state: "all",
    head: repository.split("/")[0] + ":" + branch,
    base: "main",
  });
  const pr =
    prior[0] ||
    (await api("POST", "pulls", {
      title: data.title,
      head: branch,
      base: "main",
      body: data.plan + "\n\n## 如何验证\n" + data.tests + "\n\n尚待实际测试和独立审查。",
    }));
  if (pr.head.sha !== head) return { status: "changed" };
  return status(pr);
}
export async function advance(c, send = publish) {
  const row = orders(c, (db) => {
    const r = db
      .prepare(
        "SELECT * FROM orders WHERE status='approved' OR (status='working' AND updated<unixepoch()-600) OR (status='review' AND updated<unixepoch()-300) ORDER BY updated LIMIT 1",
      )
      .get();
    if (r) db.prepare("UPDATE orders SET status='working',updated=unixepoch() WHERE id=?").run(r.id);
    return r;
  });
  if (!row) return;
  const data = JSON.parse(row.data);
  let next;
  try {
    authorize(c, data.actor);
    next = await send(c, row.id, data);
  } catch {
    next = { status: data.pr ? "review" : "blocked" };
  }
  orders(c, (db) =>
    db
      .prepare("UPDATE orders SET data=?,status=?,updated=unixepoch() WHERE id=? AND status='working'")
      .run(JSON.stringify({ ...data, ...next }), next.status, row.id),
  );
}
