// Only the trusted adapter supplies the route. No network I/O, inference or GitHub work on the reply path.
import { writeFile, rename, lstat } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
const omit = "[已移除]";
export function clean(value, depth = 0) {
  if (depth > 18 || (value && typeof value === "object" && value.id === "codes")) return omit;
  if (typeof value === "string") {
    if (/^[\s]*[\[{]/.test(value))
      try {
        return JSON.stringify(clean(JSON.parse(value), depth + 1));
      } catch {}
    return value
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi, omit)
      .replace(/https?:\/\/[^\s"'<>]+/gi, omit)
      .replace(
        /(?:bearer|basic|PetwinsAssistant)\s+\S+|(?:sk-|xox[baprs]-|gh[pousr]_|github_pat_|AKIA)[\w-]{6,}/gi,
        omit,
      )
      .replace(
        /(?:[\w-]{0,24}(?:token|password|secret|cookie|authorization|api[_-]?key)|key|口令|密码|密钥|验证码|邀请码(?=\s*[:：=]))\s*["']?\s*[:=：]?\s*["']?[^\s"',，;}]+/gi,
        omit,
      )
      .replace(/[A-Za-z0-9+/_=-]{80,}/g, omit);
  }
  if (Array.isArray(value)) return value.map((v) => clean(v, depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        /secret|password|credential|token|cookie|privatekey|authorization|signature|^key$|api.?key|invitation_?codes?|^codes?$|^bytes$|^base64$|^image_key$/i.test(
          k,
        )
          ? omit
          : clean(v, depth + 1),
      ]),
    );
  return value;
}
export async function capture(c, event) {
  if (!c?.reviewHook || event.bot) return;
  try {
    const dir = c.reviewHook,
      info = await lstat(dir);
    if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o077) throw Error("private_feed_required");
    const key = join(dir, randomUUID());
    const data = {
      ...clean(event),
      at: event.at ?? Date.now(),
      route: c.access?.route ?? c.authority?.job,
      platform: c.platform,
    };
    await writeFile(key, JSON.stringify(data), { flag: "wx", mode: 0o600 });
    await rename(key, key + ".json");
  } catch {
    console.error("private_review_feed_unavailable");
  }
}
