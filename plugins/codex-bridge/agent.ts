// Only the trusted transport reserves exit 75 for a safe handoff. Never infer an outage from chat or model text.
import codex from "../codex/agent.ts";
import type { Adapter, Reading } from "../../worker/agents.ts";

export default {
  ...codex,
  read(stdout, code, stderr): Reading {
    const result = codex.read(stdout, code, stderr);
    if (code === 76) return { uncertain: true, error: "工具写入结果待核实，已停止自动重试" };
    if (code === 75 && !result.finished)
      return { ...result, error: "endpoint_unavailable", limitedUntil: new Date(Date.now() + 60_000).toISOString() };
    return result;
  },
} satisfies Adapter;
