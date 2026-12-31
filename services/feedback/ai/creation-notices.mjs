import { createHash } from "node:crypto";
import { cardLayout } from "@agent-autoloop/a2ui/design";
import { local, systemVersion } from "./new-user-drag.mjs";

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

const clock = "floor(extract(epoch from now())*1000)::bigint cutoff";
export function creationQuery(watch) {
  if (!watch) return `SELECT ${clock}`;
  const { started, cursor } = watch;
  if (!Number.isSafeInteger(started) || !Number.isSafeInteger(cursor)) throw Error("invalid_checkpoint");
  // Overlap transactions crossing a poll boundary. Account sync can start with the same phase as a creation.
  return `SELECT ${clock},coalesce(jsonb_agg(q ORDER BY q.created_at),'[]'::jsonb) items FROM (
 SELECT s.session_id,s.status,s.created_at,s.completed_at,s.pet_name,
 coalesce(nullif(s.approved_breed,''),s.breed) breed,a.app_version,a.platform,a.os
 FROM public.petwins_creation_sessions s
 LEFT JOIN LATERAL (
   SELECT app_version,platform,properties_json#>>'{session,identity,osVersion}' os
   FROM public.petwins_app_analytics_events
   WHERE device_id=s.device_id AND device_id<>'' AND event_type='app.process_heartbeat'
   AND received_at BETWEEN s.created_at-interval '60 minutes' AND s.created_at+interval '5 minutes'
   ORDER BY received_at DESC LIMIT 1
 ) a ON true
 WHERE s.created_at>=to_timestamp(${started}/1000.0)
 AND greatest(s.created_at,s.updated_at,s.completed_at)>=to_timestamp(${cursor - 120000}/1000.0)
 AND NOT EXISTS (SELECT 1 FROM public.petwins_analytics_user_flags f WHERE f.user_id=s.user_id AND f.is_test)
 AND s.session_id NOT LIKE 'pet-sync:%' AND s.phase IS DISTINCT FROM 'account_pet_local_sync_completed'
 AND NOT EXISTS (SELECT 1 FROM public.petwins_creation_events e WHERE e.session_id=s.session_id AND e.metadata_json->>'skippedForAccountSync'='true')
 AND (s.session_id LIKE 'onboarding:%' OR EXISTS (SELECT 1 FROM public.petwins_creation_workflow_runs w WHERE w.session_id=s.session_id)
 OR EXISTS (SELECT 1 FROM public.petwins_web_creation_origins o WHERE o.session_id=s.session_id))
 ) q`;
}

export async function pollCreations({ db, pin, read, send }) {
  db.exec(`CREATE TABLE IF NOT EXISTS watch(id INTEGER PRIMARY KEY CHECK(id=1),pin TEXT,started INTEGER,cursor INTEGER);
 CREATE TABLE IF NOT EXISTS cards(key TEXT PRIMARY KEY,ref TEXT,status TEXT,attempt INTEGER)`);
  const watch = db.prepare("SELECT * FROM watch").get();
  if (watch && watch.pin !== pin) throw Error("invalid_state_binding");
  const result = await read(creationQuery(watch));
  const { cutoff, items } = result.rows?.[0] ?? {};
  if (
    result.readOnly !== true ||
    result.complete !== true ||
    !Number.isSafeInteger(cutoff) ||
    (watch && !Array.isArray(items))
  )
    throw Error("creation_query_failed");
  if (!watch) {
    db.prepare("INSERT INTO watch VALUES(1,?,?,?)").run(pin, cutoff, cutoff);
    return { activated: true, cutoff };
  }
  let sent = 0,
    updated = 0,
    held = 0,
    errors = 0;
  for (const row of items) {
    const key = createHash("sha256")
      .update(pin + "\0" + row.session_id)
      .digest("hex")
      .slice(0, 40);
    const prior = db.prepare("SELECT * FROM cards WHERE key=?").get(key);
    if (prior?.status === row.status) continue;
    // Persist the first attempt before sending. Do not re-send an ambiguous delivery after the deduplication window.
    if (!prior) db.prepare("INSERT INTO cards(key,attempt) VALUES(?,?)").run(key, cutoff);
    else if (!prior.ref && cutoff - prior.attempt > 50 * 60000) {
      held++;
      continue;
    }
    try {
      const payload = { ...creationView(row), key };
      const ref = await send({ ...payload, ref: prior?.ref ?? null });
      if (!ref || (prior?.ref && ref !== prior.ref)) throw Error("missing_receipt");
      if (prior && !prior.ref) {
        // A deduplicated retry can return the original receipt without replacing its stale contents.
        db.prepare("UPDATE cards SET ref=? WHERE key=?").run(ref, key);
        if ((await send({ ...payload, ref })) !== ref) throw Error("missing_update_receipt");
      }
      db.prepare("UPDATE cards SET ref=?,status=? WHERE key=?").run(ref, row.status, key);
      if (prior?.ref) updated++;
      else sent++;
    } catch {
      errors++;
    }
  }
  if (errors) throw Error("creation_delivery_failed");
  db.prepare("UPDATE watch SET cursor=?").run(cutoff);
  return { sent, updated, held, cutoff };
}
