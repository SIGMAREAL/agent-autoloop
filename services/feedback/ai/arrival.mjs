import { local } from "./new-user-drag.mjs";

export function duration(start, end) {
  const seconds = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 1000));
  return seconds >= 60 ? Math.floor(seconds / 60) + " 分 " + (seconds % 60) + " 秒" : seconds + " 秒";
}

function attemptLine(a, i, total, clock) {
  const outcome = [];
  if (a.restarted) outcome.push("检测到 App 重启");
  if (a.failed) outcome.push("接入失败");
  if (a.ready) outcome.push(clock(a.ready) + " 已就绪");
  if (!a.ready && !a.failed) {
    outcome.push(a.waiting ? "等待桌面确认" : "已发起接入");
    if (i < total - 1) outcome.push("未收到结果");
  }
  return "第 " + (i + 1) + " 次 · " + clock(a.start) + " 开始，" + outcome.join("，");
}

function desktopTitle(list, interrupted) {
  const last = list.at(-1);
  if (last.ready) {
    if (!interrupted) return "桌面已就绪";
    return list.some((a) => a.restarted) ? "重启后就绪" : "重试后就绪";
  }
  if (last.failed) return "桌面接入失败";
  return list.length > 1 ? "再次接入桌面，等待结果" : "桌面接入待确认";
}

export function arrivalSummary({ journey, created_at, status }) {
  const lines = [];
  if (!journey) return { lines };
  const { native_at, native_failure, completion_failure, attempts, retried_images, prior_failure } = journey;
  const day = local(created_at).slice(0, 10);
  const clock = (at) => {
    const t = local(at);
    return t.slice(t.startsWith(day) ? 11 : 5);
  };
  if (prior_failure) lines.push(prior_failure === "partial_failed" ? "云端曾报告部分失败" : "云端曾报告失败");
  if (retried_images > 0) lines.push("有 " + retried_images + " 张图片发生重试");
  if (native_failure) lines.push(clock(native_failure) + " 本地创建失败");
  if (native_at) lines.push(clock(native_at) + " 本地创建完成");
  const list = attempts ?? [];
  const last = list.at(-1);
  const interrupted = list.slice(0, -1).some((a) => !a.ready);
  let issue;
  if (list.length === 2 && list[0].waiting && !list[0].failed && !list[0].ready && last.restarted && last.ready)
    issue = "restart";
  else if (interrupted || list.some((a) => a.failed)) issue = "arrival";
  else if (native_failure) issue = "native";
  else if (completion_failure || prior_failure) issue = "creation";
  else if (retried_images > 0) issue = "images";
  const localFailed = native_failure && (!native_at || Date.parse(native_failure) > Date.parse(native_at));
  let title;
  if (status === "completed") {
    if (last) title = desktopTitle(list, interrupted);
    else if (localFailed) title = "本地创建失败";
    else if (native_at) title = "本地创建完成";
    else if (prior_failure) title = "云端恢复成功";
  }
  if (list.length) lines.push("桌面接入 " + list.length + " 次");
  list.forEach((a, i) => {
    if (list.length > 4 && i === 1) lines.push("中间 " + (list.length - 3) + " 次见时间线");
    if (list.length <= 4 || i === 0 || i >= list.length - 2) lines.push(attemptLine(a, i, list.length, clock));
  });
  if (completion_failure) lines.push(clock(completion_failure) + " 创建收尾曾失败");
  if (last?.ready) lines.push("从创建到桌面就绪 " + duration(created_at, last.ready));
  const failed = last ? last.failed && !last.ready : localFailed;
  return { lines, title, issue, tone: failed ? "error" : issue ? "warning" : undefined };
}
