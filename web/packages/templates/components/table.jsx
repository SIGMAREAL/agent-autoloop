import { useState } from "react";
import { Input } from "@cloudflare/kumo/components/input";
import { Button } from "@cloudflare/kumo/components/button";
import { download } from "../workbook.mjs";
import { Table } from "@cloudflare/kumo/components/table";
import { planTable, compactTable } from "@maozai/a2ui";

export function DataGrid({ label, columns, rows, dense = false, sortable = false }) {
  return (
    <div className="grid-frame">
      <div
        className="adaptive-grid"
        data-wide={(!sortable && columns.length > 5) || undefined}
        data-dense={dense || undefined}
        data-sortable={sortable || undefined}
      >
        <Table className="ui-grid" aria-label={label}>
          <Table.Header>
            <Table.Row>
              {columns.map(({ name, head, align, width, sticky, className }, i) => (
                <Table.Head key={i} sticky={sticky} className={className} style={{ textAlign: align, width }}>
                  {head ?? name}
                </Table.Head>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map(({ id, cells, ...props }, i) => (
              <Table.Row key={id ?? i} {...props}>
                {cells.map((cell, j) => (
                  <Table.Cell
                    key={j}
                    sticky={columns[j]?.sticky}
                    data-label={columns[j]?.name}
                    style={{ textAlign: columns[j]?.align }}
                  >
                    {cell}
                  </Table.Cell>
                ))}
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      </div>
    </div>
  );
}
export function FilterTable({ headers, data, separators, authorizeExport }) {
  const [q, set] = useState("");
  const [closed, toggle] = useState(new Set());
  const rows = data.filter((r) => r.join(" ").toLowerCase().includes(q.toLowerCase()));
  const plan = compactTable(planTable({ headers, rows, separators }));
  const size = plan.compact ? plan.grouped[0].items.length : 1;
  const visible = plan.rows.flatMap((row, index) => {
    const key = plan.grouped[Math.floor(index / size)]?.key;
    const fold = plan.compact && plan.summary[index];
    if (plan.compact && !fold && !q && closed.has(key)) return [];
    return [{ row, key, fold: fold && !q, summary: plan.summary[index] }];
  });
  const weights = plan.columns.map((c, i) =>
    plan.compact ? (i === 0 ? 19 : 10) : Math.min(20, Math.max(c.numeric ? 8 : 12, c.size)),
  );
  const sum = weights.reduce((a, b) => a + b, 0);
  return (
    <div className="adaptive">
      <div className="desk-line">
        <Input aria-label="筛选表格" placeholder="筛选表格" value={q} onChange={(e) => set(e.target.value)} />
        <Button
          variant="outline"
          disabled={!rows.length}
          onClick={async () => {
            if (!authorizeExport || (await authorizeExport())) await download("表格", [headers, ...rows]);
          }}
        >
          导出 {rows.length} 行
        </Button>
      </div>
      {!rows.length ? (
        <p role="status">没有匹配的记录</p>
      ) : (
        <DataGrid
          dense={plan.columns.length <= 4 && plan.columns.slice(1).every((c) => c.numeric)}
          label="数据明细"
          columns={plan.columns.map((c, i) => ({ ...c, width: (weights[i] * 100) / sum + "%" }))}
          rows={visible.map(({ row, fold, summary, key }) => ({
            "data-total": summary || undefined,
            cells: row.map((v, j) =>
              fold && j === 0 ? (
                <button
                  type="button"
                  className="expand-band"
                  aria-expanded={!closed.has(key)}
                  onClick={() =>
                    toggle((old) => {
                      const next = new Set(old);
                      if (next.has(key)) next.delete(key);
                      else next.add(key);
                      return next;
                    })
                  }
                >
                  <span aria-hidden="true">{closed.has(key) ? "▸" : "▾"}</span>
                  <span>
                    {key}
                    <small>{v.slice(key.length).trim()}</small>
                  </span>
                </button>
              ) : (
                <span>{plan.compact ? v.trimStart() : v}</span>
              ),
            ),
          }))}
        />
      )}
    </div>
  );
}
