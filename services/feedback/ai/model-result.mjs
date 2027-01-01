export function readRun(output) {
  let last,
    complete = false,
    tokens = null;
  for (const line of output.split("\n").filter(Boolean)) {
    const e = JSON.parse(line);
    if (e.type === "item.completed" && e.item?.type === "agent_message") last = e.item.text;
    if (e.type === "turn.completed") {
      complete = true;
      const total = e.usage?.input_tokens + e.usage?.output_tokens;
      if (Number.isSafeInteger(total) && total >= 0) tokens = total;
    }
  }
  if (!complete || !last) throw Error("missing_diagnosis");
  return { answer: JSON.parse(last.replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g, "")), tokens };
}
