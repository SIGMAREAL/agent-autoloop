#!/usr/bin/env node
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync, writeFileSync, statSync, mkdirSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const endpoint = "https://maozai-assets-api.zhuyuxiang2xpi.workers.dev/v1/";
const home = join(homedir(), ".config", "maozai-assets");
const hash = (b) => createHash("sha256").update(b).digest("hex");
const valid = (key) => /^ma_[a-zA-Z0-9_-]{43}$/.test(key);
export function client(keyFile, request = fetch) {
  const key =
    (!keyFile && process.env.MAOZAI_ASSETS_KEY) || readFileSync(keyFile || join(home, "owner.key"), "utf8").trim();
  if (!valid(key)) throw Error("invalid_asset_key");
  async function api(route, params, opts = {}) {
    const u = new URL(route, endpoint);
    u.search = new URLSearchParams(params);
    const r = await request(u, {
      ...opts,
      headers: { ...opts.headers, Authorization: "Bearer " + key },
      redirect: "error",
      signal: AbortSignal.timeout(180000),
    });
    if (!r.ok) throw Object.assign(Error("asset_http_" + r.status), { status: r.status });
    return r;
  }
  return {
    async list(query = "", prefix = "") {
      let cursor = "",
        matches = [];
      const terms = query.toLowerCase().split(/\s+/);
      do {
        const page = await (await api("assets", { prefix, cursor })).json();
        matches.push(...page.items.filter((i) => terms.every((t) => i.path.toLowerCase().includes(t))));
        cursor = page.cursor;
      } while (cursor);
      return matches;
    },
    async get(path, max = 100000000) {
      const r = await api("asset", { path });
      if (Number(r.headers.get("content-length")) > max) {
        await r.body.cancel();
        throw Error("asset_too_large");
      }
      const b = Buffer.from(await r.arrayBuffer());
      if (b.length > max || hash(b) !== r.headers.get("x-content-sha256")) throw Error("asset_integrity_error");
      return b;
    },
    async put(path, bytes) {
      const sha256 = hash(bytes);
      if (!bytes.length || bytes.length > 100000000) throw Error("asset_size_out_of_range");
      try {
        const r = await api("asset", { path }, { method: "PUT", body: bytes, headers: { "x-content-sha256": sha256 } });
        const item = await r.json();
        if (item.sha256 !== sha256 || item.size !== bytes.length) throw Error("asset_integrity_error");
        return item;
      } catch (e) {
        if (e.status !== 409) throw e;
        const r = await api("asset", { path }, { method: "HEAD" });
        if (r.headers.get("x-content-sha256") !== sha256) throw Error("asset_path_exists");
        return { path, size: bytes.length, sha256, existing: true };
      }
    },
  };
}
async function main([cmd, a, b]) {
  if (!cmd || cmd === "--help")
    return "maozai-assets  login (stdin) | list [目录前缀] | search 关键词 | get 素材路径 本地新文件 | put 本地文件 素材路径";
  if (cmd === "login") {
    if (process.stdin.isTTY) throw Error("pipe_key_on_stdin");
    const k = readFileSync(0, "utf8").trim();
    if (!valid(k)) throw Error("invalid_asset_key");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    writeFileSync(join(home, "owner.key"), k + "\n", { flag: "wx", mode: 0o600 });
    return { configured: true };
  }
  const c = client();
  if (cmd === "list") return c.list("", a);
  if (cmd === "search" && a) return c.list(a);
  if (cmd === "get" && a && b) {
    const bytes = await c.get(a);
    writeFileSync(b, bytes, { mode: 0o600, flag: "wx" });
    return { path: a, size: bytes.length, sha256: hash(bytes) };
  }
  if (cmd === "put" && a && b) {
    const stat = statSync(a);
    if (!stat.isFile() || stat.size > 100000000) throw Error("invalid_local_asset");
    return c.put(b, readFileSync(a));
  }
  throw Error("invalid_args_see_help");
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
    .then((x) => console.log(typeof x === "string" ? x : JSON.stringify(x, null, 2)))
    .catch((e) => {
      console.error(e.code || e.message, e.cause?.code || "");
      process.exitCode = 1;
    });
}
