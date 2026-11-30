import type http from "node:http";
export const TOTAL_TIMEOUT_MS: number;
export const MIN_TOKEN_LENGTH: number;
export function tokenMatches(given: unknown, expected: string): boolean;
export function createFetcherServer(cfg: {
  token: string;
  lookup?: (host: string, opts: any, cb: any) => void;
  dial?: (ip: string) => string;
  allowedPorts?: number[];
  timeoutMs?: number;
}): http.Server;
