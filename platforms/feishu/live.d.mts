export function destination(relay: unknown): [string, string];
export class LiveReplies {
  constructor(config: unknown, target: string);
  close(): void;
  canLink(cardId: number, config: unknown): boolean;
  claim(cardId: number): string | null;
  tick(send: (payload: unknown, ref: string | null, key: string) => Promise<string>): Promise<void>;
}
export function memberSubject(
  db: import("node:sqlite").DatabaseSync,
  card: number,
  rule: string,
  source: string,
): string;
