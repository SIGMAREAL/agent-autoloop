export function messageView(title: string, answer: string, progress?: boolean): any;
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
export function pullDigest(rows: unknown[], start: number, url: string): any;
