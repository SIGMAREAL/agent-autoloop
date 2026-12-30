// Keep source names, job identifiers, trace IDs, and error text inside the reader.
const render = {
  "render:integrity": "资源字节数或摘要与清单不符，绑定已中止",
  "render:resourceMissing": "交付清单与运行时资源不匹配",
  "render:materialBinding": "模型材质与外观配置不兼容",
  "render:uvMismatch": "遮罩纹理坐标与模型顶点不匹配",
  "render:loadFailed": "外观准备失败，未取得具体校验错误",
  "render:incompleteFrame": "同一代模型至少三次出帧未收齐可见网格的绘制回执",
};
export function playback(f, scope) {
  if (Object.hasOwn(render, f.operation) && ["creation", "onboarding", "interaction", "performance"].includes(scope))
    return { detail: render[f.operation], level: "boundary", render: true };
  if (!["interaction", "performance"].includes(scope) || !/^([a-f0-9]{32})$/i.test(f.traceId)) return;
  const p = f.playback;
  if (!p || !/^[a-f0-9]{16}$/i.test(p.spanId) || !Number.isInteger(p.frames) || p.frames < 1 || p.frames > 65535)
    return;
  let detail;
  if (
    f.operation === "clip:repeat" &&
    p.sameDecision === true &&
    Number.isInteger(p.repeat) &&
    p.repeat >= 4 &&
    p.repeat < 256
  )
    detail = "连续 " + p.repeat + " 次不同请求选中了相同动作与片段，未将循环播放计入";
  if (f.operation === "clip:cut" && p.blendMs === 0 && p.previousWeight === 0 && p.firstWeight === 100)
    detail = "播放器执行 0 毫秒切换，首帧新片段权重 100%，旧片段已无贡献";
  if (f.operation === "clip:shortInterruption")
    detail = "主动画被打断，观察到 " + p.frames + " 帧" + (p.restarted === true ? "，本次为同一动作重启" : "");
  if (f.operation === "clip:error") detail = "动画进入播放后出错，已观察到 " + p.frames + " 帧";
  if (detail) return { detail: detail + explain(p, f.operation), level: "boundary" };
}

// One app feedback record is the anchor. Never join a travel task by pet name, or a creation by time alone.
const trips = `SELECT job.id::text AS authority, job.status, job.gateway_status AS gateway, job.error_code AS code,
   job.updated_at<=t.created_at AS current, nullif(job.postcard_image_storage_key,'') IS NOT NULL AS stored, t.created_at AS anchor
 FROM target t JOIN public.petwins_travel_sessions trip ON trip.user_id=t.user_id AND trip.device_id=t.device
 JOIN public.petwins_travel_postcard_jobs job ON job.user_id=trip.user_id AND job.device_id=trip.device_id AND job.local_travel_id=trip.local_travel_id
 WHERE trip.return_at_client_ms BETWEEN t.anchor-172800000 AND t.anchor AND job.created_at<=t.created_at LIMIT 2`;
const creations = `SELECT DISTINCT e.session_id AS authority,t.created_at AS anchor
 FROM target t JOIN public.petwins_creation_events e ON e.user_id=t.user_id AND e.device_id=t.device
 WHERE e.metadata_json->>'diagnosticId'=t.sid AND e.created_at BETWEEN t.created_at-interval '5 minutes' AND t.created_at LIMIT 2`;
export async function taskEvidence(scope, target, read) {
  const travel = scope === "travel";
  if (!target || (!travel && !["creation", "onboarding"].includes(scope))) return;
  const query = `WITH target AS (${target}), jobs AS (${travel ? trips : creations})
 SELECT ${travel ? "j.status,j.code,j.gateway,j.current,j.stored," : ""}
  ev.payload_json#>>'{execution,stage}' AS stage, ev.payload_json->>'sourceStatus' AS result,
  ev.payload_json->>'errorCode' AS failure,
  ev.payload_json#>>'{execution,attempts}' AS attempts,ev.payload_json#>>'{execution,maxAttempts}' AS budget,
  ev.payload_json#>>'{execution,archived}'='true' AS archived
 FROM jobs j JOIN public.petwins_diagnostic_runs r ON r.authority_type='${travel ? "postcard_job_id" : "creation_session_id"}' AND r.authority_value=j.authority
 JOIN LATERAL (SELECT payload_json FROM public.petwins_diagnostic_events e
 WHERE e.run_id=r.id AND e.source IN (${travel ? "'backend.postcard_travel'" : "'backend.creation','backend.texturelab'"})
 AND e.received_at BETWEEN j.anchor-interval '48 hours' AND j.anchor
 ORDER BY e.received_at DESC,e.id DESC LIMIT 1) ev ON true
 WHERE (SELECT count(*) FROM target)=1 AND (SELECT count(*) FROM jobs)=1 LIMIT 2`;
  const { rows, complete } = await read(query);
  if (complete === false || rows?.length !== 1) return;
  const r = rows[0];
  if (travel) {
    if (r.current !== true || r.archived !== false || r.stored !== false || r.status !== r.result) return;
    if (
      r.stage === "archive" &&
      r.status === "failed" &&
      r.code === "postcard_archive_failed" &&
      r.failure === r.code &&
      ["completed", "succeeded"].includes(r.gateway)
    )
      return { level: "direct", detail: "生成网关已完成，归档步骤明确失败，任务未保存成品" };
    if (r.stage === "gateway" && ["running", "queued", "pending"].includes(r.status))
      return { level: "boundary", detail: "任务已派发，反馈时还没有网关完成回执" };
  } else if (
    r.stage === "texture" &&
    r.result === "failed" &&
    Number.isSafeInteger(+r.attempts) &&
    +r.attempts > 0 &&
    +r.attempts <= 100 &&
    +r.attempts === +r.budget
  )
    return { level: "boundary", detail: "贴图任务已用完 " + Number(r.attempts) + " 次尝试，仍需核对每次失败原因" };
}

const rules = { only: "仅剩一个候选", weighted: "按权重抽取", first: "按顺序取首项", forced: "指定选择" };
const transitions = {
  request: "请求指定时长",
  ground: "承接地面动作时禁用混合",
  sequence: "采用序列步骤时长",
  resume: "恢复播放时禁用混合",
  clipPolicy: "片段策略指定",
  default: "播放器默认",
};
const interruptions = { replacement: "后续请求替换", generation: "模型代次变更", stopped: "动作停止或失去权重" };
function explain(p, operation) {
  const c = p.choice;
  const parts = [];
  if (
    operation === "clip:repeat" &&
    c &&
    [c.offered, c.matched, c.pool].every((n) => Number.isInteger(n) && n > 0 && n <= 65535) &&
    c.pool <= c.matched &&
    c.matched <= c.offered &&
    typeof c.rule === "string" &&
    Object.hasOwn(rules, c.rule)
  )
    parts.push(
      "本次候选 " + c.offered + " 项，条件匹配 " + c.matched + " 项，最终选择池 " + c.pool + " 项，" + rules[c.rule],
    );
  if (operation === "clip:cut" && typeof p.transition === "string" && Object.hasOwn(transitions, p.transition))
    parts.push(transitions[p.transition]);
  if (
    operation === "clip:shortInterruption" &&
    typeof p.interruption === "string" &&
    Object.hasOwn(interruptions, p.interruption)
  )
    parts.push(interruptions[p.interruption]);
  return parts.length ? "，" + parts.join("，") : "";
}

const calls = {
  "system:screenAccess": "屏幕录制权限预检",
  "system:inputAccess": "输入监控权限预检",
  "system:autostartStatus": "查询自启动状态",
  "system:accessibilityPrompt": "辅助功能授权流程",
  "system:sharePicker": "系统分享面板调用",
};
export function observation(f, { scope, text = "", action = "" }, age) {
  if (Object.hasOwn(calls, f.operation)) {
    if (
      f.operation === "system:sharePicker"
        ? !action?.endsWith(".share")
        : !["startup", "onboarding", "performance"].includes(scope)
    )
      return;
    if (
      typeof f.returned !== "boolean" ||
      !Number.isSafeInteger(f.elapsedMs) ||
      f.elapsedMs < 2000 ||
      f.elapsedMs > 4294967295
    )
      return;
    return {
      level: "boundary",
      detail: calls[f.operation] + "耗时 " + f.elapsedMs + " 毫秒，" + (f.returned ? "已返回" : "采样时仍在等待"),
    };
  }
  if (
    ["onboarding", "operation", "interaction"].includes(scope) &&
    ["visual:menuAncestor", "visual:menuViewport"].includes(f.operation)
  ) {
    const matches =
      /(下拉菜单|下拉框|弹出菜单|选项列表|菜单)(?:被|显示时被|出现)?(?:裁切|截断|裁剪|截掉|切掉|显示不全)/.test(text) &&
      !/(没有|不是|并未|未被|不再|正常|已恢复)/.test(text);
    const measured = age <= 15000 && matches;
    return {
      level: measured ? "direct" : "boundary",
      measured,
      detail:
        f.operation === "visual:menuAncestor"
          ? "连续两次测到菜单超出禁止溢出显示的父容器，超出部分被裁切"
          : "连续两次测到菜单超出窗口可见区域",
    };
  }
  if (!["creation", "onboarding", "interaction", "performance"].includes(scope)) return;
  if (f.operation === "visual:opaqueCanvas")
    return { level: "boundary", detail: "透明画布的 WebGL 上下文未提供透明通道" };
  if (f.operation === "visual:materialDrift")
    return { level: "boundary", detail: "可见网格绘制时的材质颜色与绑定时不同，需排除预期的动态效果" };
}
