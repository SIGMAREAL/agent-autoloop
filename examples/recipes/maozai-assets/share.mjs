// Only a hashed, expiring snapshot is stored. The link cannot list other objects or select arbitrary paths.
const headers = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
const fail = (status) =>
  new Response(status === 410 ? "分享已过期，请在飞书重新获取。" : "此分享不可用。", { status, headers });
async function key(token) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return "shares/" + Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("");
}
export async function issueShare(request, env) {
  if (request.method !== "POST") return fail(405);
  const { paths } = await request.json();
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > 5000 ||
    paths.some((p) => typeof p !== "string" || !p || p.length > 1000) ||
    new Set(paths).size !== paths.length
  )
    return fail(400);
  const remaining = new Set(paths),
    index = new Map();
  let cursor;
  do {
    const page = await env.ASSETS.list({ cursor, limit: 500, include: ["customMetadata"] });
    for (const o of page.objects)
      if (remaining.delete(o.key)) index.set(o.key, { path: o.key, size: o.size, hash: o.customMetadata?.sha256 });
    cursor = page.truncated ? page.cursor : null;
  } while (cursor && remaining.size);
  if (remaining.size) return fail(404);
  const token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .slice(0, 43);
  const expires = Date.now() + 86400000;
  await env.ACCESS.put(await key(token), JSON.stringify({ expires, items: paths.map((p) => index.get(p)) }));
  return Response.json({ url: new URL("/s/" + token, request.url).href, expires }, { headers, status: 201 });
}
const esc = (s) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
function page(items, expires, base) {
  const sections = new Map();
  items.forEach(({ path, size }, i) => {
    const parts = path.split("/"),
      group = parts.length > 1 ? parts.shift() : "其他";
    if (!sections.has(group)) sections.set(group, []);
    sections
      .get(group)
      .push(
        '<a href="' +
          base +
          "/" +
          i +
          '"><span>' +
          esc(parts.join(" / ")) +
          "</span><small>" +
          (size >= 1e6 ? (size / 1e6).toFixed(2) + " MB" : Math.ceil(size / 1e3) + " KB") +
          " ↓</small></a>",
      );
  });
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>猫在素材库</title><style>body{max-width:820px;margin:40px auto;padding:0 20px;font:16px/1.55 system-ui;color:#222939;background:#f6f7fa}h1{font-size:26px;margin:0}p,small{color:#586782;font-size:14px}details{background:white;border-radius:14px;margin:12px 0;padding:0 18px}summary{cursor:pointer;padding:16px 0;font-weight:600}a{display:flex;justify-content:space-between;gap:12px;padding:14px 0;border-top:1px solid #edf0f5;color:#245bba;text-decoration:none;overflow-wrap:anywhere}small{white-space:nowrap}a:hover span{text-decoration:underline}</style><h1>猫在素材库 · ' +
    items.length +
    " 项</h1><p>点击文件名下载原件。链接有效至北京时间 " +
    new Date(expires + 28800000).toISOString().slice(0, 16).replace("T", " ") +
    "。</p>" +
    [...sections]
      .map(
        ([name, links]) =>
          "<details" +
          (items.length <= 12 ? " open" : "") +
          "><summary>" +
          esc(name) +
          " · " +
          links.length +
          "</summary>" +
          links.join("") +
          "</details>",
      )
      .join("") +
    "</html>"
  );
}
export async function openShare(request, env) {
  const path = new URL(request.url).pathname;
  const match = /^\/s\/([\w-]{43})(?:\/(0|[1-9]\d{0,4}))?$/.exec(path);
  if (!match) return fail(404);
  if (!["GET", "HEAD"].includes(request.method)) return fail(405);
  const snapshot = await (await env.ACCESS.get(await key(match[1])))?.json();
  if (!snapshot) return fail(404);
  if (!(snapshot.expires > Date.now())) return fail(410);
  const head = request.method === "HEAD";
  if (match[2] === undefined)
    return new Response(head ? null : page(snapshot.items, snapshot.expires, path), {
      headers: { ...headers, "content-type": "text/html;charset=utf-8" },
    });
  const item = snapshot.items[Number(match[2])];
  if (!item) return fail(404);
  const obj = await (head ? env.ASSETS.head(item.path) : env.ASSETS.get(item.path));
  if (!obj || obj.size !== item.size || !item.hash || obj.customMetadata?.sha256 !== item.hash) return fail(404);
  const name = encodeURIComponent(item.path.split("/").pop()).replaceAll("'", "%27");
  return new Response(head ? null : obj.body, {
    headers: {
      ...headers,
      "content-type": "application/octet-stream",
      "content-disposition": "attachment; filename*=UTF-8''" + name,
      "content-length": String(obj.size),
      "x-content-sha256": item.hash,
    },
  });
}
