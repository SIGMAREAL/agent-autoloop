// Staging must not replace a live policy or grant edit access to normal conversations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { parseRules } from "../protocol/rules.ts";

test(
  "a staged pair preserves local business services, policy and channels",
  { skip: process.platform === "win32" },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), "stage-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const save = (name: string, value: unknown) => {
      const file = join(root, name);
      writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
      return file;
    };
    const owner = "a".repeat(64),
      realm = "b".repeat(64);
    const policy = save("access.json", {
      owner: [realm + ":" + owner],
      roles: {},
      routes: { dm: { realm, only: owner, direct: true, platform: "feishu", allow: ["self", "chat"] } },
    });
    const ai = save("ai.json", {
      access: { file: policy, direct: true, route: "dm", realm },
      platform: "feishu",
      allowedConversations: [owner],
    });
    const rules = JSON.parse(readFileSync(join(import.meta.dirname, "rules.fixture.json"), "utf8"));
    rules.agents.a1 = { worker: "book", use: "codex", program: "/old", access: "read", name: "Owner" };
    const before = save("original.json", rules);
    const plan = save("plan.json", {
      rules: before,
      accounts: { a1: ai },
      owner: "a1",
      peer: { host: "mini", node: "/bin/node", peer: "/private/peer.mjs" },
      source: join(import.meta.dirname, ".."),
      drafts: join(root, "drafts"),
    });
    const out = join(root, "out");
    const build = () =>
      execFileSync(process.execPath, [join(import.meta.dirname, "../scripts/stage-dual.mjs"), plan, out], {
        stdio: "pipe",
      });
    build();
    const after = parseRules(readFileSync(join(out, "rules.json"), "utf8"), Date.now(), "UTC");
    assert.equal(after.agents["a1-mini"].fallback, "a1");
    assert.equal(after.agents["a1-mini"].worker, "book");
    assert.equal(after.agents.a1.access, "read");
    assert.equal(after.rules[0].to, "a1-mini");
    assert.equal(after.rules[1].to, "a2");
    assert.deepEqual(after.channels, rules.channels);
    assert.ok(!readFileSync(policy, "utf8").includes("develop"));
    assert.ok(readFileSync(join(out, "access.json"), "utf8").includes("develop"));
    assert.deepEqual(JSON.parse(readFileSync(before, "utf8")), rules);
    assert.throws(build);
  },
);

test(
  "pool staging moves both routes to the hub without changing grants or leaking a node key",
  { skip: process.platform === "win32" },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), "pool-stage-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const save = (name: string, data: unknown) => {
      const path = join(root, name);
      writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
      return path;
    };
    const rules = JSON.parse(readFileSync(join(import.meta.dirname, "rules.fixture.json"), "utf8"));
    rules.agents.a1 = { worker: "book", use: "codex", program: "/old", access: "read", name: "assistant" };
    rules.agents["a1-mini"] = { ...rules.agents.a1, use: "codex-bridge", fallback: "a1" };
    rules.rules[0].to = "a1-mini";
    const before = save("original", rules);
    const cfg = save("ai", { allowedConversations: ["a".repeat(64)] });
    const plan = save("plan", { worker: "central", socket: join(root, "sock"), accounts: { a1: cfg }, rules: before });
    const out = join(root, "bundle");
    const build = () =>
      execFileSync(process.execPath, [join(import.meta.dirname, "../scripts/stage-pool.mjs"), plan, out], {
        stdio: "pipe",
      });
    build();
    const next = parseRules(readFileSync(join(out, "rules.json"), "utf8"), Date.now(), "UTC");
    assert.equal(next.rules[0].to, "a1");
    assert.equal(next.agents.a1.worker, "central");
    assert.equal(next.agents.a1.use, "codex-bridge");
    assert.equal(next.agents.a1.access, "read");
    assert.equal(next.agents["a1-mini"], undefined);
    assert.deepEqual(next.channels, rules.channels);
    assert.equal(next.agents.a2.worker, "w2");
    assert.deepEqual(JSON.parse(readFileSync(before, "utf8")), rules);
    assert.throws(build);
    rules.agents.a1.access = "full";
    save("original", rules);
    assert.throws(() =>
      execFileSync(
        process.execPath,
        [join(import.meta.dirname, "../scripts/stage-pool.mjs"), plan, join(root, "unsafe")],
        { stdio: "pipe" },
      ),
    );
  },
);
