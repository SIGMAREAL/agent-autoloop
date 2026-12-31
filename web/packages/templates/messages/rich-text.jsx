import { Table } from "@cloudflare/kumo/components/table";
import { splitText } from "@maozai/a2ui";
export function RichText({ text }) {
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
    parts.push(
      <div key={parts.length} className="scroll">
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
      </div>,
    );
  });
  return <div className="doc-text">{parts}</div>;
}
