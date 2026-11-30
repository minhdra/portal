import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFetcherServer, tokenMatches } from "../../fetcher/server.mjs";
import { PNG } from "../api/fixtures";
import { PUBLIC_IP, dialLocal, startServer, stubLookup } from "./helpers";

const TOKEN = "t".repeat(40);
let origin: { port: number; close: () => Promise<void> };
let fetcherUrl = "";
let closeFetcher: () => Promise<void>;

beforeAll(async () => {
  origin = await startServer((req, res) => {
    if (req.url === "/slow") return; // treo
    if (req.url === "/page") { res.writeHead(200, { "Content-Type": "text/html" }); return res.end(`<link rel=icon href="/i.png">`); }
    res.writeHead(200, { "Content-Type": "image/png" });
    res.end(PNG);
  });
  const srv = createFetcherServer({
    token: TOKEN,
    lookup: stubLookup({ "pub.test": [PUBLIC_IP], "internal.test": ["10.0.0.9"] }),
    dial: dialLocal,
    allowedPorts: [origin.port],
    timeoutMs: 400,
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const a = srv.address() as { port: number };
  fetcherUrl = `http://127.0.0.1:${a.port}`;
  closeFetcher = () => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()); });
});
afterAll(async () => { await origin.close(); await closeFetcher(); });

const post = (body: unknown, token: string | null = TOKEN, extra: { method?: string; path?: string } = {}) =>
  fetch(`${fetcherUrl}${extra.path ?? "/fetch"}`, {
    method: extra.method ?? "POST",
    headers: { "content-type": "application/json", ...(token === null ? {} : { "x-fetcher-token": token }) },
    body: extra.method === "GET" ? undefined : JSON.stringify(body),
  });

describe("fetcher server", () => {
  it("từ chối khởi động khi thiếu/ngắn FETCHER_TOKEN", () => {
    expect(() => createFetcherServer({ token: "" })).toThrow(/FETCHER_TOKEN/);
    expect(() => createFetcherServer({ token: "ngan" })).toThrow(/FETCHER_TOKEN/);
    expect(() => createFetcherServer({} as never)).toThrow(/FETCHER_TOKEN/);
    // Giá trị mẫu của .env.example không được coi là bí mật
    expect(() => createFetcherServer({ token: "CHANGE_ME_RANDOM_HEX_AT_LEAST_24_CHARS" })).toThrow(/CHANGE_ME/);
  });
  it("token sai / thiếu / gần đúng -> 401, không chạm tới đích", async () => {
    for (const t of [null, "", "sai", TOKEN + "x", TOKEN.slice(0, -1), "T".repeat(40)]) {
      const r = await post({ url: `http://pub.test:${origin.port}/x.png` }, t);
      expect(r.status, String(t)).toBe(401);
      expect((await r.json()).error.code).toBe("unauthorized");
    }
  });
  it("tokenMatches: so khớp chính xác, khác độ dài vẫn an toàn", () => {
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches(TOKEN + "a", TOKEN)).toBe(false);
    expect(tokenMatches(undefined, TOKEN)).toBe(false);
  });
  it("ảnh hợp lệ -> 200 đúng bytes, Content-Type từ magic bytes, nosniff", async () => {
    const r = await post({ url: `http://pub.test:${origin.port}/x.png`, kind: "image" });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(decodeURIComponent(r.headers.get("x-source-url")!)).toBe(`http://pub.test:${origin.port}/x.png`);
    expect(Buffer.from(await r.arrayBuffer()).equals(PNG)).toBe(true);
  });
  it("trang HTML -> icon từ <link>; không bao giờ trả HTML thô", async () => {
    const r = await post({ url: `http://pub.test:${origin.port}/page` });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
  });
  it("lỗi: URL xấu 400, địa chỉ nội bộ 403, treo -> 504", async () => {
    expect((await post({ url: "ftp://pub.test/" })).status).toBe(400);
    expect((await post({ url: 5 })).status).toBe(400);
    expect((await post("không phải json")).status).toBe(400);
    const b = await post({ url: `http://internal.test:${origin.port}/` });
    expect(b.status).toBe(403);
    expect((await b.json()).error.code).toBe("blocked_address");
    for (const h of ["127.0.0.1", "localhost", "169.254.169.254", "portal", "postgres", "host.docker.internal", "[::1]"]) {
      const x = await post({ url: `http://${h}:${origin.port}/` });
      expect(x.status, h).toBe(403);
    }
    expect((await post({ url: `http://pub.test:${origin.port}/slow` })).status).toBe(504);
  });
  it("đường dẫn/phương thức khác -> 404; /health mở", async () => {
    expect((await post({}, TOKEN, { path: "/other" })).status).toBe(404);
    expect((await post({}, TOKEN, { method: "GET" })).status).toBe(404);
    const h = await fetch(`${fetcherUrl}/health`);
    expect(h.status).toBe(200);
  });
});
