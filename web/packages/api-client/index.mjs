const viewId = /^[a-f0-9]{64}$/;
export function route(path) {
  if (path === "/components") return { kind: "components" };
  const [, prefix, id, ...extra] = path.split("/");
  if (!path.startsWith("/") || !id || extra.length) return null;
  if (prefix === "v" && viewId.test(id)) return { kind: "view", id };
  if (prefix === "s" && /^[A-Za-z0-9_-]{43}$/.test(id)) return { kind: "share" };
  return null;
}

export function viewClient(page, send = fetch) {
  if (page?.kind !== "view" || !viewId.test(page.id)) throw Error("invalid_view");
  const { id } = page;
  return async function request(op, edits) {
    const res = await send("/api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, op, edits, operation: request.operation || undefined }),
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(60000),
    });
    request.operation = res.headers.get("X-Maozai-Operation") === "1";
    if (!res.ok) throw Object.assign(Error("request failed"), { status: res.status, operation: request.operation });
    if (res.status === 202) return null;
    return res.json();
  };
}

export function shareFiles(path, links) {
  if (route(path)?.kind !== "share") throw Error("invalid_share");
  return Array.from(links, (link, index) => {
    if (link.pathname !== path + "/" + index) throw Error("unexpected_share_item");
    return { path: link.textContent, size: Number(link.dataset.size), url: link.pathname };
  });
}

export async function fetchItem(item, signal) {
  const response = await fetch(item.url, { signal, mode: "same-origin", credentials: "omit", redirect: "error" });
  if (!response.ok || Number(response.headers.get("content-length")) !== item.size) throw Error("download_failed");
  return response.body;
}
