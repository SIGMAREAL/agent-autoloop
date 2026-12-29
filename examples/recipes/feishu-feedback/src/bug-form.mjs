import { createHash } from "node:crypto";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const plain = (content) => ({ tag: "plain_text", content });
const impacts = {
  blocked: "无法继续使用",
  limited: "功能受影响，仍能继续",
  visual: "显示或体验异常",
  unknown: "暂不确定",
};
const fields = [
  ["steps", "操作步骤", "在哪个页面，做了什么？", 500, true],
  ["actual", "实际现象", "发生了什么？有报错请写下提示。", 1000, true],
  ["impact", "影响程度", "请选择影响程度", 32, true],
  ["env", "系统和版本（选填）", "例如 macOS 15、App 版本号。不清楚可留空。", 120, false],
  ["expected", "预期结果（选填）", "原本希望看到什么？", 300, false],
];
const previewButton = "bug_submit_v1";
const liveButton = "bug_submit_live_v1";
export function bugForm({ preview = false } = {}) {
  const elements = fields.map(([name, label, placeholder, max_length, required]) => ({
    name,
    placeholder: plain(name === "impact" ? "影响程度（必选）" : placeholder),
    required,
    ...(name === "impact"
      ? {
          tag: "select_static",
          options: Object.entries(impacts).map(([value, title]) => ({ value, text: plain(title) })),
        }
      : {
          tag: "input",
          label: plain(label),
          label_position: "top",
          max_length,
          ...(required ? { input_type: "multiline_text", rows: 2, auto_resize: true } : {}),
        }),
  }));
  elements.push({
    tag: "button",
    type: "primary",
    name: preview ? previewButton : liveButton,
    form_action_type: "submit",
    text: plain(preview ? "试填验证（不建单）" : "提交 Bug"),
  });
  return {
    schema: "2.0",
    config: { update_multi: true, enable_forward: false },
    header: { template: "blue", title: plain(preview ? "【试填】Bug 反馈 · 不建单" : "提交 Bug") },
    body: {
      elements: [
        {
          tag: "div",
          text: plain(
            preview
              ? "仅验证表单。不会创建工单或启动修复。"
              : "每次填写一个问题。提交后自动查重并记录，请勿填写密码或个人信息。",
          ),
        },
        { tag: "form", name: "bug_report_v1", elements },
      ],
    },
  };
}
const toast = (type, content) => ({ toast: { type, content } });
export function submitBug(config, event, store) {
  const { context, operator, action } = event;
  if (![previewButton, liveButton].includes(action?.name)) return {};
  const group = config.dedicatedGroups?.find((row) => row.chatId === context?.open_chat_id);
  const form = group?.bugForm;
  if (
    !form ||
    action.name !== (form.preview ? previewButton : liveButton) ||
    event.app_id !== config.appId ||
    !/^om_[\w-]+$/.test(form.messageId) ||
    context.open_message_id !== form.messageId ||
    !/^ou_[\w-]+$/.test(operator?.open_id || "") ||
    !event.event_id ||
    action.tag !== "button"
  )
    return toast("error", "请使用 BUG反馈 群内的最新表单。");
  const values = {},
    gaps = [];
  for (const [name, label, , max, required] of fields) {
    const raw = action.form_value?.[name],
      value = typeof raw === "string" ? raw.trim() : "";
    if ((required && !value) || value.length > max || (name === "impact" && !Object.hasOwn(impacts, value)))
      gaps.push(label);
    if (value) values[name] = name === "impact" ? impacts[value] : value;
  }
  if (gaps.length) return toast("error", "请检查：" + gaps.join("、"));
  if (form.preview) return toast("success", "试填校验通过，未建单。");
  const text = [
    "Bug 反馈",
    ...fields.filter(([k]) => values[k]).map(([k, label]) => label.replace("（选填）", "") + "：" + values[k]),
  ].join("\n");
  const chat = group.chatId,
    reporter = hash(JSON.stringify([hash(chat), operator.open_id]));
  const time = Number(event.create_time) || Date.now();
  const id = hash(JSON.stringify([reporter, values, Math.floor(time / 60000)]));
  try {
    const saved = store.receive({
      chat_id: chat,
      chat_type: "group",
      message_id: "form_" + id,
      create_time: String(time),
      message_type: "text",
      content: JSON.stringify({ text }),
      formReporter: reporter,
    });
    return toast("success", saved ? "已收到，正在查重。" : "已收到同一份反馈，无需重复提交。");
  } catch {
    return toast("error", "暂未保存，请稍后重试。");
  }
}
