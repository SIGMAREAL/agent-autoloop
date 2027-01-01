import { capture } from "../../platforms/core/review-feed.mjs";
import { output } from "../../platforms/core/policy.mjs";
import { messageView, reportView } from "../../packages/a2ui/design.mjs";

// One call corresponds to one backend outbox row. Never fan out, mint links or retry here.
export async function deliver(config, event, id, send) {
  const adapter = await output(config);
  if (!adapter.post) throw Error("unsupported_notification_channel");
  const routes = config.routes?.[event.type];
  if (!Array.isArray(routes) || !routes.includes(id) || !Object.hasOwn(config.destinations, id))
    throw Error("destination_denied");
  const target = config.destinations[id];
  if (typeof event.title !== "string" || !event.title.trim() || typeof event.message !== "string")
    throw Error("invalid_notification");
  if (event.url !== undefined) {
    let u;
    try {
      u = new URL(event.url);
    } catch {
      throw Error("invalid_admin_url");
    }
    if (
      u.protocol !== "https:" ||
      u.origin !== config.adminOrigin ||
      u.username ||
      u.password ||
      u.href !== event.url ||
      /[()<>]/.test(event.url)
    )
      throw Error("invalid_admin_url");
  }
  const metrics = event.metrics;
  if (["daily", "weekly"].includes(event.type) && (!event.url || !metrics)) throw Error("report_required");
  if (
    metrics !== undefined &&
    (!Array.isArray(metrics) ||
      !metrics.length ||
      metrics.length > 7 ||
      metrics.some((m) => typeof m.label !== "string" || !m.label || !["string", "number"].includes(typeof m.value)))
  )
    throw Error("invalid_metrics");
  const view = metrics
    ? reportView(event.title, event.message, null, [
        {
          component: "MetricStrip",
          payload: { items: metrics, ...(event.subtitle ? { subtitle: event.subtitle } : {}) },
        },
      ])
    : messageView(event.title, event.message);
  const trace = {
    id: event.id,
    event: "send",
    scope: id,
    type: event.type,
    title: event.title,
    text: event.message,
    metrics: event.metrics,
  };
  try {
    await adapter.post(target, view, event.url, send);
    void capture(config, { ...trace, result: "ok" });
  } catch (error) {
    void capture(config, { ...trace, result: "failed", error: String(error) });
    throw error;
  }
}
