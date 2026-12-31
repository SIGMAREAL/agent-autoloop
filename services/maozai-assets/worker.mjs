import { assetPermission } from "../../platforms/core/operations.mjs";
import { issueShare, openShare } from "./share.mjs";
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const reply = (body, status = 200) => Response.json(body, { status, headers });
const project = (o) => ({ path: o.key, size: o.size, sha256: o.customMetadata?.sha256 });
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
const unauthorized = () => reply({ error: "unauthorized" }, 401);
async function handle(request, env) {
  if (new URL(request.url).pathname.startsWith("/s/")) return openShare(request, env);
  const token = /^Bearer ((?:m[ab]_|md_\d{10}_)[a-zA-Z0-9_-]{43})$/.exec(
    request.headers.get("authorization") || "",
  )?.[1];
  if (!token) return unauthorized();
  const { pathname, searchParams: q } = new URL(request.url);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  if (pathname === "/v1/devices") {
    if (
      !assetPermission(request.method, pathname, "binder") ||
      !token.startsWith("mb_") ||
      hex(digest) !== env.BINDER_HASH
    )
      return unauthorized();
    const { devices } = await request.json();
    if (
      !Array.isArray(devices) ||
      devices.length > 2000 ||
      devices.some((id) => typeof id !== "string" || !/^\d{10}\.[\w-]{43}$/.test(id))
    )
      return reply({ error: "invalid_devices" }, 400);
    // No Feishu identities or recoverable credentials are stored in the cloud.
    await env.ACCESS.put("devices.json", JSON.stringify({ devices, expires: Date.now() + 86400000 }));
    return reply({ active: devices.length });
  }
  let actor;
  if (token.startsWith("md_") && env.ACCESS) {
    const id =
      token.slice(3, 13) +
      "." +
      btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");
    const grants = await (await env.ACCESS.get("devices.json"))?.json();
    if (grants?.expires > Date.now() && grants.devices.includes(id)) actor = "device:" + hex(digest).slice(0, 16);
  } else if (token.startsWith("ma_") && env.KEYS) actor = JSON.parse(env.KEYS)[hex(digest)];
  if (!actor) return unauthorized();
  if (pathname === "/v1/asset" && !["GET", "HEAD", "PUT"].includes(request.method))
    return reply({ error: "method_not_allowed" }, 405);
  if (!assetPermission(request.method, pathname, actor === "bot" ? "bot" : "key")) return unauthorized();
  if (pathname === "/v1/shares") return issueShare(request, env);
  if (pathname === "/v1/status" && request.method === "GET") return reply({ configured: true });
  if (pathname === "/v1/assets" && request.method === "GET") {
    const page = await env.ASSETS.list({
      prefix: q.get("prefix") || "",
      cursor: q.get("cursor") || undefined,
      limit: 500,
      include: ["customMetadata"],
    });
    return reply({ items: page.objects.map(project), cursor: page.truncated ? page.cursor : null });
  }
  if (pathname !== "/v1/asset") return reply({ error: "unknown_route" }, 404);
  const path = q.get("path") || "";
  if (
    new TextEncoder().encode(path).length > 1000 ||
    /[\\\x00-\x1f\x7f]/.test(path) ||
    path.split("/").some((p) => !p.trim() || p === "." || p === "..")
  )
    return reply({ error: "invalid_path" }, 400);
  if (request.method === "PUT") {
    const sha256 = request.headers.get("x-content-sha256");
    const size = Number(request.headers.get("content-length"));
    if (!/^[a-f0-9]{64}$/.test(sha256 || "") || !Number.isSafeInteger(size) || size <= 0 || !request.body)
      return reply({ error: "size_and_sha256_required" }, 400);
    if (size > 100000000) return reply({ error: "over_100_mb" }, 413);
    const saved = await env.ASSETS.put(path, request.body, {
      onlyIf: new Headers({ "if-none-match": "*" }),
      sha256,
      customMetadata: { sha256, author: actor },
    });
    if (!saved) return reply({ error: "path_exists" }, 409);
    return reply({ path, size: saved.size, sha256 }, 201);
  }
  if (request.method !== "GET" && request.method !== "HEAD") return reply({ error: "method_not_allowed" }, 405);
  const obj = request.method === "HEAD" ? await env.ASSETS.head(path) : await env.ASSETS.get(path);
  if (!obj) return reply({ error: "not_found" }, 404);
  return new Response(obj.body ?? null, {
    headers: {
      ...headers,
      "content-type": "application/octet-stream",
      "content-disposition": "attachment",
      "content-length": String(obj.size),
      "x-content-sha256": obj.customMetadata.sha256,
    },
  });
}
export default {
  async fetch(r, env) {
    try {
      return await handle(r, env);
    } catch {
      return reply({ error: "storage_or_checksum_error" }, 502);
    }
  },
};
