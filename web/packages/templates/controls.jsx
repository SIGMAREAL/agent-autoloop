import { useState, useEffect } from "react";
import { Button } from "@cloudflare/kumo/components/button";
import { Select } from "@cloudflare/kumo/components/select";
import { Input } from "@cloudflare/kumo/components/input";
import { Switch } from "@cloudflare/kumo/components/switch";
import { Table } from "@cloudflare/kumo/components/table";
import { Badge } from "@cloudflare/kumo/components/badge";
import { LayerCard } from "@cloudflare/kumo/components/layer-card";
import {
  ArrowClockwiseIcon,
  DownloadSimpleIcon,
  CopyIcon,
  UserIcon,
  UsersThreeIcon,
  TicketIcon,
  ClockCounterClockwiseIcon,
  ArrowRightIcon,
  CheckCircleIcon,
} from "@phosphor-icons/react";
import { Header } from "@maozai/ui";
import { download } from "./workbook.mjs";
const format = (v) =>
  v
    ? new Date(v).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "—";
const roles = { member: "普通成员", operations: "运营", developer: "开发", admin: "管理员" };
const mode = { allow: "开启", deny: "关闭", inherit: "恢复默认" };
const btn = (name, Icon, click, disabled = false, variant = "outline") => (
  <Button variant={variant} disabled={disabled} onClick={click}>
    {Icon && <Icon size={16} />}
    {name}
  </Button>
);
function History({ meta }) {
  if (!meta.history) return null;
  return (
    <aside className="desk-side">
      <h2>最近批次</h2>
      {meta.history.map((b) => (
        <a key={b.id} href={"/v/" + b.id} aria-current={meta.id === b.id ? "page" : undefined}>
          <b>{b.label || "未命名批次"}</b>
          <small>
            {format(b.at)} · {b.count} 个
          </small>
        </a>
      ))}
      {!meta.history.length && <p>创建成功后，批次会保存在这里。</p>}
    </aside>
  );
}
function InvitationDraft({ meta, draft, submit, busy }) {
  const [values, set] = useState({ batchLabel: "", prefix: "", note: "", count: "", maxUses: 1, ...draft });
  const invalid =
    !Number.isSafeInteger(+values.count) ||
    +values.count < 1 ||
    +values.count > 400 ||
    !Number.isSafeInteger(+values.maxUses) ||
    +values.maxUses < 1 ||
    !/^[A-Za-z0-9]{0,32}$/.test(values.prefix);
  const fields = [
    ["batchLabel", "批次名称", "例如 上海科技大学", 128],
    ["count", "生成数量", "1–400", 3],
    ["maxUses", "每码可用次数", "至少 1 次", 16],
    ["prefix", "前缀", "可选，英文字母和数字，自动转大写", 32],
    ["note", "备注", "可选，仅用于识别这批邀请码", 512],
  ];
  const ready = meta.status === "pending" && fields.every(([key]) => String(values[key]) === String(draft[key] ?? ""));
  if (["running", "uncertain"].includes(meta.status))
    return (
      <LayerCard className="desk-panel">
        {meta.status === "running" ? "正在创建，请稍后刷新查看结果。" : "请勿重复提交。"}
      </LayerCard>
    );
  return (
    <div className={meta.isolated ? "desk-single" : "desk-split"}>
      <LayerCard className="desk-panel">
        <div className="desk-line">
          <h2>{meta.rehearsal ? "试填邀请码" : ready ? "确认本次创建" : "创建邀请码"}</h2>
          <Badge variant="secondary">仅本人可管理</Badge>
        </div>
        <div className="desk-fields">
          {fields.map(([key, name, hint, max]) => (
            <label key={key} className={["count", "maxUses"].includes(key) ? "" : "wide"}>
              {name}
              <Input
                aria-label={name}
                placeholder={hint}
                maxLength={max}
                inputMode={["count", "maxUses"].includes(key) ? "numeric" : "text"}
                value={String(values[key])}
                onChange={(e) =>
                  set({ ...values, [key]: key === "prefix" ? e.target.value.toUpperCase() : e.target.value })
                }
              />
            </label>
          ))}
        </div>
        {values.count === "" ? (
          <p>先填要生成的数量。</p>
        ) : invalid ? (
          <p role="alert">数量限 1 至 400，每码至少可用一次。请检查前缀格式。</p>
        ) : (
          <div className="desk-summary">
            <TicketIcon size={22} />
            <span>
              生成 <b>{values.count}</b> 个码，每码 <b>{values.maxUses}</b> 次，合计可用{" "}
              <b>{(BigInt(+values.count) * BigInt(+values.maxUses)).toLocaleString()}</b> 次
            </span>
          </div>
        )}
        <div className="desk-line">
          <small>
            {meta.rehearsal
              ? "示例不能用于注册"
              : ready
                ? "确认后立即创建，有效至 " + format(meta.expires)
                : "修改后请先核对参数"}
          </small>
          <div className="desk-actions">
            {meta.status === "pending" && btn("取消", null, () => submit("cancel"), busy, "ghost")}
            {btn(
              meta.rehearsal ? "看示例" : ready ? (meta.sandbox ? "确认测试" : "确认创建") : "预览",
              ArrowRightIcon,
              () =>
                ready
                  ? submit("confirm")
                  : submit("preview", { ...values, count: +values.count, maxUses: +values.maxUses }),
              busy || invalid,
              "primary",
            )}
          </div>
        </div>
      </LayerCard>
      {meta.rehearsal ? (
        <LayerCard className="desk-panel">
          <h2>生成效果</h2>
          {meta.status === "sample" ? (
            <>
              <p>
                共 {draft.count} 个，每个可用 {draft.maxUses} 次。这里展示前 {Math.min(5, draft.count)} 个。
              </p>
              {Array.from({ length: Math.min(draft.count, 5) }, (_, i) => (
                <p key={i}>
                  <code>
                    {draft.prefix}示例-{i + 1}
                  </code>
                </p>
              ))}
            </>
          ) : (
            <p>填写后点「看示例」，可以反复调整。</p>
          )}
        </LayerCard>
      ) : (
        <History meta={meta} />
      )}
    </div>
  );
}
function state(r) {
  return r.status === "disabled"
    ? "已停用"
    : !r.status
      ? "未知"
      : r.uses >= r.maxUses
        ? "已用完"
        : r.uses > 0
          ? "使用中"
          : "未使用";
}
function Batch({ batch, meta, notify }) {
  const [filter, setFilter] = useState("all"),
    [q, search] = useState("");
  const rows = batch.rows,
    shown = rows.filter(
      (r) => (filter === "all" || state(r) === filter) && r.code.toLowerCase().includes(q.trim().toLowerCase()),
    );
  const uses = rows.reduce((n, i) => n + i.uses, 0),
    capacity = rows.reduce((n, i) => n + i.maxUses, 0);
  const left = rows.reduce((n, r) => n + (r.status === "active" ? Math.max(0, r.maxUses - r.uses) : 0), 0);
  async function copy(list) {
    try {
      await navigator.clipboard.writeText(list.map((v) => v.code).join("\n"));
      notify("已复制 " + list.length + " 个邀请码");
    } catch {
      notify("复制失败，请选择表格中的邀请码手动复制。");
    }
  }
  const label = meta.body.batchLabel || "邀请码";
  const valid = !batch.unavailable && rows.every((r) => r.status && Number.isFinite(r.uses));
  return (
    <>
      <div className="desk-line">
        <div>
          <h2>{label}</h2>
          <small>
            {batch.at ? "更新于北京时间 " + format(batch.at) : "暂未取得实时用量"}
            {meta.body.note ? " · " + meta.body.note : ""}
          </small>
        </div>
        <div className="desk-actions">
          {btn(
            shown.length === rows.length ? "复制全部" : "复制筛选结果",
            CopyIcon,
            () => copy(shown),
            !shown.length,
            "primary",
          )}
          {btn(
            "下载 Excel",
            DownloadSimpleIcon,
            async () => {
              try {
                await download(label, [
                  ["批次", "邀请码", "状态", "已用次数", "次数上限", "注册人数"],
                  ...shown.map((r) => [label, r.code, state(r), r.uses, r.maxUses, r.signups]),
                ]);
              } catch {
                notify("导出失败，请重试");
              }
            },
            !shown.length,
          )}
        </div>
      </div>
      <div className="desk-metrics">
        {[
          ["邀请码", rows.length, "个"],
          ["已用次数", valid ? uses : "—", "次"],
          ["剩余次数", valid ? left : "—", "次"],
          ["去重注册", batch.signups ?? "—", "人"],
        ].map(([k, v, u]) => (
          <LayerCard key={k}>
            <small>{k}</small>
            <div>
              <b>{v}</b> {u}
            </div>
          </LayerCard>
        ))}
      </div>
      {valid && (
        <div className="usage">
          <div style={{ width: Math.min(100, (uses * 100) / capacity) + "%" }} />
        </div>
      )}
      <LayerCard className="desk-table">
        <div className="desk-line">
          <div className="desk-actions">
            <Input
              aria-label="搜索邀请码"
              placeholder="搜索邀请码"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
            <Select
              aria-label="使用状态"
              value={filter}
              items={{ all: "全部状态", 未使用: "未使用", 使用中: "使用中", 已用完: "已用完", 已停用: "已停用" }}
              onValueChange={setFilter}
            />
          </div>
          <small>共 {shown.length} 个</small>
        </div>
        <div className="scroll">
          <Table aria-label="本批次邀请码">
            <Table.Header>
              <Table.Row>
                {["邀请码", "状态", "已用 / 上限", "注册人数", ""].map((t) => (
                  <Table.Head key={t}>{t}</Table.Head>
                ))}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {shown.map((r) => (
                <Table.Row key={r.code}>
                  <Table.Cell>
                    <code>{r.code}</code>
                    <span className="desk-mobile-copy">{btn("复制", CopyIcon, () => copy([r]), false, "ghost")}</span>
                  </Table.Cell>
                  <Table.Cell>
                    <span className="desk-state" data-active={r.status === "active"}>
                      {state(r)}
                    </span>
                  </Table.Cell>
                  <Table.Cell>
                    {r.uses ?? "—"} / {r.maxUses}
                  </Table.Cell>
                  <Table.Cell>{r.signups ?? "—"}</Table.Cell>
                  <Table.Cell>{btn("复制", CopyIcon, () => copy([r]), false, "ghost")}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
        {!shown.length && <p className="desk-empty">没有匹配的邀请码</p>}
      </LayerCard>
      <small>注册人数按有效账号去重，整批跨码去重。复制和下载仅包含当前筛选结果。</small>
    </>
  );
}
function Permissions({ matrix, preview, meta, submit, busy }) {
  const all = [...matrix.members, ...matrix.groups];
  const initial = preview?.after || all.find((v) => v.id === meta.focus) || all[0];
  const [kind, tab] = useState(initial?.kind || "group"),
    [selected, pick] = useState(initial?.id),
    [query, search] = useState("");
  const list = all.filter((v) => v.kind === kind && (v.name + v.id).toLowerCase().includes(query.trim().toLowerCase()));
  const who = list.find((v) => v.id === selected) || list[0];
  const choose = (change) => submit("preview", { kind, target: who.id, ...change });
  const history = kind === "log";
  return (
    <>
      {preview && meta.status === "pending" && (
        <LayerCard className="desk-confirm">
          <div>
            <small>
              待确认 · {preview.before.id.slice(-8)} · {preview.scope} · {format(meta.expires)} 前有效
            </small>
            <h2>
              {preview.before.name} ·{" "}
              {preview.permission
                ? preview.permission + " " + mode[preview.mode]
                : preview.before.role + " → " + preview.after.role}
            </h2>
            {preview.permission && (
              <p>
                {preview.before.enabled.includes(previewModeKey(matrix, preview)) ? "已开启" : "已关闭"} →{" "}
                {preview.after.enabled.includes(previewModeKey(matrix, preview)) ? "开启" : "关闭"}
              </p>
            )}
            {!!preview.after.roleOnly?.length && <p>包含 {preview.after.roleOnly.join("、")}</p>}
          </div>
          <div className="desk-actions">
            {btn("取消", null, () => submit("cancel"), busy)}
            {btn("确认变更", null, () => submit("confirm"), busy, "primary")}
          </div>
        </LayerCard>
      )}
      <div className="desk-tabs">
        {[
          ["member", "成员", UserIcon, matrix.members.length],
          ["group", "群聊", UsersThreeIcon, matrix.groups.length],
          ["log", "变更记录", ClockCounterClockwiseIcon, ""],
        ].map(([k, n, I, count]) => (
          <button
            key={k}
            aria-pressed={kind === k}
            onClick={() => {
              tab(k);
              search("");
              pick("");
            }}
          >
            <I size={16} />
            {n} {count}
          </button>
        ))}
      </div>
      {history ? (
        <LayerCard className="desk-panel">
          <h2>最近的页面与卡片操作</h2>
          {!matrix.log.length && <p>暂无变更记录</p>}
          {matrix.log.map((v, i) => (
            <div className="desk-right" key={i}>
              <div>
                <b>
                  {v.name} · {v.action}
                </b>
                <small>{v.scope}</small>
              </div>
              <small>{format(v.at)}</small>
            </div>
          ))}
        </LayerCard>
      ) : (
        <div className="desk-columns">
          <aside className="desk-side">
            <Input
              placeholder={kind === "group" ? "搜索群聊" : "搜索成员"}
              aria-label="搜索对象"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {list.map((v) => (
              <button key={v.id} aria-pressed={who?.id === v.id} onClick={() => pick(v.id)}>
                <span className="person">{v.name.slice(0, 1)}</span>
                <span>
                  <b>{v.name}</b>
                  <small>{v.role || v.enabled.length + " 项权限"}</small>
                </span>
              </button>
            ))}
          </aside>
          {who ? (
            <LayerCard className="desk-panel">
              <div className="desk-line">
                <div>
                  <h2>{who.name}</h2>
                  <small>
                    {kind === "member" ? "仅调整该成员的私聊权限" : "仅调整本群，所有角色生效"} · {who.id.slice(-8)}
                  </small>
                </div>
                {kind === "member" && (
                  <Select
                    aria-label="企业角色"
                    value={Object.keys(roles).find((k) => roles[k] === who.role)}
                    items={roles}
                    disabled={busy || meta.status === "pending"}
                    onValueChange={(role) => {
                      if (role && roles[role] !== who.role) choose({ role });
                    }}
                  />
                )}
              </div>
              {who.roleOnly?.length > 0 && <p>角色权限 · {who.roleOnly.join("、")}</p>}
              {Object.entries(matrix.permissions)
                .filter(([k]) => who.enabled.includes(k) || who.disabled.includes(k))
                .map(([k, label]) => {
                  const on = who.enabled.includes(k),
                    override = who.overrides?.allow.includes(k) || who.overrides?.deny.includes(k);
                  const blocked = busy || meta.status === "pending";
                  return (
                    <div className="desk-right" key={k}>
                      <div>
                        <b>{label}</b>
                        <small>{override ? "个人设置" : kind === "group" ? "群内共享" : "随角色和私聊默认设置"}</small>
                      </div>
                      <div className="desk-actions">
                        {override &&
                          btn(
                            "恢复默认",
                            null,
                            () => choose({ permission: k, mode: "inherit" }),
                            blocked || who.inactive,
                            "ghost",
                          )}
                        <Switch
                          aria-label={label}
                          checked={on}
                          disabled={blocked || (who.inactive && !on)}
                          onCheckedChange={() => choose({ permission: k, mode: on ? "deny" : "allow" })}
                        />
                      </div>
                    </div>
                  );
                })}
            </LayerCard>
          ) : (
            <p>没有匹配的对象</p>
          )}
        </div>
      )}
    </>
  );
}
function previewModeKey(matrix, p) {
  return Object.keys(matrix.permissions).find((k) => matrix.permissions[k] === p.permission);
}
export default function Controls({ screen, theme, logout, busy, load, answer }) {
  const {
    Notice: meta,
    InvitationDraft: draft,
    InvitationBatch: batch,
    AccessMatrix: matrix,
    ChangePreview: preview,
  } = screen.blocks;
  const [message, notify] = useState("");
  useEffect(() => {
    if (message) {
      const t = setTimeout(() => notify(""), 4000);
      return () => clearTimeout(t);
    }
  }, [message]);
  const submit = async (op, body) => {
    try {
      await answer({ op, rev: meta.rev, body });
      window.scrollTo(0, 0);
    } catch (e) {
      notify(
        e.status === 409
          ? "状态已变更，请核对最新内容。"
          : e.status === 400
            ? "请检查内容或重新选择。"
            : "暂时无法确认结果，请刷新核对。",
      );
    }
  };
  return (
    <>
      <Header
        theme={theme}
        name="助手"
        logout={logout}
        actions={btn("刷新", ArrowClockwiseIcon, () => load({}), busy, "ghost")}
      />
      <main className={"canvas desk " + (batch ? "" : "document")}>
        <h1>{meta.detail ? meta.detail.title : matrix ? "权限管理" : batch ? "批次详情" : "邀请码管理"}</h1>
        {meta.sandbox && <div className="desk-note">测试数据，仅用于核对流程，不能用于注册。</div>}
        {!batch && (meta.notice || meta.status === "expired") && (
          <div role="status" className="desk-note">
            {meta.status === "idle" && !meta.notice?.startsWith("未") && <CheckCircleIcon size={18} />}
            {meta.status === "expired" ? "确认已过期，请重新预览。" : meta.notice}
          </div>
        )}
        {message && (
          <div className="desk-toast" role="status">
            {message}
          </div>
        )}
        {meta.detail ? (
          <LayerCard className="desk-panel">
            {meta.detail.rows.map(([key, value], i) => (
              <div key={i} className="desk-line">
                <span>{key}</span>
                <b style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{value}</b>
              </div>
            ))}
            {meta.detail.note && <p>{meta.detail.note}</p>}
            {meta.status === "pending" && (
              <div className="desk-actions">
                {btn("取消", null, () => submit("cancel"), busy, "ghost")}
                {btn(meta.detail.confirm, null, () => submit("confirm"), busy, "primary")}
              </div>
            )}
          </LayerCard>
        ) : matrix ? (
          <Permissions key={meta.rev} {...{ meta, preview, matrix, submit, busy }} />
        ) : batch ? (
          <Batch {...{ meta, batch, notify }} />
        ) : (
          <InvitationDraft key={meta.rev} {...{ meta, submit, busy, draft }} />
        )}
      </main>
    </>
  );
}
