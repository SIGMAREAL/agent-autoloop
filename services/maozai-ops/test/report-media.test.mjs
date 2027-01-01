import assert from "node:assert/strict";
import test from "node:test";
import edge from "../edge.mjs";
import { mediaResponse, upload } from "../report-media.mjs";
const id = crypto.randomUUID(),
  sha = "b".repeat(64),
  origin = "https://maozai-ops.zhuyuxiang2xpi.workers.dev";
test("verified bytes and a private writer are required", async () => {
  const req = () =>
    new Request(origin + "/archive/" + id + "/" + sha, {
      method: "PUT",
      body: "abc",
      headers: {
        authorization: "Bearer correct",
        "content-length": "3",
        "content-type": "image/png",
        "x-evidence-label": "original-1",
      },
    });
  const env = {
    REPORT_UPLOAD: "correct",
    REPORTS: {
      put: async (_, body, config) => {
        assert.equal(config.sha256, sha);
        return {};
      },
      head: async () => ({
        size: 3,
        httpMetadata: { contentType: "image/png" },
        customMetadata: { label: "original-1" },
        checksums: { toJSON: () => ({ sha256: "wrong" }) },
      }),
    },
  };
  assert.equal((await upload(req(), {})).status, 403);
  assert.equal((await upload(req(), env)).status, 409);
});
test("all report readers can view originals, membership is rechecked on range requests", async () => {
  let allowed = false,
    reads = 0;
  const req = new Request(origin + "/media/" + "a".repeat(64) + "/" + sha, { headers: { Range: "bytes=1-2" } });
  const env = {
    BRIDGE: {
      idFromName: (x) => x,
      get: () => ({
        fetch: async () => Response.json(allowed ? { status: 200, data: { evidenceId: id } } : { status: 403 }),
      }),
    },
    REPORTS: {
      get: async (k) => {
        reads++;
        assert.equal(k, "reports/" + id + "/" + sha);
        return {
          size: 3,
          range: { offset: 1, length: 2 },
          body: "bc",
          httpMetadata: { contentType: "video/webm" },
          customMetadata: { label: "original-1" },
        };
      },
    },
  };
  assert.equal((await edge.fetch(req, env)).status, 403);
  assert.equal(reads, 0);
  allowed = true;
  const res = await edge.fetch(req, env);
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("content-range"), "bytes 1-2/3");
  assert.equal(await res.text(), "bc");
  allowed = false;
  assert.equal((await edge.fetch(req, env)).status, 403);
  assert.equal(reads, 1);
  assert.equal((await mediaResponse(req, env.REPORTS, "../", sha)).status, 404);
});
