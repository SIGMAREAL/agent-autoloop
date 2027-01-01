import { splitText } from "@maozai/a2ui";
import { FilterTable } from "../components/table.jsx";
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
