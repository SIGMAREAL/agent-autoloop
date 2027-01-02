import { arrivalSummary, duration } from "../../feedback/ai/arrival.mjs";
import { creationDrafts } from "../../../packages/a2ui/creation-actions.mjs";
import { createHash } from "node:crypto";
import { cardLayout } from "../../../packages/a2ui/design.mjs";
import { local, systemVersion, channelName, channelCode } from "../../feedback/ai/new-user-drag.mjs";
import { historyLabel } from "../../feedback/ai/pet-history.mjs";
import { referenceFor } from "./reference.mjs";

const states = new Map([
  ["running", ["正在创建", "info"]],
  ["completed", ["云端创建完成", "success"]],
  ["failed", ["创建失败", "error"]],
  ["partial_failed", ["部分创建失败", "warning"]],
  ["cancelled", ["创建已取消", "muted"]],
  ["canceled", ["创建已取消", "muted"]],
]);
const display = (v) =>
  String(v ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48) || "未上报";
const provider = new Map([
  ["wechat", "微信"],
  ["web_wechat", "微信"],
  ["google", "Google"],
]);
const join = (...items) => items.filter(Boolean).join("  ·  ");
function accountLabel(row) {
  const login = row.login_provider || row.provider;
  const id = row.login_identifier?.trim() || "";
  if (login === "phone") return /^[+]?[0-9]{6,15}$/.test(id) ? id : "手机号未提供";
  if (["apple", "web_apple", "email"].includes(login)) {
    const address = /^[^\s@]+@[^\s@]+$/.test(id) ? id : "邮箱未提供";
    return login === "email" ? address : join("Apple", address);
  }
  return provider.get(login) || "登录方式未上报";
}
function accountAvatar(url) {
  if (
    typeof url !== "string" ||
    !/^https:\/\/thirdwx\.qlogo\.cn\/mmopen\/[A-Za-z0-9_-]{1,32}\/[A-Za-z0-9_-]{1,512}\/132$/.test(url)
  )
    return {};
  return {
    avatarId: createHash("sha256").update(url).digest("hex"),
    avatar: () => fetch(url, { redirect: "error", signal: AbortSignal.timeout(4000) }),
  };
}
function failure(r) {
  const stage = new Map([
    ["native_creation", "客户端创建"],
    ["appearance", "外观加载"],
    ["runtime", "桌面启动"],
    ["runtime_resources", "渲染资源"],
    ["generating_images", "图片生成"],
    ["creation_native_job_failed", "客户端创建"],
  ]);
  const code = typeof r.error_code === "string" && /^[a-zA-Z0-9_]{1,64}$/.test(r.error_code) ? r.error_code : null;
  const reason =
    code === "reference_asset_missing"
      ? "参考图缺失"
      : code?.includes("timeout")
        ? "等待超时"
        : code?.includes("renderer")
          ? "渲染器启动失败"
          : code?.includes("appearance")
            ? "外观准备失败"
            : code?.includes("native_creation")
              ? "客户端创建失败"
              : code?.includes("runtime")
                ? "桌面准备失败"
                : "请查看后台错误详情";
  return join(stage.get(r.step) || stage.get(r.phase) || "创建异常", reason, code);
}
function progress(r) {
  const total = Number(r.image_total),
    done = Number(r.image_completed);
  if (!(total > 0) || r.image_completed == null) return "图片生成  ·  进度未上报";
  const ratio = Math.max(0, Math.min(1, done / total)),
    bars = Math.floor(ratio * 10);
  return join(
    "▰".repeat(bars) + "▱".repeat(10 - bars),
    done + "/" + total + " 张",
    Math.floor(ratio * 100) + "%",
    r.image_failed > 0 ? "失败 " + r.image_failed + " 张" : null,
  );
}
export function creationView(row) {
  const [cloud, baseTone] = states.get(row.status) ?? states.get("running");
  const arrival = arrivalSummary(row);
  const status = arrival.title ?? cloud;
  const tone = row.status === "completed" ? (arrival.tone ?? baseTone) : baseTone;
  const start = local(row.created_at),
    registered = row.registered_at ? local(row.registered_at) : null;
  const c = cardLayout("operations", (row.replay ? "【历史回放】" : "") + display(row.pet_name) + " · " + status);
  const column = (id, top, bottom) =>
    c.node(id, "Column", { children: [c.text(id + "_top", top), c.text(id + "_sub", bottom, "caption")] });
  const line = (id, ...children) => c.children.push(c.node(id, "Row", { children: children.filter(Boolean) }));
  const reference = referenceFor(row);
  const age = registered ? (registered.slice(0, 10) === start.slice(0, 10) ? "新用户" : "老用户") : "注册时间未上报";
  const account = accountAvatar(row.avatar_url);
  const source = channelName(channelCode(row.distribution));
  const basis = row.basis === "account" ? "最近登录" : row.basis === "device" ? null : "主账号";
  line(
    "profile",
    account.avatar &&
      c.node("avatar", "Image", { variant: "avatar", url: "urn:petwins:account-avatar", description: "用户头像" }),
    column(
      "summary",
      (account.avatar ? "" : "🐾  ") + accountLabel(row),
      join(basis, age, registered && registered.slice(0, 16) + " 注册"),
    ),
  );
  line(
    "pet",
    reference &&
      c.node("photo", "Image", {
        variant: "avatar",
        url: "urn:petwins:creation-reference",
        description: "用户上传的参考图",
      }),
    column(
      "petInfo",
      join(
        display(row.breed),
        historyLabel(row) ?? (row.prior == null ? null : row.prior ? "再次创建申请（曾发起过）" : "首次创建申请"),
      ),
      progress(row),
    ),
  );
  const use =
    row.signup === true
      ? "注册用码"
      : row.context === "first_pet_bootstrap"
        ? "创建时补填"
        : row.signup === false
          ? "注册后用码"
          : "用码时间未核实";
  line(
    "attribution",
    column(
      "invitation",
      row.code ? display(row.code) : "无用码记录",
      row.code ? join(row.batch && display(row.batch), use) : "邀请码",
    ),
    column(
      "device",
      systemVersion(display(row.os), row.platform),
      join(source === "未上报" ? "渠道未上报" : display(source) + "安装", "App " + display(row.app_version)),
    ),
  );
  c.children.push(c.node("rule", "Divider"));
  const end = row.completed_at ? local(row.completed_at) : null;
  line(
    "time",
    column("start", start, "创建时间（北京）"),
    column(
      "end",
      end ? duration(row.created_at, row.completed_at) : "—",
      end ? "云端结束于 " + (end.slice(0, 10) === start.slice(0, 10) ? end.slice(11) : end) : "耗时",
    ),
  );
  if (arrival.lines.length) c.children.push(c.text("arrival", arrival.lines.join("\n")));
  if (baseTone === "error" || baseTone === "warning") c.children.push(c.text("failure", failure(row)));
  if (row.first_drag || baseTone === "success")
    c.children.push(
      c.text(
        "drag",
        row.first_drag
          ? join("该设备已拖拽 " + row.drag_count + " 次", "首次 " + local(row.first_drag).slice(5, 16))
          : "该设备尚无创建后拖拽",
      ),
    );
  const buttons = [];
  if (typeof row.session_id === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9_:-]{0,196}$/.test(row.session_id))
    buttons.push(
      c.link(
        "details",
        "查看时间线",
        "https://admin.petwins.site/admin/pet-creations/" + encodeURIComponent(row.session_id),
        true,
      ),
    );
  if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(row.user_id))
    buttons.push(c.link("user", "查看用户", "https://admin.petwins.site/admin/users/" + row.user_id));
  const draft = arrival.issue ?? (["failed", "partial_failed"].includes(row.status) ? "creation" : undefined);
  if (draft) buttons.push(c.link("draft", "起草 Bug", creationDrafts[draft]));
  if (buttons.length) line("links", ...buttons);
  return {
    view: c.view(),
    tone,
    ...account,
    reference,
    referenceId: reference ? row.reference_key.slice(-68, -4) : undefined,
  };
}
