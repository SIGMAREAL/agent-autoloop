export function deliver(
  config: Record<string, unknown>,
  event: Record<string, unknown>,
  id: string,
  send?: (url: string, opts: RequestInit) => Promise<Response>,
): Promise<void>;
