// A share must never become a login request, and a private link must keep its session on the same origin.
import test from "node:test";
import assert from "node:assert/strict";
import { route, viewClient, shareFiles } from "../packages/api-client/index.mjs";

const view = "b".repeat(64);
const token = "A_-".repeat(14) + "Z";

test("only existing page paths can mount the assistant", () => {
  assert.deepEqual(route("/v/" + view), { kind: "view", id: view });
  assert.deepEqual(route("/s/" + token), { kind: "share" });
  for (const path of ["/v/" + token, "/s/" + view, "/s/" + token + "/0", "/api", "/v/" + view + "/"]) {
    assert.equal(route(path), null);
  }
});

test("share and download paths cannot initiate a private request", () => {
  assert.throws(() => viewClient(route("/s/" + token)));
  assert.throws(() => viewClient({ kind: "view", id: token }));
});

test("view requests preserve the existing session, body and authentication errors", async () => {
  const request = viewClient(route("/v/" + view), async (url, init) => {
    assert.equal(url, "/api");
    assert.equal(init.method, "POST");
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    assert.deepEqual(JSON.parse(init.body), { id: view, op: "view", edits: {} });
    return new Response(null, { status: 403 });
  });
  await assert.rejects(request("view", {}), { status: 403 });
});

test("the gallery only uses download indices from its own immutable snapshot", () => {
  const path = "/s/" + token;
  const link = { textContent: "cat.webp", dataset: { size: "4" }, pathname: path + "/0" };
  assert.deepEqual(shareFiles(path, [link]), [{ path: "cat.webp", size: 4, url: path + "/0" }]);
  for (const pathname of ["/api", "/s/" + "w".repeat(43) + "/0", path + "/1"]) {
    assert.throws(() => shareFiles(path, [{ ...link, pathname }]));
  }
});

test("the same status on a Dot link must not start a Feishu sign-in", async () => {
  const request = viewClient(
    route("/v/" + view),
    async () => new Response(null, { status: 403, headers: { "X-Maozai-Operation": "1" } }),
  );
  await assert.rejects(request("view"), { status: 403, operation: true });
});

test("the public component library cannot open a private view or use the API", async () => {
  const { default: edge } = await import("../../services/maozai-ops/edge.mjs");
  const page = route("/components");
  assert.deepEqual(page, { kind: "components" });
  assert.throws(() => viewClient(page));
  const env = { ASSETS: { fetch: (url) => new Response(url.pathname) } };
  const open = (path, method = "GET") =>
    edge.fetch(new Request("https://maozai-ops.zhuyuxiang2xpi.workers.dev" + path, { method }), env);
  assert.equal(await (await open("/components")).text(), "/");
  for (const path of ["/components/", "/components/v/" + view, "/components?view=" + view])
    assert.notEqual((await open(path)).status, 200);
  assert.notEqual((await open("/components", "POST")).status, 200);
});
