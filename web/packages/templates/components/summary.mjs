import { splitText } from "@maozai/a2ui";

// Highlight a single explicit total only. Never add subgroup counts or infer a funnel.
export function reportSummary(root) {
  const tables = [];
  if (root.type !== "Column" || root.children.some((n) => n.type === "MetricStrip")) return;
  for (const n of root.children) {
    if (n.type === "DataTable") tables.push(n.data);
    if (n.type === "Text")
      splitText(n.text, (t) => {
        if (t.rows) tables.push(t);
      });
  }
  if (tables.length !== 1) return;
  const { headers, rows } = tables[0];
  const totals = rows.filter((row) => ["合计", "总计"].includes(row[0]?.trim()));
  if (totals.length !== 1 || headers.length < 3 || headers.length > 5 || new Set(headers).size !== headers.length)
    return;
  const [total] = totals;
  if (total.length !== headers.length || !total.slice(1).every((x) => /^\d{1,9}(?:\.\d{1,2})?%?$/.test(x.trim())))
    return;
  return headers.slice(1).map((label, i) => ({ label, value: total[i + 1] }));
}

export function chartUnit(values) {
  const unit = values[0]?.unit;
  return values.every((item) => item.unit === unit) ? unit : null;
}
export function measureText(value, unit) {
  return unit ? value + " " + unit : String(value);
}
