import type http from "node:http";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sniffImage, extractIconCandidates, resolveIcon } from "../../fetcher/icons.mjs";
import { safeGet } from "../../fetcher/safe-get.mjs";
import { PNG } from "../api/fixtures";
import { PUBLIC_IP, dialLocal, icoOf, startServer, stubLookup } from "./helpers";

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;
let port = 0;
let close: () => Promise<void>;
let handler: Handler = (_q, r) => r.end();
const seen: http.IncomingHttpHeaders[] = [];

beforeAll(async () => {
  const s = await startServer((req, res) => { seen.push(req.headers); handler(req, res); });
  port = s.port;
  close = s.close;
});
afterAll(() => close());

const lookup = () => stubLookup({
  "pub.test": [PUBLIC_IP], "multi.test": [PUBLIC_IP, "10.0.0.5"], "v6.test": ["2606:4700::1111", PUBLIC_IP],
  "evil.test": ["127.0.0.1"], "metadata.test": ["169.254.169.254"], "internal.test": ["10.1.2.3"], "mapped.test": ["::ffff:127.0.0.1"],
});
const opts = (extra: object = {}) => ({ lookup: lookup(), dial: dialLocal, allowedPorts: [port], signal: AbortSignal.timeout(3000), ...extra });
const u = (host: string, path = "/") => `http://${host}:${port}${path}`;
const png = (res: http.ServerResponse, ct = "image/png") => { res.writeHead(200, { "Content-Type": ct }); res.end(PNG); };
const codeOf = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); } };

describe("safeGet: đường thành công", () => {
  it("lấy ảnh trực tiếp, kết nối tới IP đã kiểm (pin) và không gửi cookie/Authorization", async () => {
    handler = (_q, res) => png(res);
    seen.length = 0;
    const r = await safeGet(u("pub.test", "/a.png"), opts());
    expect(r.kind).toBe("image");
    expect(r.body.equals(PNG)).toBe(true);
    expect(seen[0]!.host).toBe(`pub.test:${port}`); // Host giữ tên miền
    expect(seen[0]!.cookie).toBeUndefined();
    expect(seen[0]!.authorization).toBeUndefined();
    expect(seen[0]!["user-agent"]).toMatch(/^portal-icon-fetcher/);
  });
  it("đọc HTML (text/html) và giải nén gzip", async () => {
    handler = (_q, res) => { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Encoding": "gzip" }); res.end(zlib.gzipSync("<html>xin chào</html>")); };
    const r = await safeGet(u("pub.test"), opts());
    expect(r.kind).toBe("html");
    expect(r.body.toString()).toContain("xin chào");
  });
  it("IPv6 + IPv4 công cộng cùng lúc: dùng được (IPv4 thử trước)", async () => {
    handler = (_q, res) => png(res);
    expect((await safeGet(u("v6.test"), opts())).kind).toBe("image");
  });
});

describe("safeGet: SSRF", () => {
  it.each([["evil.test", "127.0.0.1"], ["metadata.test", "169.254.169.254"], ["internal.test", "10.1.2.3"], ["mapped.test", "::ffff:127.0.0.1"], ["multi.test", "có IP cấm trong nhiều IP"]])(
    "DNS %s (%s) bị chặn và máy chủ đích KHÔNG nhận request", async (host) => {
      seen.length = 0;
      expect(await codeOf(safeGet(u(host), opts()))).toBe("blocked_address");
      expect(seen.length).toBe(0);
    });
  it("IP literal nội bộ bị chặn, kể cả dạng thập phân/hex/IPv4-mapped", async () => {
    seen.length = 0;
    for (const h of ["127.0.0.1", "2130706433", "0x7f.1", "[::ffff:127.0.0.1]", "[::1]", "169.254.169.254", "10.0.0.1", "192.168.10.222"]) {
      expect(await codeOf(safeGet(`http://${h}:${port}/`, opts())), h).toBe("blocked_address");
    }
    expect(seen.length).toBe(0);
  });
  it("chuyển hướng sang IP/tên nội bộ bị chặn ở mỗi bước", async () => {
    for (const target of [`http://127.0.0.1:${port}/x`, `http://evil.test:${port}/x`, `http://169.254.169.254:${port}/latest/meta-data`, `http://[::1]:${port}/`, `http://localhost:${port}/`]) {
      handler = (_q, res) => { res.writeHead(302, { Location: target }); res.end(); };
      seen.length = 0;
      expect(await codeOf(safeGet(u("pub.test"), opts())), target).toBe("blocked_address");
      expect(seen.length).toBe(1); // chỉ lần đầu tới máy chủ "công cộng"
    }
  });
  it("chuyển hướng tới scheme/cổng không cho phép bị từ chối", async () => {
    handler = (_q, res) => { res.writeHead(302, { Location: "file:///etc/passwd" }); res.end(); };
    expect(await codeOf(safeGet(u("pub.test"), opts()))).toBe("invalid_url");
    handler = (_q, res) => { res.writeHead(302, { Location: "http://pub.test:22/" }); res.end(); };
    expect(await codeOf(safeGet(u("pub.test"), opts()))).toBe("invalid_url");
  });
  it("chuyển hướng tương đối được theo; tối đa 10 lần (lần thứ 11 bị từ chối)", async () => {
    let n = 0;
    handler = (req, res) => {
      if (req.url!.startsWith("/r")) { n++; const i = Number(req.url!.slice(2)); res.writeHead(301, { Location: i >= 10 ? "/final" : `/r${i + 1}` }); return res.end(); }
      png(res);
    };
    expect((await safeGet(u("pub.test", "/r1"), opts())).kind).toBe("image"); // r1..r10->final = 10 lần chuyển
    n = 0;
    expect(await codeOf(safeGet(u("pub.test", "/r0"), opts()))).toBe("too_many_redirects"); // 11 lần
    handler = (_q, res) => { res.writeHead(302, { Location: "/loop" }); res.end(); };
    expect(await codeOf(safeGet(u("pub.test", "/loop"), opts()))).toBe("too_many_redirects");
  });
  it("DNS rebinding: lần giải thứ hai trỏ 127.0.0.1 không có tác dụng vì kết nối pin vào IP đã kiểm", async () => {
    let n = 0;
    const lk = stubLookup({ "rebind.test": () => (n++ === 0 ? [PUBLIC_IP] : ["127.0.0.1"]) });
    const dialed: string[] = [];
    handler = (_q, res) => png(res);
    const r = await safeGet(u("rebind.test"), opts({ lookup: lk, dial: (ip: string) => { dialed.push(ip); return dialLocal(ip); } }));
    expect(r.kind).toBe("image");
    expect(lk.calls.length).toBe(1); // chỉ giải DNS đúng một lần cho mỗi bước
    expect(dialed).toEqual([PUBLIC_IP]); // và chỉ kết nối tới IP đã kiểm
    // Sau khi DNS đổi, một request MỚI thấy 127.0.0.1 và bị chặn (bộ lọc chạy trên mỗi lần phân giải).
    expect(await codeOf(safeGet(u("rebind.test"), opts({ lookup: lk })))).toBe("blocked_address");
  });
  it("DNS lỗi -> unreachable; tên nội bộ không cần DNS -> blocked_address", async () => {
    expect(await codeOf(safeGet(u("nothere.test"), opts()))).toBe("unreachable");
    expect(await codeOf(safeGet(`http://localhost:${port}/`, opts()))).toBe("blocked_address");
  });
});

describe("safeGet: giới hạn", () => {
  it("ảnh > 1 MB: Content-Length lớn bị từ chối ngay; không có Content-Length thì cắt khi vượt", async () => {
    handler = (_q, res) => { res.writeHead(200, { "Content-Type": "image/png", "Content-Length": String(2 * 1024 * 1024) }); res.end(Buffer.alloc(2 * 1024 * 1024)); };
    expect(await codeOf(safeGet(u("pub.test"), opts()))).toBe("too_large");
    let sent = 0;
    handler = (_q, res) => {
      res.writeHead(200, { "Content-Type": "image/png" }); // chunked, không Content-Length
      const t = setInterval(() => { sent += 100_000; if (!res.write(Buffer.alloc(100_000))) return; if (sent > 20_000_000) { clearInterval(t); res.end(); } }, 1);
      res.on("close", () => clearInterval(t));
    };
    expect(await codeOf(safeGet(u("pub.test"), opts()))).toBe("too_large");
    expect(sent).toBeLessThan(5_000_000); // đã huỷ giữa chừng, không tải hết
  });
  it("bom gzip bị chặn theo kích thước SAU giải nén", async () => {
    handler = (_q, res) => { res.writeHead(200, { "Content-Type": "image/png", "Content-Encoding": "gzip" }); res.end(zlib.gzipSync(Buffer.alloc(50 * 1024 * 1024))); };
    expect(await codeOf(safeGet(u("pub.test"), opts()))).toBe("too_large");
  });
  it("HTML được cắt ở 256 KB (không lỗi); phần đầu vẫn dùng được", async () => {
    handler = (_q, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<link rel=icon href=/i.png>" + "x".repeat(600_000)); };
    const r = await safeGet(u("pub.test"), opts());
    expect(r.truncated).toBe(true);
    expect(r.body.length).toBe(256 * 1024);
  });
  it("hết giờ tổng 8 giây (ở đây 300 ms): máy chủ treo -> timeout", async () => {
    handler = () => { /* không trả lời */ };
    const t0 = Date.now();
    expect(await codeOf(safeGet(u("pub.test"), opts({ signal: AbortSignal.timeout(300) })))).toBe("timeout");
    expect(Date.now() - t0).toBeLessThan(2000);
    // máy chủ nhỏ giọt thân sau khi có header cũng bị cắt bởi hạn chót chung
    handler = (_q, res) => { res.writeHead(200, { "Content-Type": "image/png" }); res.write("x"); };
    expect(await codeOf(safeGet(u("pub.test"), opts({ signal: AbortSignal.timeout(300) })))).toBe("timeout");
  });
  it("Content-Type lạ bị từ chối; chỉ ảnh hoặc text/html", async () => {
    for (const ct of ["application/json", "text/plain", "application/pdf", "application/octet-stream", "application/javascript", ""]) {
      handler = (_q, res) => { if (ct) res.writeHead(200, { "Content-Type": ct }); else res.writeHead(200); res.end("{}"); };
      expect(await codeOf(safeGet(u("pub.test"), opts())), ct).toBe("not_image");
    }
    handler = (_q, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<p>"); };
    expect(await codeOf(safeGet(u("pub.test"), opts({ accept: "image" })))).toBe("not_image"); // ứng viên ảnh không được là HTML
  });
  it("mã trạng thái khác 200 -> bad_status", async () => {
    for (const s of [204, 401, 403, 404, 500]) {
      handler = (_q, res) => { res.writeHead(s); res.end(); };
      expect(await codeOf(safeGet(u("pub.test"), opts())), String(s)).toBe("bad_status");
    }
  });
  it("máy chủ đóng kết nối -> unreachable", async () => {
    handler = (req) => req.socket.destroy();
    expect(await codeOf(safeGet(u("pub.test"), opts()))).toBe("unreachable");
  });
});

describe("resolveIcon", () => {
  it("sniffImage: png/jpeg/gif/webp/ico và loại khác", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe("image/jpeg");
    expect(sniffImage(Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;"))).toBe("image/gif");
    expect(sniffImage(Buffer.concat([Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 "), Buffer.alloc(8)]))).toBe("image/webp");
    expect(sniffImage(icoOf([{ w: 16, h: 16 }]))).toBe("image/x-icon");
    for (const b of ["<html><svg/></html>", "<html></html>", "MZ\x90\x00", ""]) expect(sniffImage(Buffer.from(b)), b).toBeNull();
    expect(sniffImage(Buffer.from([0, 0, 1, 0, 5, 0, 0, 0]))).toBeNull(); // ICO cụt (khai 5 mục, không có bảng)
    expect(sniffImage(Buffer.from([0, 0, 2, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull(); // .cur
  });
  it("extractIconCandidates: rel icon/shortcut icon/apple-touch-icon, ưu tiên cỡ gần 128, bỏ svg/data:/mask-icon, tôn trọng <base>", () => {
    const html = `<head><base href="/sub/">
      <link rel="shortcut icon" href="fav.ico">
      <link rel="icon" sizes="16x16" href="/16.png">
      <link rel="icon" type="image/svg+xml" href="/i.svg">
      <link rel="apple-touch-icon" sizes="180x180" href="https://cdn.example.net/a180.png">
      <link rel='icon' sizes='512x512' href='/512.png'>
      <link rel="icon" sizes="128x128" href="/128.png?a=1&amp;b=2">
      <link rel="mask-icon" href="/mask.svg">
      <link rel="icon" href="data:image/png;base64,AAAA">
      <link rel="icon" href="javascript:alert(1)">
      <link rel="stylesheet" href="/s.css"></head>`;
    expect(extractIconCandidates(html, "https://site.example/page/x")).toEqual([
      "https://site.example/128.png?a=1&b=2",
      "https://cdn.example.net/a180.png",
      "https://site.example/sub/fav.ico", // 32 và 512 cách 128 như nhau (2 bậc): giữ thứ tự trong tài liệu
      "https://site.example/512.png",
      "https://site.example/16.png",
    ]);
    expect(extractIconCandidates("<p>không có</p>", "https://a.example/")).toEqual([]);
  });
  it("HTML -> <link rel=icon> (ảnh nằm ở máy chủ khác tên nhưng vẫn qua bộ kiểm)", async () => {
    handler = (req, res) => {
      if (req.url === "/") { res.writeHead(200, { "Content-Type": "text/html" }); return res.end(`<link rel="icon" href="http://evil.test:${port}/x.png"><link rel="icon" sizes="32x32" href="/real.png">`); }
      if (req.url === "/real.png") return png(res);
      res.writeHead(404); res.end();
    };
    const r = await resolveIcon(u("pub.test"), "auto", opts());
    expect(r.mime).toBe("image/png");
    expect(r.sourceUrl).toBe(u("pub.test", "/real.png")); // ứng viên trỏ 127.0.0.1 bị bỏ qua, chọn ứng viên hợp lệ kế tiếp
  });
  it("không có <link>: thử /favicon.ico cùng origin (sau chuyển hướng dùng origin cuối); ICO được nhận", async () => {
    const ico = icoOf([{ w: 16, h: 16 }, { w: 32, h: 32 }]);
    handler = (req, res) => {
      if (req.url === "/") { res.writeHead(200, { "Content-Type": "text/html" }); return res.end("<html><head></head></html>"); }
      if (req.url === "/favicon.ico") { res.writeHead(200, { "Content-Type": "image/x-icon" }); return res.end(ico); }
      res.writeHead(404); res.end();
    };
    const r = await resolveIcon(u("pub.test"), "auto", opts());
    expect(r.mime).toBe("image/x-icon");
    expect(r.body.equals(ico)).toBe(true);
  });
  it("không tìm được gì -> no_icon; kind=image mà trả HTML -> not_image; ảnh giả (Content-Type ảnh, thân HTML) -> not_image", async () => {
    handler = (_q, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<html></html>"); };
    expect(await codeOf(resolveIcon(u("pub.test"), "auto", opts()))).toBe("no_icon");
    expect(await codeOf(resolveIcon(u("pub.test"), "image", opts()))).toBe("not_image");
    handler = (_q, res) => { res.writeHead(200, { "Content-Type": "image/png" }); res.end("<html><script>alert(1)</script></html>"); };
    expect(await codeOf(resolveIcon(u("pub.test"), "auto", opts()))).toBe("not_image");
    // SVG được chuyển tiếp (trình duyệt vẽ lại thành PNG trong <img>); không phải SVG thì vẫn từ chối
    handler = (_q, res) => { res.writeHead(200, { "Content-Type": "image/svg+xml" }); res.end("<html><script>1</script></html>"); };
    expect(await codeOf(resolveIcon(u("pub.test"), "auto", opts()))).toBe("not_image");
    handler = (_q, res) => { res.writeHead(200, { "Content-Type": "image/svg+xml" }); res.end("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'/>"); };
    expect((await resolveIcon(u("pub.test"), "auto", opts())).mime).toBe("image/svg+xml");
  });
});
