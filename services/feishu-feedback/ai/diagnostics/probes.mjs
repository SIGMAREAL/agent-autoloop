// Equivalent local failures provide mechanism evidence only. Never replay customer payloads or URLs.
import { mkdtempSync, rmSync, readFileSync, writeFileSync, rmdirSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isolate } from "./isolate.mjs";
import { replayCreation } from "./runtime.mjs";

function fixture(base, run) {
  const dir = mkdtempSync(join(base, "diagnostic-"));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function observe(op, code) {
  try {
    op();
    return "ok";
  } catch (error) {
    if (error.code === code || (code === "SQLITE_BUSY" && error.errcode === 5)) return code;
    throw error;
  }
}
export const probe = {
  path: (active, base) =>
    fixture(base, (dir) => {
      const file = join(dir, active.includes("variation") ? "asset-2" : "asset");
      if (!active.includes("path")) writeFileSync(file, "asset");
      return observe(() => readFileSync(file), "ENOENT");
    }),
  nonempty: (active, base) =>
    fixture(base, (dir) => {
      const staging = join(dir, active.includes("variation") ? "second" : "first");
      mkdirSync(staging);
      if (active.includes("nonempty")) writeFileSync(join(staging, "remaining"), "data");
      return observe(() => rmdirSync(staging), "ENOTEMPTY");
    }),
  db: (active, base) =>
    fixture(base, (dir) => {
      const path = join(dir, "fixture.db");
      const owner = new DatabaseSync(path);
      try {
        owner.exec("CREATE TABLE record(n INTEGER)");
        const writer = new DatabaseSync(path);
        try {
          if (active.includes("db")) owner.exec("BEGIN IMMEDIATE");
          return observe(
            () => writer.prepare("INSERT INTO record VALUES (?)").run(Number(active.includes("variation"))),
            "SQLITE_BUSY",
          );
        } finally {
          writer.close();
        }
      } finally {
        owner.close();
      }
    }),
  async network(active) {
    const { signal } = new AbortController();
    const deadline = active.includes("network") ? AbortSignal.timeout(active.includes("variation") ? 4 : 2) : signal;
    return new Promise((resolve) => {
      const handle = setTimeout(() => resolve("ok"), 30);
      deadline.addEventListener(
        "abort",
        () => {
          clearTimeout(handle);
          resolve(deadline.reason.name);
        },
        { once: true },
      );
    });
  },
  async body(active) {
    const broken = Error("stream interrupted");
    const response = new Response(
      new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(Uint8Array.of(1));
          if (active.includes("variation")) ctrl.enqueue(Uint8Array.of(2));
        },
        pull(ctrl) {
          if (active.includes("body")) ctrl.error(broken);
          else ctrl.close();
        },
      }),
    );
    try {
      await response.arrayBuffer();
      return "ok";
    } catch (error) {
      if (error === broken) return "body-read";
      throw error;
    }
  },
};
export async function verifyMechanisms(rows, driver, base) {
  const keys = new Set(rows.flatMap((r) => r.errors.map(([key]) => key)));
  if (rows.some((r) => r.linked > 0)) keys.add("native");
  const result = driver ? await replayCreation(keys, driver) : {};
  for (const key of keys)
    if (Object.hasOwn(probe, key)) {
      const trial = await isolate([key, "variation"], (active) => probe[key](active, base));
      result[key] = { ...trial, scope: "equivalent" };
    }
  return result;
}
