import type { GetOptions } from "./safe-get.mjs";
export function sniffImage(b: Uint8Array): string | null;
export function extractIconCandidates(html: string, pageUrl: string): string[];
export function resolveIcon(url: string, kind: "auto" | "image", opts: GetOptions): Promise<{ body: Buffer; mime: string; sourceUrl: string }>;
