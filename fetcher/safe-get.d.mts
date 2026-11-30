export const MAX_IMAGE_BYTES: number;
export const MAX_HTML_BYTES: number;
export const MAX_REDIRECTS: number;
export interface GetOptions {
  signal?: AbortSignal;
  lookup?: (host: string, opts: any, cb: any) => void;
  dial?: (ip: string) => string;
  allowedPorts?: number[];
  accept?: "any" | "image";
  maxRedirects?: number;
}
export function resolveChecked(target: { host: string; ipLiteral: string | null }, opts: GetOptions): Promise<{ address: string; family: number }[]>;
export function safeGet(rawUrl: string, opts?: GetOptions): Promise<{ finalUrl: string; contentType: string; kind: "image" | "html"; body: Buffer; truncated: boolean }>;
