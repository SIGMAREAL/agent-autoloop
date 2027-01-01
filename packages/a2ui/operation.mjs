// Field descriptions derive from the same validated draft that is passed to the backend.
const names = {
  included: "在分群中",
  personId: "用户编号",
  targets: "灰度范围",
  percent: "百分比",
  cohort: "分群编号",
  property: "属性",
  value: "值",
  assignee: "负责人",
  count: "数量",
  maxUses: "每码可用次数",
  batchLabel: "批次名称",
  prefix: "前缀",
  note: "备注",
  name: "名称",
  title: "标题",
  description: "说明",
  enabled: "启用",
  id: "对象编号",
  versionId: "版本号",
  query: "筛选",
  body: "参数",
  action: "操作",
  ok: "成功",
  success: "成功",
  status: "状态",
  message: "说明",
};
export function fields(value, prefix = "") {
  const rows = [];
  for (const [key, v] of Object.entries(value ?? {})) {
    const label = prefix + (Object.hasOwn(names, key) ? names[key] : key);
    if (/authorization|credential|secret|password|token|cookie|privatekey|signature/i.test(key)) {
      rows.push([label, "已隐藏"]);
      continue;
    }
    if (v && typeof v === "object" && Object.keys(v).length) rows.push(...fields(v, label + " · "));
    else
      rows.push([
        label,
        v === null
          ? "清空"
          : typeof v === "boolean"
            ? v
              ? "是"
              : "否"
            : typeof v === "object"
              ? "空"
              : v === ""
                ? "留空"
                : String(v),
      ]);
  }
  return rows;
}
export function describe(item) {
  const { kind, status, body = {}, preview, batch, receipt } = item;
  const pending = status === "pending",
    done = status === "complete";
  let title,
    rows = [];
  if (kind === "invite") {
    title = body.count
      ? (done ? "已创建 " : pending ? "准备创建 " : "") + body.count + " 个邀请码，每个可用 " + body.maxUses + " 次"
      : item.rehearsal
        ? "试填邀请码"
        : "管理邀请码";
    if (item.sandbox) title = "测试 · " + title + "（不能用于注册）";
    rows = fields(
      Object.fromEntries(Object.entries(body).filter(([k, v]) => !["maxUses", "count"].includes(k) && v !== "")),
    );
    if (done && batch?.rows) rows.push(["邀请码", batch.rows.map((r) => r.code).join("\n")]);
  } else if (kind === "access") {
    title = item.notice || "管理权限";
    if (preview) {
      title = "调整" + preview.before.name + "的权限";
      rows = [
        ["范围", preview.scope],
        ["成员编号尾号", preview.before.id.slice(-8)],
      ];
      if (preview.permission)
        rows.push([preview.permission, { allow: "开启", deny: "关闭", inherit: "恢复默认" }[preview.mode]]);
      else rows.push(["角色", preview.before.role + " → " + preview.after.role]);
      for (const k of new Set([...preview.before.enabled, ...preview.after.enabled])) {
        const was = preview.before.enabled.includes(k),
          now = preview.after.enabled.includes(k);
        if (was !== now) rows.push([item.matrix.permissions[k] || k, now ? "关闭 → 开启" : "开启 → 关闭"]);
      }
    }
  } else {
    title = done ? "操作已完成" : "后台变更";
    rows = fields(body.request);
    if (done) rows.push(...fields(receipt, "结果 · "));
  }
  const note =
    {
      pending:
        "请在 " +
        new Date(item.expires || 0).toLocaleString("zh-CN", {
          timeZone: "Asia/Shanghai",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }) +
        " 前确认（北京时间）。",
      running: "正在提交，请稍后查看结果。",
      uncertain: "暂时无法核实结果，请先核对后台记录，避免重复提交。",
      cancelled: "已取消，没有执行。",
      expired: "确认已过期，没有执行。",
    }[status] || "";
  return {
    title,
    rows,
    note,
    status,
    confirm: item.sandbox ? "确认测试" : kind === "invite" ? "确认创建" : "确认变更",
    link: done ? "查看结果" : pending && kind === "invite" ? "查看或修改详情" : "查看详情",
  };
}
