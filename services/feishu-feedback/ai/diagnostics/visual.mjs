// Use the desktop runner's context, blank-image and pixel policies for ordered keyframes.
import { isolate } from "./isolate.mjs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const desktopContract = (root) =>
  import(pathToFileURL(join(root, "scripts/testing/interactions/visual-contracts.mjs")).href);
function fingerprint({ context, frames }) {
  const hash = createHash("sha256").update(JSON.stringify(context));
  for (const { width, height, channels, data } of frames)
    hash.update(JSON.stringify([width, height, channels])).update(data);
  return hash.digest("hex");
}
export function enroll(contract, sample, replica) {
  const { frames, context } = sample;
  if (!frames.length || frames.some((frame) => contract.imageContent(frame).status !== "PASS"))
    throw Error("empty reference");
  const baseline = {
    context: structuredClone(context),
    frames: frames.map((f) => ({ ...f, data: Buffer.from(f.data) })),
    digest: fingerprint(sample),
  };
  if (compareFrames(contract, baseline, replica).status !== "ok") throw Error("unstable reference");
  return baseline;
}
export function compareFrames(contract, baseline, actual) {
  const skip = { status: "incomparable" };
  if (
    !actual?.context ||
    !baseline?.context ||
    !Array.isArray(actual.frames) ||
    !actual.frames.length ||
    !contract.comparableContext(actual.context, baseline.context) ||
    baseline.frames?.length !== actual.frames.length ||
    baseline.digest !== fingerprint(baseline)
  )
    return skip;
  const diffs = actual.frames.map((frame, i) => contract.comparePixels(frame, baseline.frames[i]));
  return { status: diffs.some((d) => d.status === "FAIL") ? "changed" : "ok", diffs };
}

// Supply trusted clean captures for enrollment. Only an independently pinned digest can gate later runs.
export async function visualDriver(contract, capture, pinned) {
  const baseline = enroll(contract, await capture([]), await capture([]));
  if (pinned !== undefined && baseline.digest !== pinned) throw Error("reference changed");
  return {
    baseline,
    mode: pinned ? "pinned" : "calibration",
    async execute(active) {
      const { status, diffs } = compareFrames(contract, baseline, await capture(active));
      if (status === "incomparable") return null;
      return status === "ok" ? "ok" : "frame-" + diffs.findIndex((d) => d.status === "FAIL");
    },
  };
}

// Bind visual changes to a separately measured symptom such as an out-of-bounds hit target.
export async function verifyVisual(contract, factors, capture, pinned) {
  if (!pinned) throw Error("approved baseline required");
  let symptom;
  const driver = await visualDriver(
    contract,
    async (active) => {
      const sample = await capture(active);
      symptom = sample.defect;
      if (!active.length && symptom !== "ok") throw Error("invalid reference");
      return sample;
    },
    pinned,
  );
  return isolate(factors, async (active) => {
    const frame = await driver.execute(active);
    if (!frame || !symptom || (frame === "ok") !== (symptom === "ok")) return null;
    return frame === "ok" ? "ok" : frame + "." + symptom;
  });
}
