import { useState } from "react";
import { Input } from "@cloudflare/kumo/components/input";
import { Button } from "@cloudflare/kumo/components/button";
import { download } from "../workbook.mjs";
import { Table } from "@cloudflare/kumo/components/table";
import { splitText } from "@maozai/a2ui";
export function RichText({ text, authorizeExport }) {
  const parts = [];
  splitText(text, ({ lines, headers, rows }) => {
    if (lines) {
      parts.push(
        <div key={parts.length}>
          {lines.map((line, k) => {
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
    parts.push(<FilterTable key={parts.length} headers={headers} data={rows} authorizeExport={authorizeExport} />);
  });
  return <div className="doc-text">{parts}</div>;
}
function FilterTable({ headers, data, authorizeExport }) {
  const [q, set] = useState("");
  const rows = data.filter((r) => r.join(" ").toLowerCase().includes(q.toLowerCase()));
  return (
    <div>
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
      <div className="scroll">
        {" "}
        <Table>
          <Table.Header>
            <Table.Row>
              {headers.map((h, i) => (
                <Table.Head key={i}>{h}</Table.Head>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((r, i) => (
              <Table.Row key={i}>
                {r.map((c, j) => (
                  <Table.Cell key={j}>{c}</Table.Cell>
                ))}
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      </div>
    </div>
  );
}
