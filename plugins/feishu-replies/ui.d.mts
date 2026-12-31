export function messageView(title: string, answer: string, progress?: boolean): any;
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
export function loadView(stateDir: string | undefined, ref: string): any;
export function saveView(stateDir: string, view: unknown): string;
export function pullRequestViews(result: any): any[];
export function pullRequestNotice(pr: {
  repo: string;
  number: number;
  title: string;
  author: string;
  draft: boolean;
  createdAt: string;
  updatedAt?: string | null;
  avatarUrl?: string | null;
  state?: string;
  mergedAt?: string | null;
}): any;
export function issueCreatedView(repository: string, issue: any): any;
export function issueResultView(result: any): any;

export function renderSlackA2ui(
  view: unknown,
): Promise<{ text: string; blocks: any[]; unfurl_links: boolean; unfurl_media: boolean }>;
