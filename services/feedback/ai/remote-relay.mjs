export function relay(port) {
  const base = "http://127.0.0.1:" + port;
  return async ({ target, method, headers, body }) => {
    if (
      !/^\/(?:health|register|authorize|finish|token|revoke|mcp|\.well-known\/oauth-(?:protected-resource(?:\/mcp)?|authorization-server))(?:\?.*)?$/.test(
        target,
      )
    )
      throw Error("invalid_path");
    const response = await fetch(base + target, {
      method,
      body,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(54000),
    });
    const out = new Headers(response.headers);
    for (const k of ["connection", "content-length", "transfer-encoding", "content-encoding", "keep-alive", "date"])
      out.delete(k);
    return { status: response.status, headers: Object.fromEntries(out), body: await response.text() };
  };
}
