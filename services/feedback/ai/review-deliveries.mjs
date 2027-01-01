import { hash } from "../../../platforms/core/rbac.mjs";
import { accept } from "./realtime.mjs";

// Observe existing direct sends without taking over the outbox, reading webhook configuration or sending a second notification.
export async function observeDeliveries(db, query) {
  const last = db
    .prepare("SELECT max(at) at FROM review_stream WHERE event='send' AND json_extract(data,'$.platform')='wecom'")
    .get().at;
  const from = new Date(Math.max(Date.now() - 30 * 86400000, (last || Date.now() - 86400000) - 60000)).toISOString();
  let cursor = "",
    total = 0;
  for (;;) {
    const data = await query({
      sql: `SELECT d.id,d.task_id,d.channel,d.status,d.created_at,d.error_message,t.title,t.message,t.type
 FROM public.petwins_ops_notification_deliveries d JOIN public.petwins_ops_notification_tasks t ON t.id=d.task_id
 WHERE d.created_at >= '${from}'::timestamptz AND d.channel IN ('wechat_work','wechat_work_morph_review')
 ${cursor} ORDER BY d.created_at,d.id`,
      limit: 1000,
    });
    if (!Array.isArray(data.rows)) throw Error("delivery_page_unavailable");
    for (const d of data.rows)
      accept(db, {
        platform: "wecom",
        route: "wecom",
        event: "send",
        id: hash(JSON.stringify(["wecom", d.task_id, d.channel])),
        card: String(d.id),
        scope: hash("wecom:" + d.channel),
        at: Date.parse(d.created_at),
        result: d.status === "success" ? "ok" : "failed",
        rights: ["notify"],
        title: d.title,
        text: d.message,
        type: d.type,
        error: d.error_message,
      });
    total += data.rows.length;
    if (data.complete) return total;
    const last = data.rows.at(-1);
    if (
      !last ||
      !/^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(last.created_at) ||
      !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(last.id)
    )
      throw Error("delivery_cursor_invalid");
    const next = "AND (d.created_at,d.id) > ('" + last.created_at + "'::timestamptz,'" + last.id + "'::uuid)";
    if (next === cursor) throw Error("delivery_cursor_stalled");
    cursor = next;
  }
}
