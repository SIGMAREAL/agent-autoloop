import hljs from "highlight.js/lib/common";
import purify from "dompurify";
export default function Code({ source, language }) {
  if (!hljs.getLanguage(language))
    return (
      <pre>
        <code>{source}</code>
      </pre>
    );
  const html = hljs.highlight(source, { language }).value;
  return (
    <pre>
      <code
        dangerouslySetInnerHTML={{ __html: purify.sanitize(html, { ALLOWED_TAGS: ["span"], ALLOWED_ATTR: ["class"] }) }}
      />
    </pre>
  );
}
