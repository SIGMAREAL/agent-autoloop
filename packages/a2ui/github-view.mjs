import { canonicalAvatarUrl } from "./avatar-url.mjs";

import { cardLayout } from "./design.mjs";
export { BASIC_CATALOG } from "./design.mjs";
export const time = (iso) => {
  if (typeof iso !== "string" || !Number.isFinite(Date.parse(iso))) return "未知";
  return new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
};

export function githubItem(kind, repository, item) {
  const author = item.author || "未知";
  const validAuthor = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\[bot\])?$/.test(author);
  return {
    title: `${repository} #${item.number} · ${item.title}`,
    linkLabel: `#${item.number} · 查看 ${kind === "pr" ? "PR" : "Issue"}`,
    url: `https://github.com/${repository}/${kind === "pr" ? "pull" : "issues"}/${item.number}`,
    author: `作者：${author}`,
    authorUrl: !validAuthor
      ? null
      : author.endsWith("[bot]")
        ? `https://github.com/apps/${author.slice(0, -5)}`
        : `https://github.com/${author}`,
    avatarUrl: canonicalAvatarUrl(item.avatarUrl),
    status:
      item.state === "closed"
        ? item.mergedAt
          ? "已合并"
          : "已关闭"
        : kind === "issue"
          ? "待处理"
          : item.draft
            ? "草稿"
            : "待合并",
    dates: `创建：${time(item.createdAt)}\n更新：${time(item.updatedAt)} · 上海时间`,
  };
}

// One item definition serves both standalone notices and entries in a query list.
export function githubView({ title, items, summary, empty, footer }) {
  const {
    node: add,
    children,
    text,
    link,
    view,
  } = cardLayout("github", title, { items, ...(summary ? { summary } : {}) });
  const path = (p) => ({ "@path": p });
  if (summary) children.push(text("summary", path("/summary"), "caption"));
  if (!items.length && empty) children.push(text("empty", empty));
  items.forEach((item, i) => {
    if (i || summary) children.push(add(`divider_${i}`, "Divider", {}));
    const itemChildren = [
      text(`title_${i}`, path(`/items/${i}/title`)),
      link(`pr_${i}`, path(`/items/${i}/linkLabel`), path(`/items/${i}/url`)),
    ];
    const author = item.authorUrl
      ? link(`author_${i}`, path(`/items/${i}/author`), path(`/items/${i}/authorUrl`))
      : text(`author_${i}`, path(`/items/${i}/author`));
    const status = text(`status_${i}`, path(`/items/${i}/status`), "caption");
    const avatar = item.avatarUrl
      ? [
          add(`avatar_${i}`, "Image", {
            url: path(`/items/${i}/avatarUrl`),
            description: path(`/items/${i}/author`),
            variant: "avatar",
            fit: "cover",
          }),
        ]
      : [];
    itemChildren.push(add(`meta_${i}`, "Row", { children: [...avatar, author, status] }));
    if (item.detail) itemChildren.push(text(`detail_${i}`, path(`/items/${i}/detail`)));
    itemChildren.push(text(`dates_${i}`, path(`/items/${i}/dates`), "caption"));
    children.push(add(`item_${i}`, "Column", { children: itemChildren }));
  });
  if (footer) {
    children.push(text("overflow", footer.text, "caption"));
    footer.links.forEach((r, i) => children.push(link(`repo_${i}`, r.label, r.url)));
  }
  return view();
}

export function pullRequestNotice(pr) {
  return githubView({ title: `新 PR · ${pr.repo} #${pr.number}`, items: [githubItem("pr", pr.repo, pr)] });
}

export function issueCreatedView(repository, issue) {
  return githubView({
    title: `已创建 Issue #${issue.number}`,
    items: [
      githubItem("issue", repository, {
        number: issue.number,
        title: Array.from(issue.title).slice(0, 200).join(""),
        author: issue.user?.login,
        avatarUrl: issue.user?.avatar_url,
        state: issue.state,
        createdAt: issue.created_at,
        updatedAt: issue.updated_at,
      }),
    ],
  });
}

export function issueResultView(result) {
  const item = githubItem("issue", result.repo, result);
  item.status = result.status;
  item.detail = [result.summary, result.reason].filter(Boolean).join("\n\n");
  const timeZone = result.timeZone || "America/Los_Angeles";
  const at = result.resultAt || result.updatedAt;
  item.dates = Number.isFinite(Date.parse(at))
    ? `处理结果：${new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" }).format(new Date(at))} · ${timeZone}`
    : "处理时间：未知";
  const links = [];
  if (result.prUrl) links.push({ label: "查看 PR", url: result.prUrl });
  if (result.commentUrl) links.push({ label: "查看处理说明", url: result.commentUrl });
  return githubView({
    title: `${result.status} · ${result.repo} #${result.number}`,
    items: [item],
    ...(links.length ? { footer: { text: result.footerText || "Ithaca 处理结果", links } } : {}),
  });
}

const aliases = new Map(
  Object.entries({
    "agent-autoloop": "AutoLoop",
    backend: "Backend",
    devops: "DevOps",
    petwinsmacos: "Desktop",
    "petwins-mobile": "Mobile",
    "social-engine": "Social",
    "petwins-company": "Company",
  }),
);
const dots = ["🟣", "🔵", "🟠", "🟢", "🩵", "🩷", "🟡", "🟤"];
export function repositoryBadge(repo) {
  const name = repo.split("/")[1].toLowerCase();
  const known = [...aliases.keys()].indexOf(name);
  const hash = Array.from(repo.toLowerCase()).reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0);
  return dots[known >= 0 ? known : hash % dots.length] + " " + (aliases.get(name) ?? name);
}

export function pullDigest(rows, start, url) {
  const count = rows.length;
  const items = rows.slice(0, 10).map((p) => ({
    ...githubItem("pr", p.repo, p),
    number: p.number,
    badge: repositoryBadge(p.repo),
    subject: p.title,
    login: p.author,
  }));
  const title =
    "开发动态 · " +
    count +
    " 个 PR · " +
    time(new Date(start).toISOString()).slice(11) +
    "–" +
    time(new Date(start + 1800000).toISOString()).slice(11);
  const view = githubView({ title, items, footer: { text: "", links: [{ label: "查看全部开发动态", url }] } });
  view.messages[0].createSurface.dataModel.digest = { url, count };
  return view;
}
