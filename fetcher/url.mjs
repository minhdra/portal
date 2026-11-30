import net from "node:net";
import { FetchError } from "./errors.mjs";

export const DEFAULT_PORTS = [80, 443, 8080, 8443];
export const MAX_URL_LENGTH = 2048;

const BLOCKED_SUFFIXES = [".localhost", ".local", ".localdomain", ".internal", ".lan", ".intranet", ".corp", ".home", ".home.arpa"];

/** @param {string | undefined} s  vd "80,443" -> [80,443]; rỗng/hỏng -> mặc định */
export function parsePorts(s) {
  const l = (s ?? "").split(",").map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0 && n < 65536);
  return l.length ? l : DEFAULT_PORTS;
}

/**
 * Phân tích và kiểm tra địa chỉ đích TRƯỚC khi phân giải DNS. `new URL` đã chuẩn hoá IP thập phân/hex/bát phân
 * (http://2130706433/, http://0x7f.1/ -> 127.0.0.1) nên bộ lọc IP ở bước sau thấy dạng chuẩn.
 * @param {string} raw @param {number[]} [allowedPorts]
 * @returns {{ url: URL, host: string, port: number, ipLiteral: string | null }}
 */
export function parseTarget(raw, allowedPorts = DEFAULT_PORTS) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_URL_LENGTH) throw new FetchError("invalid_url", "độ dài");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000- \u007f]/.test(raw)) throw new FetchError("invalid_url", "ký tự điều khiển/khoảng trắng");
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new FetchError("invalid_url", "không phân tích được");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new FetchError("invalid_url", "scheme");
  if (u.username || u.password) throw new FetchError("invalid_url", "userinfo");
  const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  if (!allowedPorts.includes(port)) throw new FetchError("invalid_url", `cổng ${port}`);
  let host = u.hostname.toLowerCase();
  if (!host) throw new FetchError("invalid_url", "thiếu host");
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (net.isIP(bare)) return { url: u, host: bare, port, ipLiteral: bare };
  // Tên miền: bỏ dấu chấm cuối ("localhost." = "localhost"), rồi chặn tên nội bộ và tên một nhãn (không có dấu chấm).
  host = host.replace(/\.+$/, "");
  if (!host || !host.includes(".") || host === "localhost" || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new FetchError("blocked_address", "tên nội bộ");
  }
  return { url: u, host, port, ipLiteral: null };
}
