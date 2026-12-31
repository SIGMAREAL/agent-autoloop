type Platform = { id: string; capabilities: readonly string[]; eventType?: string; schema?: string };
export function platform(id: string): Platform;
export function authorize(config: Record<string, unknown>, capability: string): Platform;
export function permissions(config: Record<string, unknown>): Platform;
