// Trusted checkout only. Bundle the real desktop coordinator and replace only its analytics transport.
// A virtual clock keeps the production 180-second timeout and ordering without waiting three minutes.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { join, relative } from "node:path";
import { runInNewContext } from "node:vm";
import { isolate } from "./isolate.mjs";

function clock() {
  let now = 0,
    id = 0;
  const pending = new Map();
  const schedule = (interval) => (fn, ms) => {
    pending.set(++id, { fn, at: now + ms, interval: interval ? ms : 0 });
    return id;
  };
  const clear = (k) => pending.delete(k);
  return {
    ports: {
      Date: { now: () => now },
      setInterval: schedule(true),
      setTimeout: schedule(false),
      clearTimeout: clear,
      clearInterval: clear,
    },
    async drain(done) {
      for (let i = 0; i < 1500; i++) {
        await new Promise((resolve) => setImmediate(resolve));
        if (done()) return;
        const next = [...pending].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        const [k, t] = next;
        now = t.at;
        if (t.interval) t.at += t.interval;
        else clear(k);
        t.fn();
      }
      throw Error("replay did not settle");
    },
  };
}

export async function desktopDriver(root, version) {
  if (version !== undefined && !/^\d+\.\d+\.\d+$/.test(version)) throw Error("invalid desktop version");
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", timeout: 5000 });
  const tag = "refs/tags/v" + version;
  const source = !version
    ? "HEAD"
    : git("for-each-ref", "--format=%(refname)", tag).trim() === tag
      ? tag
      : "refs/remotes/origin/release/" + version;
  const revision = git("rev-parse", "--verify", source + "^{commit}").trim();
  if (!/^[0-9a-f]{40}$/.test(revision)) throw Error("missing revision");
  const require = createRequire(join(root, "package.json"));
  const { outputFiles } = await require("esbuild").build({
    stdin: {
      resolveDir: root,
      contents:
        'export {prepareAdoptionRuntime} from "./src/app-entry/adapters/onboarding-adoption/prepareAdoptionRuntime.ts";export {reportPreparedRuntimeStartupFailure} from "./src/app-entry/reportPreparedRuntimeStartupFailure.ts"',
    },
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    plugins: [
      {
        name: "offline",
        setup(build) {
          build.onLoad({ filter: /\.ts$/ }, ({ path }) => {
            const file = relative(root, path).replaceAll("\\", "/");
            if (!file.startsWith("src/")) throw Error("unexpected replay dependency");
            return { contents: git("show", revision + ":" + file), loader: "ts" };
          });
          build.onResolve({ filter: /product-analytics\/index\.js$/ }, () => ({
            path: join(root, "src/app-modules/product-analytics/diagnosticOperations.ts"),
          }));
          build.onResolve({ filter: /^\.\/(client|events)\.js$/ }, (args) =>
            args.importer.endsWith("diagnosticOperations.ts") ? { path: "analytics", namespace: "sink" } : null,
          );
          build.onLoad({ filter: /.*/, namespace: "sink" }, () => ({
            contents:
              "export function recordProductAnalyticsEvent(){};export function createProductAnalyticsEvent(event){return event}",
          }));
          build.onResolve({ filter: /product-analytics\/onboarding\/journey\.js$/ }, () => ({
            path: "journey",
            namespace: "offline",
          }));
          build.onLoad({ filter: /.*/, namespace: "offline" }, () => ({
            contents: "export function reportJourney(){}",
          }));
        },
      },
    ],
  });
  const execute = async (active, capture) => {
    const timer = clock(),
      module = { exports: {} };
    runInNewContext(outputFiles[0].text, { module, ...timer.ports });
    const has = (k) => active.includes(k);
    let notify,
      phase,
      result,
      failed = false,
      evidence = false;
    const requestId = "fixture";
    let sent = false;
    const ports = {
      createRequest: () => ({ requestId }),
      subscribe(cb) {
        notify = cb;
        return () => {};
      },
      hide() {},
      hold() {},
      clearHold() {},
      setTarget() {},
      stage: async () => {
        if (has("window")) throw Error("stage");
      },
      invoke: async (command, { action, failureContext, event }) => {
        if (action === "begin" && has("begin")) throw Error("begin");
        if (action === "fail") {
          failed = failureContext.requestId === requestId;
          return { ...failureContext, handled: failed };
        }
        if (command === "app_creation_report_event")
          evidence = event.metadata.requestId === requestId && event.errorCode === "renderer_startup_failed";
        if (command === "onboarding_prepare_desktop_for_adoption" && has("prepare_desktop")) throw Error("prepare");
        if (command === "onboarding_prepare_desktop_for_adoption") return { success: true, position: { x: 0, y: 0 } };
        return { requestId, progressReady: true, failed, ready: action === "capture" || action === "validate" };
      },
      publish() {
        if (has("delayed") && !sent) {
          sent = true;
          return;
        }
        if (has("failed-status")) failed = true;
        if (has("renderer")) {
          void module.exports.reportPreparedRuntimeStartupFailure(ports.invoke, "HTTP response ended early", {
            requestId,
            operationId: "test",
            petId: "fixture",
          });
          return;
        }
        if (!has("desktop")) notify({ requestId, type: "arrival_sequence_prepared" });
        if (!has("box")) notify({ requestId, type: "adoption_box_prepared" });
      },
    };

    module.exports
      .prepareAdoptionRuntime(
        {
          operationId: "test",
          petId: "fixture",
          signal: new AbortController().signal,
          onDiagnostic: (d) => {
            phase = d.phase;
            capture?.(d);
          },
        },
        ports,
      )
      .then(
        () => {
          result = phase === "ready" ? "ok" : null;
        },
        (e) => {
          result = phase + "." + (e.message === "onboarding_runtime_prepare_timeout" ? "timeout" : "failed");
        },
      );
    await timer.drain(() => result !== undefined);
    return has("renderer") && !evidence ? null : result;
  };
  return Object.assign(execute, {
    revision,
    version,
    source,
    readRelease: (file) => git("show", revision + ":" + file),
  });
}

// Match the observed phase as well as the outcome. An equivalent failure need not have the same origin.
const inputs = {
  ack: ["desktop", "await_ack.timeout"],
  native: ["renderer", "await_ack.failed"],
  window: ["window", "stage_box.failed"],
};
export async function replayCreation(reasons, driver) {
  const results = {};
  for (const key of new Set(reasons)) {
    if (!Object.hasOwn(inputs, key)) continue;
    const [trigger, expected] = inputs[key];
    const switches = [trigger, "delayed"];
    const result = await isolate(switches, driver);
    if (result.state === "isolated" && result.trials[1].signature !== expected) {
      result.state = "signature-mismatch";
      delete result.factor;
    }
    results[key] = { ...result, scope: "mechanism" };
  }
  return results;
}
