// GET an toàn chống SSRF (ADR 0005): kiểm URL -> phân giải DNS -> kiểm MỌI địa chỉ -> kết nối thẳng tới IP đã kiểm
// (pin, Host/SNI vẫn là tên miền) -> chuyển hướng tối đa 3 lần, mỗi lần kiểm lại từ đầu.
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import { FetchError } from "./errors.mjs";
import { isPublicIp } from "./ip.mjs";
import { DEFAULT_PORTS, parseTarget } from "./url.mjs";

export const MAX_IMAGE_BYTES = 1024 * 1024;
export const MAX_HTML_BYTES = 256 * 1024;
export const MAX_REDIRECTS = 10; // mỗi bước đều kiểm tra lại SSRF; trình duyệt cho tới 20
const USER_AGENT = "portal-icon-fetcher/1.0";
const CONNECT_RETRY = new Set(["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EADDRNOTAVAIL", "ECONNRESET"]);

/**
 * @typedef {object} GetOptions
 * @property {AbortSignal} [signal]  hạn chót chung (mọi bước kể cả chuyển hướng)
 * @property {(host: string, opts: any, cb: any) => void} [lookup]  thay cho dns.lookup (tiêm khi test)
 * @property {(ip: string) => string} [dial]  đổi IP thật sự kết nối (CHỈ để test: ánh xạ IP công cộng giả về máy chủ thử)
 * @property {number[]} [allowedPorts]
 * @property {"any" | "image"} [accept]  "any": ảnh hoặc HTML; "image": chỉ ảnh
 * @property {number} [maxRedirects]
 */

/** Phân giải và trả về danh sách địa chỉ ĐÃ KIỂM (IPv4 trước). Có địa chỉ cấm -> blocked_address. */
export async function resolveChecked(target, opts) {
  let addrs;
  if (target.ipLiteral) {
    addrs = [{ address: target.ipLiteral, family: target.ipLiteral.includes(":") ? 6 : 4 }];
  } else {
    const lookup = opts.lookup ?? dns.lookup;
    addrs = await raceAbort(
      new Promise((resolve, reject) => {
        lookup(target.host, { all: true, verbatim: true }, (err, res) => (err ? reject(err) : resolve(res)));
      }),
      opts.signal,
    ).catch((e) => {
      if (e instanceof FetchError) throw e;
      throw new FetchError("unreachable", `DNS: ${e?.code ?? e?.message}`);
    });
  }
  if (!Array.isArray(addrs) || addrs.length === 0) throw new FetchError("unreachable", "DNS rỗng");
  for (const a of addrs) {
    if (!a || !isPublicIp(a.address)) throw new FetchError("blocked_address", String(a?.address));
  }
  return [...addrs].sort((a, b) => a.family - b.family);
}

function raceAbort(p, signal) {
  if (!signal) return p;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new FetchError("timeout"));
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Một request tới ĐÚNG một IP đã kiểm. Trả về (res) khi có header; thân do bên gọi đọc. */
function requestPinned(target, addr, opts) {
  return new Promise((resolve, reject) => {
    const mod = target.url.protocol === "https:" ? https : http;
    const ip = opts.dial ? opts.dial(addr.address) : addr.address;
    const fam = ip.includes(":") ? 6 : 4;
    const req = mod.request(
      {
        host: target.host, // tên miền (Host + SNI đúng) hoặc IP literal
        port: target.port,
        path: target.url.pathname + target.url.search,
        method: "GET",
        agent: false,
        signal: opts.signal,
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "image/*,text/html;q=0.9",
          "Accept-Encoding": "gzip, deflate, br",
        },
        // PIN: bỏ qua DNS, luôn trả đúng IP đã qua bộ lọc (chống DNS rebinding).
        lookup: (_h, o, cb) => (o && o.all ? cb(null, [{ address: ip, family: fam }]) : cb(null, ip, fam)),
        ...(target.url.protocol === "https:" && !target.ipLiteral ? { servername: target.host } : {}),
      },
      (res) => resolve(res),
    );
    req.on("error", (e) => reject(e));
    req.end();
  });
}

function mapNetError(e, signal) {
  if (e instanceof FetchError) return e;
  if (signal?.aborted || e?.name === "AbortError" || e?.code === "ABORT_ERR") return new FetchError("timeout");
  return new FetchError("unreachable", e?.code ?? e?.message ?? "lỗi mạng");
}

/** Đọc thân tối đa `limit` byte. truncate=true: cắt ở `limit` (HTML); false: vượt -> too_large. */
async function readBody(res, limit, truncate, signal) {
  const enc = String(res.headers["content-encoding"] ?? "identity").toLowerCase().trim();
  let stream = res;
  if (enc === "gzip" || enc === "x-gzip") stream = res.pipe(zlib.createGunzip());
  else if (enc === "deflate") stream = res.pipe(zlib.createInflate());
  else if (enc === "br") stream = res.pipe(zlib.createBrotliDecompress());
  else if (enc !== "identity" && enc !== "") throw new FetchError("not_image", `mã hoá ${enc}`);
  if (stream !== res) stream.on("error", () => undefined); // lỗi giải nén được bắt ở vòng for await bên dưới
  const chunks = [];
  let total = 0;
  let truncated = false;
  try {
    for await (const c of stream) {
      total += c.length;
      if (total > limit) {
        if (!truncate) throw new FetchError("too_large");
        chunks.push(c.subarray(0, c.length - (total - limit)));
        total = limit;
        truncated = true;
        break;
      }
      chunks.push(c);
    }
  } catch (e) {
    throw e instanceof FetchError ? e : mapNetError(e, signal);
  } finally {
    res.destroy();
    if (stream !== res) stream.destroy();
  }
  return { body: Buffer.concat(chunks, total), truncated };
}

/**
 * @param {string} rawUrl @param {GetOptions} [opts]
 * @returns {Promise<{ finalUrl: string, contentType: string, kind: "image" | "html", body: Buffer, truncated: boolean }>}
 */
export async function safeGet(rawUrl, opts = {}) {
  const allowedPorts = opts.allowedPorts ?? DEFAULT_PORTS;
  const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS;
  let current = rawUrl;
  for (let hop = 0; ; hop++) {
    const target = parseTarget(current, allowedPorts);
    const addrs = await resolveChecked(target, opts);
    let res;
    let lastErr;
    for (const a of addrs.slice(0, 3)) {
      try {
        res = await requestPinned(target, a, opts);
        break;
      } catch (e) {
        lastErr = mapNetError(e, opts.signal);
        if (!(CONNECT_RETRY.has(e?.code) && !opts.signal?.aborted)) break;
      }
    }
    if (!res) throw lastErr ?? new FetchError("unreachable");
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && [301, 302, 303, 307, 308].includes(status)) {
      const loc = res.headers.location;
      res.destroy();
      if (!loc) throw new FetchError("bad_status", String(status));
      if (hop >= maxRedirects) throw new FetchError("too_many_redirects");
      try {
        current = new URL(loc, target.url).href; // tương đối -> tuyệt đối; vòng sau kiểm lại TOÀN BỘ
      } catch {
        throw new FetchError("invalid_url", "Location hỏng");
      }
      continue;
    }
    if (status !== 200) {
      res.destroy();
      throw new FetchError("bad_status", String(status));
    }
    const ct = String(res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    const isImage = ct.startsWith("image/");
    const isHtml = ct === "text/html" || ct === "application/xhtml+xml";
    if (!isImage && !(isHtml && opts.accept !== "image")) {
      res.destroy();
      throw new FetchError("not_image", ct || "không có Content-Type");
    }
    const len = Number(res.headers["content-length"]);
    if (isImage && Number.isFinite(len) && len > MAX_IMAGE_BYTES) {
      res.destroy();
      throw new FetchError("too_large");
    }
    const { body, truncated } = await readBody(res, isImage ? MAX_IMAGE_BYTES : MAX_HTML_BYTES, !isImage, opts.signal);
    return { finalUrl: target.url.href, contentType: ct, kind: isImage ? "image" : "html", body, truncated };
  }
}
