export function run(
  command: string[],
  args: string[],
  content: string | Uint8Array,
  signal?: AbortSignal,
  timeout?: number,
): Promise<string>;

export function deliver(options: {
  command: string[];
  profile: string;
  target: string[];
  content: string;
  signal?: AbortSignal;
  timeout?: number;
  key: string;
  ref?: string | null;
  execute?: typeof run;
}): Promise<string>;
