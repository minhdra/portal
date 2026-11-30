// HTTP server của fetcher: POST /fetch {url, kind} chỉ nhận từ portal (token chia sẻ). Không DB, không volume, không secret khác.
import crypto from "node:crypto";
import http from "node:http";
import { FetchError } from "./errors.mjs";
import { resolveIcon } from "./icons.mjs";
import { DEFAULT_PORTS, MAX_URL_LENGTH } from "./url.mjs";

export const TOTAL_TIMEOUT_MS = 8000;
export const MIN_TOKEN_LENGTH = 24;
const MAX_REQ_BODY = 4096;
const MAX_CONCURRENT = 4;

const sha = (s) => crypto.createHash("sha256").update(s).digest();

/** So sánh hằng thời gian (băm SHA-256 hai phía để cùng độ dài, không lộ độ dài token). */
export function tokenMatches(given, expected) {
  return crypto.timingSafeEqual(sha(String(given ?? "")), sha(expected));
}

const STATUS = {
  invalid_url: 400, blocked_address: 403, not_image: 422, no_icon: 404, too_large: 413,
  unreachable: 502, timeout: 504, bad_status: 502, too_many_redirects: 502,
};

function sendJson(res, status, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(b), "Cache-Control": "no-store" });
  res.end(b);
}
const sendErr = (res, status, code, detail) => sendJson(res, status, { error: { code, ...(detail ? { detail } : {}) } });

async function readJson(req) {
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > MAX_REQ_BODY) throw new FetchError("invalid_url", "thân quá lớn");
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new FetchError("invalid_url", "JSON hỏng");
  }
}

/**
 * @param {{ token: string, lookup?: (host: string, opts: any, cb: any) => void, dial?: (ip: string) => string, allowedPorts?: number[], timeoutMs?: number }} cfg
 * Thiếu/ngắn token -> ném lỗi (từ chối khởi động).
 */
export function createFetcherServer(cfg) {
  if (typeof cfg.token !== "string" || cfg.token.length < MIN_TOKEN_LENGTH || /CHANGE_ME/i.test(cfg.token)) {
    throw new Error(`FETCHER_TOKEN bắt buộc: tối thiểu ${MIN_TOKEN_LENGTH} ký tự ngẫu nhiên, không để giá trị mẫu CHANGE_ME`);
  }
  const token = cfg.token;
  const timeoutMs = cfg.timeoutMs ?? TOTAL_TIMEOUT_MS;
  let active = 0;
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "GET" && req.url === "/health") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        return res.end("ok");
      }
      if (req.method !== "POST" || req.url !== "/fetch") return sendErr(res, 404, "not_found");
      if (!tokenMatches(req.headers["x-fetcher-token"], token)) return sendErr(res, 401, "unauthorized");
      if (active >= MAX_CONCURRENT) return sendErr(res, 503, "busy");
      active++;
      try {
        const body = await readJson(req);
        const url = body?.url;
        const kind = body?.kind === "image" ? "image" : "auto";
        if (typeof url !== "string" || url.length > MAX_URL_LENGTH) throw new FetchError("invalid_url");
        const signal = AbortSignal.timeout(timeoutMs);
        const r = await resolveIcon(url, kind, { signal, lookup: cfg.lookup, dial: cfg.dial, allowedPorts: cfg.allowedPorts ?? DEFAULT_PORTS });
        res.writeHead(200, {
          "Content-Type": r.mime,
          "Content-Length": r.body.length,
          "X-Source-Url": encodeURIComponent(r.sourceUrl),
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        });
        res.end(r.body);
      } finally {
        active--;
      }
    } catch (e) {
      if (res.headersSent) return res.destroy();
      if (e instanceof FetchError) return sendErr(res, STATUS[e.code] ?? 502, e.code, e.message === e.code ? "" : e.message);
      console.error("[fetcher] lỗi không mong đợi:", e instanceof Error ? e.message : "unknown");
      sendErr(res, 500, "internal");
    }
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  return server;
}
