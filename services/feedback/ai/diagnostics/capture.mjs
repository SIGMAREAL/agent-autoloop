import { replayDesktop } from "./desktop.mjs";
import { workerEvidence } from "./worker.mjs";
import { createInterface } from "node:readline";

// Adapter for the existing analytics export and structured worker logs. Never join by time alone.
export async function analyzeCapture(records, anchor) {
  if (!Array.isArray(records) || records.length > 4096 || !Number.isSafeInteger(anchor) || anchor <= 0)
    throw Error("invalid capture");
  const sessions = new Map();
  for (const row of records) {
    if (!["app.process_heartbeat", "app.process_ended"].includes(row?.event_type)) continue;
    const data = row.properties_json;
    const s = data?.processIncident?.previousProcess ?? data?.session;
    const id = s?.identity;
    if (!id || !/^[a-zA-Z0-9_-]{16,128}$/.test(id.sessionId) || !/^\d+\.\d+\.\d+$/.test(id.appVersion)) continue;
    const key = JSON.stringify([
      row.user_id,
      row.device_id,
      id.sessionId,
      id.appVersion,
      id.processStartedAtMs,
      id.platform,
    ]);
    const list = sessions.get(key) ?? [];
    list.push({ integrity: s.telemetryIntegrity, faults: s.recentFaults });
    sessions.set(key, list);
  }
  const desktop = [];
  for (const list of sessions.values()) {
    const result = await replayDesktop(list, anchor);
    if (result) desktop.push(result);
  }
  return { desktop, worker: workerEvidence(records) };
}

if (import.meta.main) {
  const records = [];
  let bytes = 0;
  for await (const line of createInterface({ input: process.stdin })) {
    bytes += Buffer.byteLength(line);
    if (bytes > 8388608 || records.length === 4096) throw Error("capture too large");
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      throw Error("invalid record");
    }
  }
  console.log(JSON.stringify(await analyzeCapture(records, Number(process.argv[2]))));
}
