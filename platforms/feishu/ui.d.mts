export * from "@agent-autoloop/a2ui";
export type MediaResolver = (item: {
  url: string;
  index: number;
  kind: "image" | "video";
  name: string;
}) => Promise<{ key: string; duration?: number } | null>;
export type PageTarget = { dir?: string; chat?: string; user?: string; draft?: string };
export type FormOptions = { name: string; fields: string[]; actions: string[] };
export function renderA2ui(
  view: unknown,
  options?: {
    page?: PageTarget;
    tone?: "info" | "success" | "warning" | "error" | "muted";
    update?: boolean;
    form?: FormOptions;
    media?: MediaResolver;
    image?: (url: string) => Promise<string | null>;
  },
): Promise<any>;
