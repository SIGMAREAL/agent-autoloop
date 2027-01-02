import { arrivalSummary } from "./arrival.mjs";
import { readFileSync } from "node:fs";
import { local } from "./new-user-drag.mjs";
import { queryProductionData, validateReadQuery } from "./production-data.mjs";

// Inline the same SELECT as the restricted notification view, with no new grants.
export function historySQL({ petName, minute }) {
  const at = Date.parse(minute + ":00+08:00");
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(minute) ||
    !Number.isFinite(at) ||
    local(at).slice(0, 16) !== minute.replace("T", " ")
  )
    throw Error("invalid_history_time");
  if (typeof petName !== "string" || !petName.trim() || petName.length > 120 || /[\\$\x00-\x1F]/.test(petName))
    throw Error("invalid_pet_name");
  const name = petName.trim().replaceAll("'", "''");
  const source = readFileSync(new URL("../../../packages/pet-history.sql", import.meta.url), "utf8");
  const select = validateReadQuery(source.replace(/^CREATE OR REPLACE VIEW creation_push\.pet_history AS\s+/, ""));
  return validateReadQuery(`WITH targets AS (
 SELECT s.session_id FROM public.petwins_creation_sessions s
 WHERE lower(trim(s.pet_name))=lower('${name}')
 AND s.created_at>='${new Date(at).toISOString()}' AND s.created_at<'${new Date(at + 60000).toISOString()}'
 AND (s.session_id LIKE 'onboarding:%' OR EXISTS(SELECT FROM public.petwins_creation_workflow_runs w WHERE w.session_id=s.session_id) OR EXISTS(SELECT FROM public.petwins_web_creation_origins o WHERE o.session_id=s.session_id))
 AND s.session_id NOT LIKE 'pet-sync:%' AND s.phase IS DISTINCT FROM 'account_pet_local_sync_completed'
 AND NOT EXISTS (SELECT FROM public.petwins_creation_events e WHERE e.session_id=s.session_id AND e.metadata_json->>'skippedForAccountSync'='true')
 LIMIT 2)
 SELECT h.created_at,h.journey,h.status,h.created_total,h.prior_created,h.created_day,h.ordinal,h.owned_total,
 (SELECT count(*) FROM public.petwins_creation_sessions a WHERE a.user_id=h.user_id
 AND lower(trim(a.pet_name))=lower(trim(h.pet_name))) same_name,
 CASE WHEN h.ordinal IS NOT NULL THEN (SELECT count(*) FROM public.petwins_creation_sessions a WHERE a.user_id=h.user_id
 AND a.device_id=h.device_id AND a.local_pet_id=h.local_pet_id) END linked_sessions
 FROM targets t LEFT JOIN (${select}) h USING(session_id)`);
}

export function historyLabel(row) {
  const valid = (n) => Number.isSafeInteger(n) && n >= 0;
  if (![row.created_total, row.prior_created, row.created_day, row.owned_total].every(valid)) return null;
  const which =
    valid(row.ordinal) && row.ordinal > 0 && row.ordinal <= row.created_total
      ? "本人创建的第 " + row.ordinal + " 只"
      : "此前已创建 " + row.prior_created + " 只";
  return which + " · 当前拥有 " + row.owned_total + " 只 · 当日新增 " + row.created_day + " 只";
}
export async function historyReport(config, args, signal, query = queryProductionData) {
  const r = await query(config, { sql: historySQL(args), limit: 2 }, signal);
  if (!r.complete || r.error || !Array.isArray(r.rows)) throw Error("incomplete_pet_history");
  if (r.rows.length !== 1) return { status: r.rows.length ? "ambiguous" : "missing" };
  const row = r.rows[0],
    label = historyLabel(row);
  if (!label) return { status: "unavailable" };
  const link =
    row.ordinal && Number.isSafeInteger(row.linked_sessions)
      ? "同设备同一宠物关联 " + row.linked_sessions + " 条会话"
      : "未唯一关联正式宠物，不能判断是否重复创建";
  const { created_total, prior_created, created_day, owned_total, ordinal, same_name, linked_sessions } = row;
  const { lines, title } = arrivalSummary(row);
  return {
    status: "matched",
    counts: { created_total, prior_created, created_day, owned_total, ordinal, same_name, linked_sessions },
    day: args.minute.slice(0, 10),
    summary:
      label +
      "。本人累计创建 " +
      row.created_total +
      " 只。同名会话 " +
      row.same_name +
      " 条，" +
      link +
      "。" +
      [title, ...lines].filter(Boolean).join("。"),
    basis: "按正式宠物记录排序，含已删除。当前拥有不含已删除，含其他人创建的宠物。会话可含重试与同步。",
  };
}
