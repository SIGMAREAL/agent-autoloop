import { resourceView } from "@agent-autoloop/feishu-a2ui";
export function categories(items) {
  const counts = new Map();
  for (const { path } of items) {
    const name = path.includes("/") ? path.split("/")[0] : "其他";
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts].map(([name, count]) => ({ name, count }));
}

export function assetView(items, grant, saved = false) {
  const title = saved ? "已保存到猫在素材库 · " + items.length + " 项" : "猫在素材库 · " + items.length + " 项";
  const entries = [];
  if (items.length > 6) {
    const groups = categories(items);
    const summary = groups.slice(0, 24).map((g) => g.name + "  ·  " + g.count + " 项");
    if (groups.length > 24) summary.push("其余分类请打开完整目录");
    entries.push({ label: summary.join("\n") });
  } else {
    for (const [i, f] of items.entries()) {
      const size = f.size >= 1e6 ? (f.size / 1e6).toFixed(2) + " MB" : Math.ceil(f.size / 1000) + " KB";
      if (
        saved &&
        i === 0 &&
        items.every((x) => x.path.slice(0, x.path.lastIndexOf("/")) === f.path.slice(0, f.path.lastIndexOf("/")))
      )
        entries.push({ label: f.path.slice(0, f.path.lastIndexOf("/")), caption: true });
      entries.push({ label: "下载 " + f.path.split("/").pop().slice(0, 65) + " · " + size, url: grant.url + "/" + i });
    }
  }
  return resourceView(
    "assets",
    title,
    entries,
    { label: items.length > 6 ? "打开完整目录" : "查看这组素材", url: grant.url },
    "只读分享 · 有效至北京时间 " +
      new Date(grant.expires + 28800000).toISOString().slice(0, 16).replace("T", " ") +
      " · 请勿外传",
  );
}
