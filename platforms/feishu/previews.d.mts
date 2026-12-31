import type { MediaResolver } from "./ui.mjs";
export function assetResolver(options: {
  command: string[];
  profile: string;
  signal: AbortSignal;
  log: (line: string) => void;
  ffmpeg?: string;
}): MediaResolver;
