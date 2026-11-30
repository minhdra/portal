import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as iconFetch } from "@/app/api/icon-fetch/route";
import { FETCH_PER_MINUTE } from "@/server/services/icon-fetch";
import { createFetcherServer } from "../../fetcher/server.mjs";
import { PNG } from "./fixtures";
import { call, jsonOf, session } from "./helpers";
import { PUBLIC_IP, dialLocal, icoOf, startServer, stubLookup } from "../fetcher/helpers";

const TOKEN = "portal-test-token-0123456789abcdef";
type Reply = (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void;
let reply: Reply = (_q, _b, r) => r.end();
const received: { token?: string; body?: unknown }[] = [];
let stub: { close: () => Promise<void>; port: number };
let s: Awaited<ReturnType<typeof session>>;
const saved = { url: process.env.FETCHER_URL, token: process.env.FETCHER_TOKEN };

beforeAll(async () => {
  stub = await startServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      received.push({ token: req.headers["x-fetcher-token"] as string, body: (() => { try { return JSON.parse(b); } catch { return b; } })() });
      reply(req, b, res);
    });
  });
  process.env.FETCHER_URL = `http://127.0.0.1:${stub.port}`;
  process.env.FETCHER_TOKEN = TOKEN;
});
// Mỗi test một người dùng mới: bộ đếm tần suất tính theo người dùng (test 429 riêng ở cuối).
beforeEach(async () => { s = await session(); });
afterAll(async () => {
  await stub.close();
  for (const [k, v] of [["FETCHER_URL", saved.url], ["FETCHER_TOKEN", saved.token]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const post = (body: unknown, o: { cookie?: string | null; origin?: string | null; raw?: string } = {}) =>
  call(iconFetch, "/api/icon-fetch", {
    method: "POST", body: o.raw ?? body, cookie: o.cookie === undefined ? s.cookie : o.cookie, ...(o.origin !== undefined ? { origin: o.origin } : {}),
  });
const fetcherReplies = (status: number, ct: string, body: Uint8Array | string, extra: Record<string, string> = {}): Reply => (_q, _b, res) => {
  res.writeHead(status, { "Content-Type": ct, ...extra });
  res.end(body);
};
const errReply = (status: number, code: string) => fetcherReplies(status, "application/json", JSON.stringify({ error: { code } }));

describe("POST /api/icon-fetch: xác thực và kiểm tra đầu vào", () => {
  it("chưa đăng nhập -> 401; thiếu Origin -> 403; Origin lạ -> 403 (và KHÔNG gọi fetcher)", async () => {
    received.length = 0;
    expect((await post({ url: "https://example.com" }, { cookie: null })).status).toBe(401);
    expect((await post({ url: "https://example.com" }, { origin: null })).status).toBe(403);
    expect((await post({ url: "https://example.com" }, { origin: "http://evil.example" })).status).toBe(403);
    expect(received.length).toBe(0);
  });
  it("URL xấu -> 422 tiếng Việt, không gọi fetcher", async () => {
    received.length = 0;
    for (const bad of [{}, { url: "" }, { url: "   " }, { url: 5 }, { url: "ftp://example.com/x" }, { url: "/x/y" }, { url: "javascript:alert(1)" }, { url: "http://u:p@example.com/" }, { url: "not a url" }, { url: "https://example.com/" + "a".repeat(2100) }]) {
      const r = await post(bad);
      expect(r.status, JSON.stringify(bad).slice(0, 60)).toBe(422);
      const j = await jsonOf(r);
      expect(j.error.code).toBe("validation");
      expect(j.error.message).toMatch(/[a-zàáảãạăâđêôơư]/i);
    }
    expect((await post(null, { raw: "{không phải json" })).status).toBe(422);
    expect(received.length).toBe(0);
  });
});

describe("POST /api/icon-fetch: qua fetcher", () => {
  it("ảnh hợp lệ -> bytes đúng, Content-Type từ magic bytes, header an toàn; gửi token và URL chuẩn hoá cho fetcher", async () => {
    reply = fetcherReplies(200, "image/png", PNG, { "X-Source-Url": encodeURIComponent("https://example.com/logo.png") });
    received.length = 0;
    const r = await post({ url: "  https://Example.com/logo.png " });
    expect(r.status).toBe(200);
    expect(Buffer.from(await r.arrayBuffer()).equals(PNG)).toBe(true);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-security-policy")).toMatch(/default-src 'none'.*sandbox/);
    expect(decodeURIComponent(r.headers.get("x-icon-source")!)).toBe("https://example.com/logo.png");
    expect(received[0]!.token).toBe(TOKEN);
    expect(received[0]!.body).toEqual({ url: "https://example.com/logo.png", kind: "auto" });
  });
  it("SVG (có/không khai báo <?xml, BOM) được chuyển tiếp là image/svg+xml", async () => {
    const svg = "<svg xmlns='http://www.w3.org/2000/svg' width='252' height='75' viewBox='0 0 252 75'><rect width='8' height='8'/></svg>";
    for (const body of [svg, `<?xml version="1.0" encoding="UTF-8"?>\n${svg}`, `\uFEFF<?xml version="1.0"?>\n<!-- c -->\n${svg}`]) {
      reply = fetcherReplies(200, "image/svg+xml", body);
      const r = await post({ url: "https://example.com/logo.svg" });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toBe("image/svg+xml");
    }
  });
  it("Content-Type do fetcher khai KHÔNG được tin: PNG khai image/svg+xml vẫn ra image/png; ICO ra image/x-icon", async () => {
    reply = fetcherReplies(200, "image/svg+xml", PNG);
    expect((await post({ url: "https://example.com/a" })).headers.get("content-type")).toBe("image/png");
    const ico = icoOf([{ w: 16, h: 16 }, { w: 64, h: 64 }]);
    reply = fetcherReplies(200, "text/html", ico);
    const r = await post({ url: "https://example.com/favicon.ico" });
    expect(r.headers.get("content-type")).toBe("image/x-icon");
    expect(Buffer.from(await r.arrayBuffer()).equals(ico)).toBe(true);
  });
  it("fetcher trả thứ không phải ảnh (HTML/EXE) -> 422, không chuyển tiếp thân", async () => {
    for (const body of ["<html><script>alert(1)</script></html>", "<html><svg xmlns='http://www.w3.org/2000/svg'/></html>", "MZ\x90\x00\x03"]) {
      reply = fetcherReplies(200, "image/png", body);
      const r = await post({ url: "https://example.com/a" });
      expect(r.status).toBe(422);
      expect((await jsonOf(r)).error.message).toMatch(/không trả về ảnh/);
    }
  });
  it("ảnh > 1 MB từ fetcher bị cắt -> 422 quá lớn", async () => {
    reply = fetcherReplies(200, "image/png", Buffer.concat([PNG, Buffer.alloc(1024 * 1024 + 10)]));
    const r = await post({ url: "https://example.com/big.png" });
    expect(r.status).toBe(422);
    expect((await jsonOf(r)).error.message).toMatch(/quá lớn/);
  });
  it.each([
    ["invalid_url", 400, 422, /không hợp lệ/],
    ["blocked_address", 403, 422, /nội bộ\/LAN/],
    ["not_image", 422, 422, /không trả về ảnh/],
    ["no_icon", 404, 422, /Không tìm thấy icon/],
    ["too_large", 413, 422, /quá lớn/],
    ["unreachable", 502, 502, /Không tải được/],
    ["timeout", 504, 502, /Hết thời gian/],
    ["bad_status", 502, 502, /lỗi/],
    ["too_many_redirects", 502, 502, /chuyển hướng/],
  ])("lỗi fetcher %s -> %i thành HTTP %i, thông báo tiếng Việt", async (code, fs, status, msg) => {
    reply = errReply(fs, code);
    const r = await post({ url: "https://example.com/a" });
    expect(r.status).toBe(status);
    expect((await jsonOf(r)).error.message).toMatch(msg);
  });
  it("fetcher hỏng/không rõ/từ chối token/không chạy -> 502 'Dịch vụ lấy icon không khả dụng'", async () => {
    for (const r0 of [errReply(500, "internal"), errReply(401, "unauthorized"), errReply(503, "busy"), fetcherReplies(200, "image/png", ""), fetcherReplies(500, "text/plain", "boom")]) {
      reply = r0;
      const r = await post({ url: "https://example.com/a" });
      expect(r.status).toBe(502);
      expect((await jsonOf(r)).error.message).toMatch(/không khả dụng/);
    }
    // Không có tiến trình nào nghe ở địa chỉ fetcher
    const tmp = http.createServer();
    await new Promise<void>((ok) => tmp.listen(0, "127.0.0.1", ok));
    const dead = (tmp.address() as AddressInfo).port;
    await new Promise<void>((ok) => tmp.close(() => ok()));
    const old = process.env.FETCHER_URL;
    process.env.FETCHER_URL = `http://127.0.0.1:${dead}`;
    try {
      const r = await post({ url: "https://example.com/a" });
      expect(r.status).toBe(502);
      expect((await jsonOf(r)).error.message).toMatch(/không khả dụng/);
    } finally { process.env.FETCHER_URL = old; }
  });
  it("thiếu FETCHER_TOKEN ở portal -> 502 (không gọi fetcher)", async () => {
    const old = process.env.FETCHER_TOKEN;
    delete process.env.FETCHER_TOKEN;
    received.length = 0;
    try {
      expect((await post({ url: "https://example.com/a" })).status).toBe(502);
      process.env.FETCHER_TOKEN = "CHANGE_ME_RANDOM_HEX_AT_LEAST_24_CHARS"; // giá trị mẫu cũng bị coi là thiếu
      expect((await post({ url: "https://example.com/a" })).status).toBe(502);
      expect(received.length).toBe(0);
    } finally { process.env.FETCHER_TOKEN = old; }
  });
});

describe("POST /api/icon-fetch: toàn tuyến với fetcher THẬT (DNS giả, máy chủ đích cục bộ)", () => {
  let origin: { port: number; close: () => Promise<void> };
  let fetcher: http.Server;
  let fetcherPort = 0;
  const ico = icoOf([{ w: 32, h: 32 }]);
  beforeAll(async () => {
    origin = await startServer((req, res) => {
      if (req.url === "/") { res.writeHead(200, { "Content-Type": "text/html" }); return res.end('<link rel="icon" href="/favicon.ico">'); }
      res.writeHead(200, { "Content-Type": "image/x-icon" });
      res.end(ico);
    });
    fetcher = createFetcherServer({ token: TOKEN, lookup: stubLookup({ "pub.test": [PUBLIC_IP], "lan.test": ["192.168.10.222"] }), dial: dialLocal, allowedPorts: [origin.port] });
    await new Promise<void>((r) => fetcher.listen(0, "127.0.0.1", r));
    fetcherPort = (fetcher.address() as AddressInfo).port;
  });
  afterAll(async () => { await origin.close(); fetcher.closeAllConnections(); await new Promise<void>((r) => fetcher.close(() => r())); });
  const withFetcher = async <T,>(token: string, fn: () => Promise<T>) => {
    const [u, t] = [process.env.FETCHER_URL, process.env.FETCHER_TOKEN];
    process.env.FETCHER_URL = `http://127.0.0.1:${fetcherPort}`;
    process.env.FETCHER_TOKEN = token;
    try { return await fn(); } finally { process.env.FETCHER_URL = u; process.env.FETCHER_TOKEN = t; }
  };

  it("trang web -> favicon.ico: bytes ICO đúng", () => withFetcher(TOKEN, async () => {
    const r = await post({ url: `http://pub.test:${origin.port}/` });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/x-icon");
    expect(Buffer.from(await r.arrayBuffer()).equals(ico)).toBe(true);
  }));
  it("địa chỉ LAN bị fetcher chặn -> 422 'Địa chỉ nội bộ/LAN'", () => withFetcher(TOKEN, async () => {
    for (const host of ["lan.test", "127.0.0.1", "localhost", "169.254.169.254", "[::1]"]) {
      const r = await post({ url: `http://${host}:${origin.port}/` });
      expect(r.status, host).toBe(422);
      expect((await jsonOf(r)).error.message, host).toMatch(/nội bộ\/LAN/);
    }
  }));
  it("token portal gửi sai -> fetcher từ chối (401) -> portal báo 502, không lấy được ảnh", () => withFetcher("token-sai-token-sai-token-sai-xx", async () => {
    const r = await post({ url: `http://pub.test:${origin.port}/` });
    expect(r.status).toBe(502);
    expect(r.headers.get("content-type")).toMatch(/json/);
  }));
});

describe("POST /api/icon-fetch: giới hạn tần suất", () => {
  it(`quá ${FETCH_PER_MINUTE} lần/phút -> 429 kèm Retry-After; người dùng khác không bị ảnh hưởng`, async () => {
    reply = fetcherReplies(200, "image/png", PNG);
    const u1 = await session();
    const u2 = await session();
    for (let i = 0; i < FETCH_PER_MINUTE; i++) expect((await post({ url: "https://example.com/a" }, { cookie: u1.cookie })).status, String(i)).toBe(200);
    const r = await post({ url: "https://example.com/a" }, { cookie: u1.cookie });
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await jsonOf(r)).error.code).toBe("rate_limited");
    expect((await post({ url: "https://example.com/a" }, { cookie: u2.cookie })).status).toBe(200);
  });
});
