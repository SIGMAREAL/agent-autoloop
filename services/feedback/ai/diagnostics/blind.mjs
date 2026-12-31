import { createHash, randomInt, randomUUID } from "node:crypto";
import { isolate } from "./isolate.mjs";

function shuffle(values) {
  const out = [...values];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// The analyst sees opaque switches and observations only. This is functional blinding, not a security boundary.
export async function blind(cases, drivers, record) {
  const reveal = shuffle(
    cases.map(({ family, faults }, index) => {
      const { factors } = drivers[family];
      if (!faults.every((k) => factors.includes(k)) || new Set(faults).size !== faults.length)
        throw Error("unknown intervention");
      return {
        index,
        family,
        faults: [...faults],
        key: Object.fromEntries(shuffle(factors).map((f) => [randomUUID(), f])),
      };
    }),
  );
  const commitment = createHash("sha256").update(JSON.stringify(reveal)).digest("hex");
  await record("commitment", commitment);
  const predictions = [];
  for (const { family, key, faults } of reveal) {
    const trial = await isolate(Object.keys(key), (active) =>
      drivers[family].execute(active.map((x) => key[x]).filter((f) => faults.includes(f))),
    );
    predictions.push(trial);
  }
  await record("predictions", structuredClone(predictions));
  await record("reveal", reveal);
  return predictions
    .map(({ state, factor: guess }, i) => {
      const { index, family, faults, key } = reveal[i];
      const factor = key[guess];
      const correct =
        faults.length === 1
          ? state === "isolated" && factor === faults[0]
          : faults.length === 0
            ? state === "not-reproduced"
            : state === "confounded";
      return { index, family, state, factor, correct };
    })
    .sort((a, b) => a.index - b.index);
}
