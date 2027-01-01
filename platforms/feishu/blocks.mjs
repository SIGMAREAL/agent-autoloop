import { nativeTable } from "./tables.mjs";
import { z } from "zod";
import { gap } from "@agent-autoloop/a2ui/design";
import { imageKey } from "./upload.mjs";
import { durationLabel, previewLimit, shareUrl } from "@agent-autoloop/a2ui/media-types";

const plain = (content, text_size = "normal") => ({ tag: "div", text: { tag: "plain_text", content, text_size } });
const label = z.string().min(1).max(80);
const count = z.number().finite();
const measure = z.object({ label, value: count, unit: label.optional() }).strict();
const series = z
  .object({
    label,
    type: z.enum(["bar", "line", "funnel"]),
    values: z.array(measure).min(1).max(31),
  })
  .strict();
const gallery = z
  .object({
    url: z.string().regex(shareUrl),
    items: z
      .array(
        z.object({ index: z.number().int().min(0).max(4999), name: label, kind: z.enum(["image", "video"]) }).strict(),
      )
      .min(1)
      .max(previewLimit),
  })
  .strict();

async function pictures(payload, media, surface) {
  const { url, items } = gallery.parse(payload);
  const open = surface.components.find((c) => c.id === "open");
  if (open?.action?.functionCall?.args?.url !== url || open.component !== "Button")
    throw Error("invalid_gallery_destination");
  if (!media) return [];
  const images = [];
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const i = cursor++,
        item = items[i];
      try {
        const result = await media({ ...item, url });
        if (imageKey(result?.key)) images[i] = { ...item, ...result };
      } catch {
        /* Keep the original download available when preview generation fails. */
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  const good = images.filter(Boolean),
    n = good.length;
  if (!n) return [plain("暂时无法预览，仍可下载原文件。", "notation")];
  const first = good[0];
  const body = [
    n === 1
      ? {
          tag: "img",
          img_key: first.key,
          alt: { tag: "plain_text", content: first.name },
          scale_type: "fit_horizontal",
          preview: true,
        }
      : {
          tag: "img_combination",
          combination_mode: n === 2 || n === 4 ? "bisect" : "trisect",
          img_list: good.map((m) => ({ img_key: m.key })),
        },
  ];
  const clips = good.flatMap((m, i) =>
    m.kind === "video"
      ? [
          "▶ " +
            (n > 1 ? i + 1 + " · " : "") +
            m.name +
            (Number.isFinite(m.duration) ? "  " + durationLabel(m.duration) : ""),
        ]
      : [],
  );
  if (clips.length) body.push(plain(clips.join("\n"), "notation"));
  if (n < items.length) body.push(plain("部分预览暂不可用，仍可下载原文件。", "notation"));
  return body;
}
function steps({ stage }) {
  const states = {
    queued: "● 已接收 ━━ ○ 处理中 ── ○ 完成",
    working: "✓ 已接收 ━━ ● 处理中 ── ○ 完成",
    done: "✓ 已接收 ━━ ✓ 已处理 ━━ ✓ 完成",
    stopped: "✓ 已接收 ━━ × 已停止",
  };
  if (!Object.hasOwn(states, stage)) throw Error("invalid_stage");
  return [plain(states[stage], "notation")];
}
export function renderBlock(type, data, media, surface) {
  switch (type) {
    case "DataTable": {
      const { headers, rows, align } = z
        .object({
          headers: z.array(label).min(1).max(5),
          rows: z
            .array(z.array(z.string().max(256)))
            .min(1)
            .max(20),
          align: z.array(z.enum(["left", "right"])),
        })
        .strict()
        .parse(data);
      if (align.length !== headers.length || rows.some((row) => row.length !== headers.length))
        throw Error("invalid_table");
      return [nativeTable({ headers, rows, separators: align.map((v) => (v === "right" ? "---:" : "---")) }, 6)];
    }
    case "Decision": {
      const { id, rev, label } = z
        .object({
          id: z.string().regex(/^[a-f0-9]{64}$/),
          rev: z.string().regex(/^[a-f0-9]{32}$/),
          label: z.enum(["确认创建", "确认变更"]),
        })
        .strict()
        .parse(data);
      const column = (text, choice) => ({
        tag: "column",
        width: "weighted",
        weight: 1,
        elements: [
          {
            tag: "button",
            type: choice === "confirm" ? "primary" : "default",
            width: "fill",
            text: { tag: "plain_text", content: text },
            behaviors: [{ type: "callback", value: { control: id, rev, choice } }],
          },
        ],
      });
      return [{ tag: "column_set", columns: [column(label, "confirm"), column("取消", "cancel")] }];
    }
    case "Gallery":
      return pictures(data, media, surface);
    case "Steps":
      return steps(data);
    case "MetricStrip": {
      const items = z.array(measure).min(1).max(4).parse(data.items);
      return [
        {
          tag: "column_set",
          flex_mode: "flow",
          horizontal_spacing: gap,
          columns: items.map((m) => ({
            tag: "column",
            width: "weighted",
            weight: 1,
            elements: [plain(m.label, "notation"), plain([m.value, m.unit].filter((v) => v !== undefined).join(" "))],
          })),
        },
      ];
    }
    case "Funnel":
    case "Trend":
    case "Ranking": {
      const { label, type: chart, values } = series.parse(data);
      return [
        {
          tag: "chart",
          chart_spec: {
            type: chart,
            title: { visible: true, text: label },
            data: { values },
            ...(chart === "funnel"
              ? { categoryField: "label", valueField: "value", isTransform: false }
              : { xField: "label", yField: "value" }),
          },
        },
      ];
    }
    default:
      throw Error("unsupported_a2ui_component");
  }
}
