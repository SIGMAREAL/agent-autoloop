import { useState } from "react";
import { Input } from "@cloudflare/kumo/components/input";
import { Button } from "@cloudflare/kumo/components/button";
import { download } from "../workbook.mjs";
import { Table } from "@cloudflare/kumo/components/table";
import { planTable, compactTable, splitText } from "@maozai/a2ui";
export function RichText({ text, authorizeExport }) {
  const parts = [];
  splitText(text, ({ lines, headers, rows, separators }) => {
    if (lines) {
      parts.push(
        <div key={parts.length}>
          {lines
            .join("\n")
            .trim()
            .split("\n")
            .map((line, k) => {
              const heading = /^#{1,4}\s+(.+)$/.exec(line);
              const bold = (heading?.[1] ?? line)
                .split(/(\*\*[^*\n]+\*\*)/g)
                .map((s, i) => (i % 2 ? <strong key={i}>{s.slice(2, -2)}</strong> : s));
              return heading ? <h2 key={k}>{bold}</h2> : <div key={k}>{line ? bold : <br />}</div>;
            })}
        </div>,
      );
      return;
    }
    parts.push(
      <FilterTable
        key={parts.length}
        headers={headers}
        data={rows}
        separators={separators}
        authorizeExport={authorizeExport}
      />,
    );
  });
  return <div className="doc-text">{parts}</div>;
}
function FilterTable({ headers, data, separators, authorizeExport }) {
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
        <div
          className="adaptive-grid"
          data-wide={plan.columns.length > 5 || undefined}
          data-dense={(plan.columns.length <= 4 && plan.columns.slice(1).every((c) => c.numeric)) || undefined}
        >
          <Table>
            <Table.Header>
              <Table.Row>
                {plan.columns.map(({ name, align }, i) => (
                  <Table.Head style={{ textAlign: align, width: (weights[i] * 100) / sum + "%" }} key={i}>
                    {name}
                  </Table.Head>
                ))}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {visible.map(({ row, fold, summary, key }, i) => (
                <Table.Row key={i} data-total={summary || undefined}>
                  {row.map((v, j) => (
                    <Table.Cell key={j} data-label={plan.columns[j].name} style={{ textAlign: plan.columns[j].align }}>
                      {fold && j === 0 ? (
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
                      )}
                    </Table.Cell>
                  ))}
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
      )}
    </div>
  );
}
