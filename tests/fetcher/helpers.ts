import http from "node:http";
import type { AddressInfo } from "node:net";

export const PUBLIC_IP = "93.184.216.34"; // vai trò "IP công cộng"; dial() đưa về máy chủ thử, KHÔNG ra Internet
export const dialLocal = (ip: string) => (ip.includes(":") ? "::1" : "127.0.0.1");

/** lookup tiêm được: bảng tên -> địa chỉ (hoặc hàm cho DNS đổi theo lần gọi). */
export function stubLookup(table: Record<string, string[] | (() => string[])>) {
  const calls: string[] = [];
  const fn = (host: string, _o: unknown, cb: (e: Error | null, r?: { address: string; family: number }[]) => void) => {
    calls.push(host);
    const v = table[host];
    if (!v) return cb(Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }));
    const list = typeof v === "function" ? v() : v;
    cb(null, list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
  };
  return Object.assign(fn, { calls });
}

export async function startServer(handler: http.RequestListener) {
  const s = http.createServer(handler);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as AddressInfo).port;
  return { port, close: () => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); }) };
}

/** Tập hợp các ICO/PNG tối thiểu cho test. */
export function icoOf(entries: { w: number; h: number; png?: boolean }[]): Buffer {
  const head = Buffer.alloc(6 + entries.length * 16);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(entries.length, 4);
  entries.forEach((e, i) => {
    const o = 6 + i * 16;
    head[o] = e.w >= 256 ? 0 : e.w; head[o + 1] = e.h >= 256 ? 0 : e.h;
    head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(8, o + 8); head.writeUInt32LE(head.length, o + 12);
  });
  return Buffer.concat([head, Buffer.alloc(8, 1)]);
}
