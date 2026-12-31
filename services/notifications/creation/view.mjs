import { cardLayout } from "../../../packages/a2ui/design.mjs";
import { local, systemVersion } from "../../feedback/ai/new-user-drag.mjs";

const states = new Map([
  ["running", ["正在创建", "info"]],
  ["completed", ["云端创建完成", "success"]],
  ["failed", ["创建失败", "error"]],
  ["partial_failed", ["部分创建失败", "warning"]],
  ["cancelled", ["创建已取消", "muted"]],
  ["canceled", ["创建已取消", "muted"]],
]);
const display = (value) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64) || "未上报";

export function creationView(row) {
  const [status, tone] = states.get(row.status) ?? states.get("running");
  const c = cardLayout("operations", display(row.pet_name) + " · " + status);
  function field(id, label, value) {
    return c.node(id, "Column", { children: [c.text(id + "_label", label, "caption"), c.text(id + "_value", value)] });
  }
  function pair(id, left, right) {
    c.children.push(c.node(id, "Row", { children: [left, right] }));
  }
  pair("pet", field("breed", "品种", display(row.breed)), field("start", "开始时间（北京）", local(row.created_at)));
  pair(
    "device",
    field("os", "系统", systemVersion(display(row.os), row.platform)),
    field("app", "App 版本", display(row.app_version)),
  );
  if (row.completed_at && tone !== "info") {
    const seconds = Math.round((Date.parse(row.completed_at) - Date.parse(row.created_at)) / 1000);
    pair(
      "result",
      field("end", "结束时间（北京）", local(row.completed_at)),
      field(
        "elapsed",
        "耗时",
        seconds >= 60 ? Math.floor(seconds / 60) + " 分 " + (seconds % 60) + " 秒" : seconds + " 秒",
      ),
    );
  }
  return { view: c.view(), tone };
}
