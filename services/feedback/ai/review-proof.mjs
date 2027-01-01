// Use facts from confirmed turns only. Public text is built from fixed phrases and counts,
// never from a request, tool output, model explanation, or an arbitrary card identifier.
export function deliveryProof(db, id) {
  const turns = db.prepare(`SELECT h.ref FROM review_hits h WHERE h.id=? ORDER BY h.at DESC LIMIT 3`).all(id);
  const read = db.prepare(`SELECT event,
   json_extract(data,'$.text') content,
   json_extract(data,'$.card') card,json_extract(data,'$.result') status
   FROM review_stream WHERE ref=? AND event IN ('receive','send') ORDER BY at,rowid`);
  for (const { ref } of turns) {
    const events = read.all(ref);
    const request = events.find((e) => e.event === "receive")?.content;
    if (!request) continue;
    const delivered = new Map(),
      failed = new Set(),
      recovered = new Set();
    for (const e of events) {
      if (e.event !== "send" || e.card == null) continue;
      if (e.status === "failed") failed.add(e.card);
      if (e.status === "ok") {
        let metrics = false;
        try {
          metrics = Boolean(JSON.parse(e.content)?.messages?.[0]?.createSurface?.dataModel?.MetricStrip);
        } catch {}
        delivered.set(e.card, metrics ? "metrics" : /\|\s*:?-{3,}:?\s*\|/.test(e.content) ? "table" : "other");
        if (failed.has(e.card)) recovered.add(e.card);
      }
    }
    const formats = new Set(delivered.values());
    if (!formats.has("metrics") || !formats.has("table")) continue;
    const table = /(?:只|仅)[^。！？\n]{0,18}(?:回复|发|给|要|返回|输出|展示)(?:一张|一个|一份)?汇总表/u.test(request);
    if (!table) continue;
    return {
      request: "仅在当前会话回复汇总表",
      actual: "在汇总表之外又发送了独立的指标卡片",
      expected: "仅发送所需汇总表，重试时更新同一张卡片",
      evidence: "同一请求实际送达 " + delivered.size + " 张不同卡片，其中重试成功 " + recovered.size + " 张。",
      fix: "生成卡片前核对用户指定的输出范围，明确只要表格时不追加独立分析卡片",
    };
  }
}
