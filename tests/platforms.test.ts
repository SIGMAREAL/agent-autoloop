// A new adapter must not bypass the shared route policy or make a business depend on a vendor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lint } from "../scripts/lint-services.ts";
import { readdirSync } from "node:fs";
import { join } from "node:path";

test("platforms have isolated capability contracts", async () => {
  const root = join(import.meta.dirname, "..", "platforms");
  const { platform, authorize, permissions } = await import("../platforms/core/policy.mjs");
  for (const d of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== "core")) {
    const p = platform(d.name);
    assert.equal(p.id, d.name);
    assert.ok(p.capabilities.includes("send"));
    assert.ok(Array.isArray(p.capabilities));
    const port = await import("../platforms/" + d.name + "/ports.mjs");
    assert.equal(typeof port.render, "function");
    if (p.capabilities.includes("receive")) assert.ok(port.start || port.connect);
    else assert.equal(typeof port.post, "function");
    for (const capability of p.capabilities)
      assert.throws(() => authorize({ platform: d.name, grants: [] }, capability), /denied/);
  }
  assert.throws(() => platform("../services"), /unsupported/);
  assert.throws(() => authorize({ platform: "wecom", grants: ["receive"] }, "receive"), /denied/);
  assert.throws(() => permissions({ platform: "slack", eventType: "feishu.feedback" }), /mismatch/);
  assert.throws(() => permissions({ platform: "wecom" }), /denied/);
  assert.throws(
    () => permissions({ platform: "slack", grants: ["receive", "send"], rawProductionData: true }),
    /denied/,
  );
  assert.throws(
    () => permissions({ platform: "slack", grants: ["receive", "send", "documents"], documents: { enabled: true } }),
    /denied/,
  );
  assert.equal(permissions({ eventType: "slack.feedback", documents: { enabled: true } }).id, "slack");
  assert.throws(
    () => permissions({ eventType: "slack.feedback", documents: { enabled: true, platform: "wecom" } }),
    /denied/,
  );
  assert.equal(permissions({ eventType: "slack.feedback" }).id, "slack");
  assert.equal(permissions({ platform: "slack", grants: ["send", "receive", "feedback"] }).id, "slack");
  assert.throws(() => permissions({ platform: "slack", grants: ["send", "receive", "feedback", "forms"] }), /denied/);
  assert.throws(
    () => permissions({ platform: "feishu", grants: ["receive", "send", "feedback"], viewStore: "private" }),
    /denied/,
  );
  assert.equal(permissions({}).id, "feishu");
});
test("lint blocks cross-platform, service, SDK and presentation leaks for new names", () => {
  const base = new Map([
    ["services/pay/package.json", '{"private":true,"scripts":{"test":"test"}}'],
    ["services/pay/package-lock.json", "{}"],
  ]);
  const cases = [
    ["web/packages/sample/entry.mjs", 'import "@slack/bolt"'],
    ["services/sample/core.ts", 'const raw={schema:"2.0",body:{elements:[]}}'],
    ["services/sample/core.ts", 'run(["im","+messages-send"])'],
    ["plugins/new-alert/core.ts", 'const argv=["im","+messages-send"]'],
    ["plugins/new-alert/route.ts", 'import "@slack/bolt"'],

    ["web/packages/sample/entry.mjs", 'import "../../../platforms/demo/api.mjs"'],
    ["services/pay/main.ts", 'fetch("https://open.feishu.cn/open-apis/im/v1/messages")'],
    ["services/pay/main.ts", 'const card = {msgtype:"template_card",template_card:{}}'],
    ["services/pay/main.ts", 'import("../../platforms/" + name)'],

    ["services/pay/main.mjs", 'import {x} from "../../platforms/future/api.mjs"'],
    ["services/pay/worker.ts", 'import("@slack/bolt")'],
    ["services/pay/worker.ts", 'require("@larksuiteoapi/node-sdk")'],
    ["services/pay/package.json", '{"private":true,"scripts":{"test":"test"},"dependencies":{"@slack/bolt":"1"}}'],
    ["platforms/next/a.ts", 'export * from "../other/a.ts"'],
    ["platforms/next/a.ts", 'import "../../services/pay/a.ts"'],
    ["packages/a2ui/index.mjs", 'import "../../platforms/future/api.mjs"'],
    ["services/pay/main.mjs", 'import "../../plugins/foo/channel.ts"'],
  ];
  for (const [file, content] of cases)
    assert.ok(
      lint(new Map([...base, [file, content]])).some((e) => e.includes(file)),
      file + content,
    );
});

test("detached reply plugins cannot expand their configured grants", async () => {
  const { checkChannel } = await import("../platforms/core/grants.mjs");
  for (const field of [
    { viewStore: "store" },
    { assets: {} },
    { media: { ffmpegProgram: "program" } },
    { members: {} },
    { progress: {} },
  ]) {
    assert.throws(() => checkChannel({ platform: "feishu", grants: ["send"], ...field }, "feishu"), /denied/);
  }
  assert.throws(() => checkChannel({ platform: "slack", grants: ["send"] }, "feishu"), /denied/);
  checkChannel({ platform: "feishu", grants: ["send", "pages"], viewStore: "store" }, "feishu");
});
test("old built-in channel names still resolve without a user-installed override", async () => {
  for (const id of ["feishu", "slack"]) {
    const legacy = await import("../plugins/" + id + "-replies/channel.ts");
    assert.equal(legacy.default, (await import("../platforms/" + id + "/channel.ts")).default);
  }
});

test("web surfaces cannot fork table, metrics, chart or template implementations", () => {
  for (const source of [
    "export default ()=><table/>",
    'import {Table as Grid} from "@cloudflare/kumo/components/table"',
    'import {Chart} from "@cloudflare/kumo"',
    'const render=()=>React.createElement("table")',
    'import("echarts/core")',
    "export function MetricStrip(){}",
    'const templates=[{name:"Extra",ids:["extra"]}]',
  ]) {
    assert.match(lint(new Map([["web/apps/assistant/extra.jsx", source]])).join(" "), /A2UI/, source);
  }
  assert.deepEqual(
    lint(new Map([["web/apps/assistant/app.jsx", 'import {DataGrid} from "@maozai/templates/components";']])),
    [],
  );
});
