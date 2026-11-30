import { fileTypeFromBuffer } from "file-type";
import { ApiError, invalid } from "../errors";
import { Semaphore } from "../lib/semaphore";
import { RateWindow } from "../lib/rate-window";
import { normalizeUrl } from "../lib/url";
import { ICON_CSP } from "./icons";

/** Lấy icon từ link (ADR 0005). Portal KHÔNG ra Internet: việc tải do container `fetcher` (mạng egress) làm. */
export const FETCH_MAX_BYTES = 1024 * 1024;
/** Fetcher có hạn chót 8 giây; portal chờ tối đa 10 giây (gồm kết nối + truyền ảnh về). */
export const FETCHER_WAIT_MS = 10_000;
export const FETCH_PER_MINUTE = 20;

const limiter = new RateWindow(FETCH_PER_MINUTE, 60_000);
const gate = new Semaphore(4, 8, "Đang lấy nhiều icon cùng lúc. Vui lòng thử lại sau ít giây.");

/** ICO theo ICONDIR: reserved 0, type 1, count >= 1, đủ chỗ cho bảng ICONDIRENTRY (16 byte/mục). */
export function isIco(b: Uint8Array): boolean {
  if (b.length < 22 || b[0] !== 0 || b[1] !== 0 || b[2] !== 1 || b[3] !== 0) return false;
  const count = b[4]! | (b[5]! << 8);
  return count >= 1 && count <= 256 && b.length >= 6 + count * 16;
}

/** Mime theo MAGIC BYTES (png/jpeg/webp/gif/ico), không tin Content-Type của fetcher. */
export async function detectFetchedMime(b: Uint8Array): Promise<string | null> {
  if (isIco(b)) return "image/x-icon";
  const ft = await fileTypeFromBuffer(b);
  if (ft?.mime.startsWith("image/")) return ft.mime;
  // file-type nhận XML (kể cả SVG có <?xml ...?>) là application/xml: không loại ở đây, để isSvgText quyết định.
  return isSvgText(b) ? "image/svg+xml" : null;
}

/**
 * SVG chỉ được chuyển TIẾP cho trình duyệt của người dùng để vẽ lại thành PNG (trong <img>: không chạy script, không tải tài nguyên ngoài).
 * Máy chủ không bao giờ lưu hay phục vụ SVG; PUT icon vẫn chỉ nhận PNG do client tạo.
 */
export function isSvgText(b: Uint8Array): boolean {
  if (b.length < 8 || b.length > FETCH_MAX_BYTES) return false;
  const head = new TextDecoder("utf-8").decode(b.subarray(0, 2048)).replace(/^\uFEFF/, "");
  return /^\s*(?:<\?xml[^>]{0,500}>\s*)?(?:<!--[\s\S]{0,2000}?-->\s*)*(?:<!DOCTYPE[^>]{0,1000}>\s*)?<svg[\s>]/i.test(head);
}

const fetcherUrl = () => (process.env.FETCHER_URL?.trim() || "http://fetcher:3200").replace(/\/+$/, "");

/** Lỗi từ fetcher -> [mã HTTP của portal, thông báo tiếng Việt]. */
const MSG: Record<string, ["validation" | "bad_gateway", string]> = {
  invalid_url: ["validation", "Địa chỉ không hợp lệ. Chỉ nhận http:// hoặc https://, cổng 80/443/8080/8443, không kèm tên đăng nhập."],
  blocked_address: ["validation", "Địa chỉ nội bộ/LAN không lấy được (bị chặn có chủ ý). Hãy tải tệp ảnh lên."],
  not_image: ["validation", "Địa chỉ này không trả về ảnh hợp lệ (PNG, JPEG, WebP, GIF, SVG, ICO, BMP, AVIF…)."],
  no_icon: ["validation", "Không tìm thấy icon trên trang này. Hãy dán link ảnh trực tiếp hoặc tải tệp lên."],
  too_large: ["validation", "Ảnh quá lớn (tối đa 1 MB). Hãy chọn ảnh nhỏ hơn."],
  unreachable: ["bad_gateway", "Không tải được địa chỉ này (không kết nối được hoặc không tìm thấy tên miền)."],
  timeout: ["bad_gateway", "Hết thời gian chờ khi tải địa chỉ này (tối đa 8 giây)."],
  bad_status: ["bad_gateway", "Trang trả về lỗi hoặc không cho tải."],
  too_many_redirects: ["bad_gateway", "Địa chỉ chuyển hướng quá nhiều lần."],
};
const DOWN = "Dịch vụ lấy icon không khả dụng lúc này. Hãy tải tệp ảnh lên.";

/** Kiểm tra link người dùng dán: chỉ http(s), không userinfo, <= 2048. Fetcher kiểm lại đầy đủ (SSRF). */
export function parseFetchUrl(raw: string): string {
  const u = normalizeUrl(raw);
  if (!u || u.startsWith("/")) throw invalid("Địa chỉ phải bắt đầu bằng http:// hoặc https://", { url: "Địa chỉ không hợp lệ" });
  return u;
}

async function readLimited(res: Response, max: number): Promise<Uint8Array | null> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function callFetcher(url: string): Promise<{ bytes: Uint8Array; sourceUrl: string }> {
  const token = process.env.FETCHER_TOKEN ?? "";
  if (!token || /CHANGE_ME/i.test(token)) {
    console.error("[icon-fetch] thiếu FETCHER_TOKEN");
    throw new ApiError("bad_gateway", DOWN);
  }
  let res: Response;
  try {
    res = await fetch(`${fetcherUrl()}/fetch`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-fetcher-token": token },
      body: JSON.stringify({ url, kind: "auto" }),
      redirect: "manual",
      signal: AbortSignal.timeout(FETCHER_WAIT_MS),
    });
  } catch (e) {
    console.error("[icon-fetch] không gọi được fetcher:", e instanceof Error ? e.name : "unknown");
    throw new ApiError("bad_gateway", e instanceof Error && e.name === "TimeoutError" ? MSG.timeout![1] : DOWN);
  }
  try {
    if (res.ok) {
      const bytes = await readLimited(res, FETCH_MAX_BYTES);
      if (!bytes) throw new ApiError("validation", MSG.too_large![1], { fields: { url: "Ảnh quá lớn" } });
      return { bytes, sourceUrl: decodeSource(res.headers.get("x-source-url")) };
    }
    let code = "";
    try {
      code = String(((await res.json()) as { error?: { code?: unknown } })?.error?.code ?? "");
    } catch { /* không phải JSON */ }
    const m = MSG[code];
    if (!m) {
      console.error("[icon-fetch] fetcher trả", res.status, code);
      throw new ApiError("bad_gateway", DOWN);
    }
    throw new ApiError(m[0], m[1], m[0] === "validation" ? { fields: { url: m[1] } } : undefined);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError("bad_gateway", DOWN);
  }
}

function decodeSource(h: string | null): string {
  try { return h ? decodeURIComponent(h) : ""; } catch { return ""; }
}

/** Toàn bộ luồng của route: giới hạn tần suất -> kiểm URL -> gọi fetcher -> kiểm lại magic bytes -> Response ảnh thô. */
export async function fetchIconResponse(userId: string, rawUrl: string): Promise<Response> {
  const wait = limiter.hit(userId);
  if (wait !== null) {
    throw new ApiError("rate_limited", `Bạn lấy icon quá nhanh (tối đa ${FETCH_PER_MINUTE} lần mỗi phút). Thử lại sau ${wait} giây.`, { headers: { "Retry-After": String(wait) } });
  }
  const url = parseFetchUrl(rawUrl);
  const { bytes, sourceUrl } = await gate.run(() => callFetcher(url));
  if (bytes.byteLength === 0 || bytes.byteLength > FETCH_MAX_BYTES) throw new ApiError("bad_gateway", DOWN);
  const mime = await detectFetchedMime(bytes);
  if (!mime) throw new ApiError("validation", MSG.not_image![1], { fields: { url: MSG.not_image![1] } });
  return new Response(bytes as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Length": String(bytes.byteLength),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": ICON_CSP,
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "no-store",
      "X-Icon-Source": encodeURIComponent(sourceUrl),
    },
  });
}
