export const DEFAULT_PORTS: number[];
export const MAX_URL_LENGTH: number;
export function parsePorts(s: string | undefined): number[];
export function parseTarget(raw: string, allowedPorts?: number[]): { url: URL; host: string; port: number; ipLiteral: string | null };
