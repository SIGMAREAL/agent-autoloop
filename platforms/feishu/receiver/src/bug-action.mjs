import { createHash } from "node:crypto";
const hash = (value) => createHash("sha256").update(value).digest("hex");
export async function confirmAction(event, config, forward) {
  const { context, operator, action } = event;
  if (!["ops_bug_confirm", "ops_bug_cancel"].includes(action?.name)) return {};
  const chat = context?.open_chat_id,
    ref = context?.open_message_id;
  if (
    event.app_id !== config.appId ||
    !event.event_id ||
    !config.dedicatedGroups?.some((g) => g.chatId === chat) ||
    !/^om_[\w-]+$/.test(ref) ||
    !/^ou_[\w-]+$/.test(operator?.open_id) ||
    action.tag !== "button"
  )
    return {};
  const cancel = action.name === "ops_bug_cancel";
  const { impact, relation, note } = action.form_value || {};
  try {
    await forward({
      schema: "ops.confirm.v1",
      deliveryId: hash(event.event_id),
      source: { conversationId: hash(chat) },
      actor: operator.open_id,
      ref,
      choice: cancel ? "cancel" : "confirm",
      info: cancel ? {} : { impact, relation, note },
    });
    return { toast: { type: "success", content: cancel ? "已取消" : "已确认，演练未建单。" } };
  } catch {
    return { toast: { type: "error", content: "仅提交人可确认一次，请检查卡片状态和补充内容。" } };
  }
}

export async function privateAction(event, config, owner, forward) {
  const { operator, action, context } = event;
  const { control, rev, choice } = action?.value || {};
  const user = operator?.open_id;
  if (
    !config.memberDirect?.tenantKey ||
    event.app_id !== config.appId ||
    !event.event_id ||
    (operator?.tenant_key ?? event.tenant_key) !== config.memberDirect.tenantKey ||
    (event.tenant_key && event.tenant_key !== config.memberDirect.tenantKey) ||
    !/^ou_[\w-]+$/.test(user) ||
    !/^om_[\w-]+$/.test(context?.open_message_id) ||
    action?.tag !== "button" ||
    !/^[a-f0-9]{64}$/.test(control) ||
    !/^[a-f0-9]{32}$/.test(rev) ||
    !["confirm", "cancel"].includes(choice)
  )
    return {};
  try {
    await forward({
      schema: "ops.control.v1",
      deliveryId: hash(event.event_id),
      source: { conversationId: hash(user), ...(user === owner ? {} : { memberUser: user }) },
      ref: context.open_message_id,
      control,
      rev,
      choice,
    });
    return { toast: { type: "info", content: "已提交，请查看原卡片状态。" } };
  } catch {
    return { toast: { type: "error", content: "请从原私聊打开管理页核对最新状态。" } };
  }
}
