import { splitText } from "./tables.mjs";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { templateFor } from "./design.mjs";
export const origin = "https://maozai-ops.zhuyuxiang2xpi.workers.dev";
const digest = (s) => createHash("sha256").update(s).digest("hex");
export function pageScope({ user, chat }) {
  if (!chat && /^ou_[a-zA-Z0-9_]+$/.test(user)) return "dm:" + digest(user);
  if (!user && /^oc_[a-zA-Z0-9_]+$/.test(chat)) return chat;
  throw Error("invalid_view_scope");
}
export function savePlan(dir, plan) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const body = JSON.stringify(plan),
    id = digest(body);
  try {
    writeFileSync(join(dir, id + ".json"), body, { mode: 0o600, flag: "wx" });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    loadPlan(dir, id);
  }
  return id;
}
export function loadPlan(dir, id) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error("invalid_view");
  const body = readFileSync(join(dir, id + ".json"), "utf8");
  if (digest(body) !== id) throw Error("invalid_view");
  return JSON.parse(body);
}

export function documentLink(view, page) {
  if (!page?.dir) return;
  const surface = view.messages[0].createSurface;
  const kind = templateFor(surface.surfaceId).name;
  // Live analyses and expiring shares already have their own destinations.
  if (
    surface.dataModel?.inline ||
    surface.dataModel?.control ||
    kind === "Resource" ||
    surface.components.some((c) => c.id === "open_report" || c.component === "Steps")
  )
    return;
  let visual = "";
  for (const node of surface.components) {
    if (node.component === "Decision") return;
    if (["Trend", "Ranking", "Funnel"].includes(node.component)) visual = "查看图表";
    if (node.component === "Text") {
      const text = typeof node.text === "string" ? node.text : surface.dataModel?.[node.text?.["@path"]?.slice(1)];
      if (typeof text === "string")
        splitText(text, (part) => {
          if (part.rows) visual = "筛选与导出表格";
        });
    }
  }
  if (kind !== "Form" && !visual) return;
  const scope = pageScope(page);
  const plan =
    kind === "Form"
      ? { source: "confirmation", scope, draft: page.draft }
      : { source: "document", scope, title: view.title, surface: view.messages[0] };
  if (kind === "Form" && !/^[a-f0-9]{64}$/.test(page.draft)) throw Error("invalid_draft");
  return { url: origin + "/v/" + savePlan(page.dir, plan), label: kind === "Form" ? "打开确认页" : visual };
}
