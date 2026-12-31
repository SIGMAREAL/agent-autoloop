import { brandIcon } from "../../../plugins/feishu-replies/brand.mjs";
import { mediaType } from "./gallery/media.mjs";
// Only a hashed, expiring snapshot is stored. The link cannot list other objects or select arbitrary paths.
const headers = {
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "content-security-policy":
    "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; media-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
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
function page(items, expires, base, state = 200) {
  const deadline = new Date(expires + 28800000).toISOString().slice(0, 16).replace("T", " ");
  // The same escaped links form the no-JS download list and the gallery's data source.
  const links = items
    .map(({ path, size }, i) => `<li><a href="${base}/${i}" data-size="${size}">${esc(path)}</a></li>`)
    .join("");
  return `<!doctype html><html lang="zh-CN" data-mode="light"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>猫在素材库 · ${items.length} 项</title>
  <link rel="icon" href="${brandIcon}" type="image/svg+xml">
  <link rel="stylesheet" href="/gallery.css"><script type="module" src="/gallery.js"></script>
  </head><body><div id="root"><main class="fallback" data-expires="${expires}">
  <h1>猫在素材库</h1><p data-state="${state}">${state === 200 ? "有效至北京时间 " + deadline : state === 410 ? "分享已过期" : "此分享不可用"}</p>
  <ul>${links}</ul></main></div></body></html>`;
}

// Browsers may request either the start or the tail of an MP4 when seeking.
function byteRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || !(match[1] || match[2])) return null;
  const offset = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const last = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (offset > last) return null;
  return { offset, length: last - offset + 1 };
}
export async function openShare(request, env) {
  const { pathname: path, searchParams } = new URL(request.url);
  const match = /^\/s\/([\w-]{43})(?:\/(0|[1-9]\d{0,4}))?$/.exec(path);
  if (!match) return fail(404);
  if (!["GET", "HEAD"].includes(request.method)) return fail(405);
  const snapshot = await (await env.ACCESS.get(await key(match[1])))?.json();
  const state = !snapshot ? 404 : snapshot.expires > Date.now() ? 200 : 410;
  if (state !== 200 && match[2] !== undefined) return fail(state);
  const head = request.method === "HEAD";
  if (match[2] === undefined)
    return new Response(
      head ? null : state === 200 ? page(snapshot.items, snapshot.expires, path) : page([], 0, path, state),
      { status: state, headers: { ...headers, "content-type": "text/html;charset=utf-8" } },
    );
  const item = snapshot.items[Number(match[2])];
  if (!item) return fail(404);
  const mode = searchParams.get("preview");
  const preview = mode === "1" || mode === "thumb";
  const type = preview ? mediaType(item.path) : "application/octet-stream";
  if (!type) return fail(404);
  const rawRange = !head && preview && request.headers.get("range");
  const range = rawRange && byteRange(rawRange, item.size);
  if (rawRange && !range)
    return new Response(null, { status: 416, headers: { ...headers, "content-range": "bytes */" + item.size } });
  // The cache is private. Check the original even on cache hits so replacing an object invalidates its thumbnail.
  const wantThumb = mode === "thumb" && type.startsWith("image/") && item.size > 60000 && !range;
  const thumb = wantThumb ? await env.ACCESS.get("previews/v1/" + item.hash + ".webp") : null;
  const obj =
    head || thumb ? await env.ASSETS.head(item.path) : await env.ASSETS.get(item.path, range ? { range } : undefined);
  if (!obj || obj.size !== item.size || !item.hash || obj.customMetadata?.sha256 !== item.hash) return fail(404);
  if (thumb)
    return new Response(head ? null : thumb.body, {
      headers: { ...headers, "content-type": "image/webp", "content-length": String(thumb.size) },
    });
  const name = encodeURIComponent(item.path.split("/").pop()).replaceAll("'", "%27");
  return new Response(head ? null : obj.body, {
    status: range ? 206 : 200,
    headers: {
      ...headers,
      "content-type": type,
      ...(preview ? { "accept-ranges": "bytes" } : {}),
      ...(range ? { "content-range": `bytes ${range.offset}-${range.offset + range.length - 1}/${obj.size}` } : {}),
      "content-disposition": (preview ? "inline" : "attachment") + "; filename*=UTF-8''" + name,
      "content-length": String(range ? range.length : obj.size),
      "x-content-sha256": item.hash,
    },
  });
}
