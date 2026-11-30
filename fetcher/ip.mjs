// Bộ lọc địa chỉ IP cho fetcher (ADR 0005). Mô hình ALLOWLIST: chỉ IPv4 công cộng và IPv6 unicast toàn cục
// (2000::/3 trừ các dải đặc biệt) mới được phép; mọi thứ không phân tích được đều bị coi là cấm.
import net from "node:net";

/** @returns {number[] | null} 4 octet, hoặc null nếu không phải dạng a.b.c.d thập phân chuẩn. */
export function parseIPv4(s) {
  if (typeof s !== "string") return null;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : null;
}

/** @returns {number[] | null} 8 nhóm 16 bit; null nếu không hợp lệ (kể cả có zone id "%"). */
export function parseIPv6(s) {
  if (typeof s !== "string" || s.includes("%") || !net.isIPv6(s)) return null;
  let t = s;
  const m = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(t);
  if (m) {
    const p = parseIPv4(m[2]);
    if (!p) return null;
    t = `${m[1]}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = t.split("::");
  if (halves.length > 2) return null;
  const parse = (x) => (x === "" ? [] : x.split(":").map((g) => (/^[0-9a-fA-F]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)));
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : fill < 1) return null;
  const all = [...head, ...(halves.length === 2 ? Array(fill).fill(0) : []), ...tail];
  return all.length === 8 && all.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? all : null;
}

// [địa chỉ, độ dài tiền tố]
const V4_BLOCKED = [
  [[0, 0, 0, 0], 8], // "this network", 0.0.0.0
  [[10, 0, 0, 0], 8], // RFC1918
  [[100, 64, 0, 0], 10], // CGNAT (gồm 100.100.100.200: metadata Alibaba)
  [[127, 0, 0, 0], 8], // loopback
  [[169, 254, 0, 0], 16], // link-local (gồm 169.254.169.254: metadata AWS/GCP/Azure)
  [[172, 16, 0, 0], 12], // RFC1918
  [[192, 0, 0, 0], 24], // IETF protocol (gồm 192.0.0.192: metadata Oracle)
  [[192, 0, 2, 0], 24], // TEST-NET-1
  [[192, 88, 99, 0], 24], // 6to4 relay anycast
  [[192, 168, 0, 0], 16], // RFC1918
  [[198, 18, 0, 0], 15], // benchmarking
  [[198, 51, 100, 0], 24], // TEST-NET-2
  [[203, 0, 113, 0], 24], // TEST-NET-3
  [[224, 0, 0, 0], 3], // 224/4 multicast + 240/4 reserved + 255.255.255.255
];

const v4num = (o) => ((o[0] << 24) | (o[1] << 16) | (o[2] << 8) | o[3]) >>> 0;

/** @param {number[]} o */
export function isPublicIPv4Octets(o) {
  const n = v4num(o);
  for (const [base, bits] of V4_BLOCKED) {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if ((n & mask) >>> 0 === (v4num(base) & mask) >>> 0) return false;
  }
  return true;
}

/** @param {number[]} g */
function isPublicIPv6Groups(g) {
  // Chỉ unicast toàn cục 2000::/3. Loại sẵn: ::, ::1, ::ffff:a.b.c.d (IPv4-mapped), 64:ff9b::/96 (NAT64),
  // 100::/64, fc00::/7, fe80::/10, fec0::/10, ff00::/8, ...
  if (g[0] >> 13 !== 1) return false;
  if (g[0] === 0x2001 && g[1] < 0x0200) return false; // 2001::/23: Teredo 2001::/32, ORCHID, benchmarking, ...
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // tài liệu
  if (g[0] === 0x3fff && g[1] < 0x1000) return false; // tài liệu 3fff::/20
  if (g[0] === 0x2002) return isPublicIPv4Octets([g[1] >> 8, g[1] & 255, g[2] >> 8, g[2] & 255]); // 6to4: kiểm IPv4 nhúng
  return true;
}

/** true chỉ khi `ip` (chuỗi) là địa chỉ công cộng được phép kết nối. Không phân tích được -> false. */
export function isPublicIp(ip) {
  if (typeof ip !== "string") return false;
  const v4 = parseIPv4(ip);
  if (v4) return isPublicIPv4Octets(v4);
  const v6 = parseIPv6(ip);
  return v6 ? isPublicIPv6Groups(v6) : false;
}
