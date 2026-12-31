import { saveSchools } from "./school-labels.mjs";
import { local, statsWindow } from "./new-user-drag.mjs";
import { reportCards, reportTable } from "./operations-view.mjs";
import { queryProductionData } from "./production-data.mjs";

export function invitationRequest(args, labels, now = new Date().toISOString()) {
  const requested = args.invitationCodes === "configured" ? Object.keys(labels) : args.invitationCodes;
  if (!Array.isArray(requested) || !requested.length || requested.length > 50) throw Error("invitation_codes_required");
  const codes = new Set();
  for (const input of requested) {
    const matches = Object.keys(labels).filter((code) => labels[code] === input || labels[code] === input + "猫协");
    for (const code of matches.length ? matches : [input.trim().toUpperCase()]) {
      if (!/^[A-Z0-9]{1,64}$/.test(code)) throw Error("invalid_invitation_code");
      codes.add(code);
    }
  }
  if (codes.size > 50) throw Error("invitation_code_limit");
  const range = args.days === undefined && !args.from && !args.to ? {} : statsWindow(args, now);
  return { codes: [...codes], ...range };
}

export function invitationQuery(args, labels, web = false) {
  const { codes, from, to } = invitationRequest(args, labels);
  // Only canonical ASCII codes and ISO timestamps generated above enter this fixed read.
  // A multi-use code stays active after redemption. Its last-user field loses earlier accounts.
  const metrics = `count(redemption) AS uses, count(DISTINCT id) AS accounts,
    count(redemption) FILTER (WHERE guest) AS guest_uses,
    count(DISTINCT id) - count(DISTINCT id) FILTER (WHERE context IS DISTINCT FROM 'first_pet_bootstrap') AS creation_only,
    count(DISTINCT id) FILTER (WHERE signup) AS signups,
    count(DISTINCT id) FILTER (WHERE signup IS NOT FALSE) - count(DISTINCT id) FILTER (WHERE signup) AS unverified,
    count(DISTINCT id) FILTER (WHERE context = 'first_pet_bootstrap') AS at_creation`;
  const sql = `${invitationHits(codes, from, to)}  ), per_code AS (
    SELECT code,ord,found,${metrics} FROM hits GROUP BY code,ord,found
  ), totals AS (SELECT ${metrics} FROM hits)
  SELECT current_timestamp AS at,(SELECT to_jsonb(t) FROM totals t) AS totals,
    (SELECT jsonb_agg(to_jsonb(p)-'ord' ORDER BY ord) FROM per_code p) AS invitations,
    COALESCE((SELECT jsonb_agg(to_jsonb(d)) FROM (
      SELECT code,id,registered,redeemed,context,signup,name,phone,email FROM hits WHERE ${web ? "redemption IS NOT NULL" : "id IS NOT NULL"}
      ORDER BY redeemed DESC,code,id LIMIT ${web ? 10001 : 501}
    ) d),'[]'::jsonb) AS details`;
  return { codes, from, to, sql };
}

export async function queryInvitations(dir, config, args, signal, binding) {
  if (!dir) throw Error("invalid_detail_scope");
  const labels = config.invitationLabels ?? {};
  const { codes, from, to, sql } = invitationQuery(args, labels);
  const response = await queryProductionData(config, { sql, limit: 1 }, signal);
  const data = response.rows?.[0];
  if (!response.complete || data?.invitations?.length !== codes.length || !Array.isArray(data.details))
    throw Error("invitation_query_unavailable");
  if (binding) {
    if (
      data.invitations.some((i) => !i.found) ||
      codes.some((code) => !Object.hasOwn(binding.pairs, code)) ||
      Object.keys(binding.pairs).length !== codes.length
    )
      throw Error("invitation_not_found");
    saveSchools(binding.db, labels, binding.text, binding.pairs);
  }
  return invitationReport(
    dir,
    { ...labels, ...binding?.pairs },
    { ...data, from, to, bound: binding ? codes.length : 0 },
  );
}

export function invitationReport(dir, labels, { at, from, to, totals, invitations, details, bound = 0 }) {
  const period = from
    ? "北京时间 " + local(from) + " 至 " + local(to) + "（按用码时间，不含结束时刻）"
    : "累计至北京时间 " + local(at);
  const channels = invitations
    .map((i) => ({ ...i, label: labels[i.code] || "" }))
    .sort((a, b) => b.signups - a.signups || b.accounts - a.accounts || Number(b.found) - Number(a.found));
  const countingMethod =
    "按合并后的有效账号去重，合计跨邀请码统一去重。按注册与首次登录记录或授权回调核实注册用码，排除登录用码、创建宠物时补填、测试账号和临时访客。";
  const hasPending = channels.some((i) => i.unverified > 0);
  const sections = [
    reportTable(
      "各渠道用码情况",
      ["渠道", "邀请码", "用码次数", "用过码的注册账号", "注册时填码人数", ...(hasPending ? ["待核验"] : [])],
      channels.map((i) => [
        i.label || "未标注",
        i.code,
        ...(i.found ? [i.uses, i.accounts, i.signups] : ["未找到", "—", "—"]),
        ...(hasPending ? [i.found ? i.unverified : "—"] : []),
      ]),
    ),
  ];
  const single = channels.length === 1;
  const subject = single && channels[0].label ? channels[0].label + " · " : "";
  const code = single ? "这个码" : "这些码";
  const summary = [
    `${subject}${totals.accounts} 个已注册账号用过${code}，其中 ${totals.signups} 人在注册时填码` +
      (totals.creation_only ? `，另 ${totals.creation_only} 人只在创建宠物时填码。` : "。"),
    ...(totals.guest_uses
      ? [`共用码 ${totals.uses} 次，其中 ${totals.guest_uses} 次是访客用码，不计入注册人数。`]
      : []),
    ...(totals.unverified ? [`待核验 ${totals.unverified} 人，暂未计入注册人数。`] : []),
    ...(!single ? ["跨邀请码去重，同一账号在合计中只算一次。"] : []),
  ];
  if (bound) summary.unshift(`已在本群保存 ${bound} 组学校与邀请码的对应关系。`);
  if (channels.every((i) => !i.found)) summary.splice(0, summary.length, "未找到对应的邀请码，无法统计注册人数。");
  else if (channels.some((i) => !i.found)) summary.push("未找到的邀请码不计入合计。");
  if (details.length > 500) summary.push("明细超过 500 条，请指定更短的时段或单个邀请码查询明细。");
  else if (details.length)
    sections.push(
      reportTable(
        "绑定账号明细",
        ["渠道", "邀请码", "使用环节", "昵称", "注册时间", "用码时间", "手机号", "邮箱", "用户 ID"],
        details.map((d) => [
          labels[d.code] || "未标注",
          d.code,
          d.signup
            ? "注册时填码"
            : d.context === "auth"
              ? d.signup === false
                ? "登录时用码"
                : "待核验"
              : d.context === "first_pet_bootstrap"
                ? "创建宠物时填码"
                : d.context || "其他",
          d.name,
          local(d.registered),
          local(d.redeemed),
          d.phone,
          d.email,
          d.id,
        ]),
      ),
    );
  return {
    at,
    from,
    to,
    totals,
    countingMethod,
    bound,
    invitations: channels,
    uiCards: reportCards(dir, "邀请码使用与注册", period, summary.join("\n"), sections),
  };
}

function invitationHits(codes, from, to, usage = false) {
  return `WITH wanted AS (
    SELECT code, ord FROM unnest(ARRAY[${codes.map((c) => "'" + c + "'").join(",")}]) WITH ORDINALITY AS w(code,ord)
  ), hits AS (
    SELECT w.code, w.ord, c.id IS NOT NULL AS found,${usage ? "c.status," : ""} r.id AS redemption, r.redeemed_at AS redeemed, r.context,
      u.id, u.created_at AS registered, u.display_name AS name, u.phone, u.email,
      CASE WHEN u.id IS NULL AND r.id IS NOT NULL THEN EXISTS (
        SELECT 1 FROM public.petwins_users g WHERE g.id=public.petwins_invitation_canonical_user(r.user_id)
          AND g.primary_provider='cat-fixture'
      ) ELSE false END AS guest,
      CASE WHEN r.context = 'auth' THEN v.signup ELSE false END AS signup
    FROM wanted w LEFT JOIN public.petwins_invitation_codes c ON c.code=w.code
    LEFT JOIN public.petwins_invitation_redemptions r ON r.invitation_code_id=c.id
      ${from ? "AND r.redeemed_at >= '" + from + "'::timestamptz AND r.redeemed_at < '" + to + "'::timestamptz" : "AND r.redeemed_at < current_timestamp"}
    LEFT JOIN petwins_invitation_reports.registration v ON v.redemption_id=r.id
    LEFT JOIN public.petwins_users u ON u.id=public.petwins_invitation_canonical_user(r.user_id)
      AND u.primary_provider IS DISTINCT FROM 'cat-fixture'
      AND u.account_state='active' AND u.deleted_at IS NULL AND u.merged_into_user_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM public.petwins_analytics_user_flags f WHERE f.user_id IN (r.user_id,u.id) AND f.is_test)
`;
}
export async function batchUsage(config, codes) {
  if (!codes.length || codes.length > 400 || codes.some((v) => !/^[a-zA-Z0-9_-]{1,64}$/.test(v.code)))
    throw Error("invalid_batch");
  const sql =
    invitationHits(
      codes.map((v) => v.code),
      undefined,
      undefined,
      true,
    ) +
    `), counts AS (
 SELECT code,ord,max(status) as status,GREATEST(count(redemption),case when max(status)='used' then 1 else 0 end) AS uses,
 count(distinct id) filter(where signup) as signups FROM hits GROUP BY code,ord)
 SELECT current_timestamp AS at,(select count(distinct id) from hits where signup) as signups,jsonb_agg(to_jsonb(counts) order by ord) AS items FROM counts`;
  const result = await queryProductionData(config, { sql, limit: 1 });
  const data = result.rows[0];
  if (!result.complete || data.items?.length !== codes.length) throw Error("usage_unavailable");
  return { at: data.at, signups: data.signups, rows: codes.map((c, i) => ({ ...c, ...data.items[i] })) };
}
