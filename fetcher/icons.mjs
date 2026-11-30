// Nhận diện ảnh (magic bytes) và gom URL icon ứng viên từ HTML. KHÔNG trả HTML thô về portal.
import { FetchError } from "./errors.mjs";
import { safeGet } from "./safe-get.mjs";

/** Mime theo magic bytes (png/jpeg/gif/webp/ico/bmp/avif/svg); null nếu khác. */
export function sniffImage(b) {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && b.subarray(0, 4).toString("latin1") === "GIF8" && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return "image/gif";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  // ICO: reserved 0, type 1, count >= 1, đủ chỗ cho bảng ICONDIRENTRY (16 byte/mục)
  if (b.length >= 22 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) {
    const count = b[4] | (b[5] << 8);
    if (count >= 1 && count <= 256 && b.length >= 6 + count * 16) return "image/x-icon";
  }
  if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d && [12, 40, 52, 56, 64, 108, 124].includes(b.readUInt32LE(14))) return "image/bmp";
  if (b.length >= 16 && b.subarray(4, 8).toString("latin1") === "ftyp" && ["avif", "avis"].includes(b.subarray(8, 12).toString("latin1"))) return "image/avif";
  if (looksLikeSvg(b)) return "image/svg+xml";
  return null;
}

/** SVG dạng văn bản: (BOM) (khai báo xml) (chú thích) (doctype) rồi <svg. Trình duyệt chỉ vẽ nó trong <img> (không script, không tải tài nguyên ngoài). */
export function looksLikeSvg(b) {
  if (b.length < 8 || b.length > 1024 * 1024) return false;
  const head = b.subarray(0, 2048).toString("utf8").replace(/^\uFEFF/, "");
  return /^\s*(?:<\?xml[^>]{0,500}>\s*)?(?:<!--[\s\S]{0,2000}?-->\s*)*(?:<!DOCTYPE[^>]{0,1000}>\s*)?<svg[\s>]/i.test(head);
}

const MAX_TAG_LEN = 65536; // thẻ <link> chứa data: URI có thể dài
/**
 * Duyệt các thẻ `<name ...>` bằng quét TUYẾN TÍNH (không regex lồng `[^>]*` trên HTML do bên ngoài kiểm soát: ReDoS bậc hai).
 * Thẻ dài hơn MAX_TAG_LEN hoặc không có `>` thì bỏ; mỗi vị trí chỉ được quét một lần.
 * @param {string} html @param {string} name
 */
function* tagsOf(html, name) {
  const start = new RegExp(`<${name}[\\s/]`, "gi");
  let m;
  while ((m = start.exec(html)) !== null) {
    const end = html.indexOf(">", m.index);
    if (end === -1) return;
    if (end - m.index <= MAX_TAG_LEN) yield html.slice(m.index, end + 1);
    start.lastIndex = end + 1;
  }
}

const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
};

function sizeScore(sizes, rel, href) {
  // Thích cỡ gần 128 (lớn vừa phải): điểm = -|log2(cỡ/128)|. Không khai cỡ: apple-touch-icon thường 180, ico/icon ~32.
  let best = 0;
  if (sizes) for (const m of sizes.slice(0, 64).toLowerCase().matchAll(/(\d{1,5})x(\d{1,5})/g)) best = Math.max(best, Math.min(Number(m[1]), Number(m[2])));
  if (!best) best = rel.includes("apple-touch-icon") ? 180 : /\.ico(\?|$)/i.test(href) ? 32 : 48;
  return -Math.abs(Math.log2(best / 128));
}

const MAX_DATA_ICON = 200_000;
/** Giải mã `data:image/...` thành Buffer; null nếu không phải/quá lớn/hỏng. Regex neo đầu, tuyến tính. */
export function decodeDataImage(href) {
  if (href.length > MAX_DATA_ICON * 4) return null;
  const m = /^data:image\/(?:svg\+xml|png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon)(?:;[a-z0-9=_.-]+)*?(;base64)?,([\s\S]*)$/i.exec(href);
  if (!m) return null;
  try {
    const buf = m[1] ? Buffer.from(m[2], "base64") : Buffer.from(decodeURIComponent(m[2]), "utf8");
    return buf.length > 0 && buf.length <= MAX_DATA_ICON ? buf : null;
  } catch {
    return null;
  }
}

/**
 * Icon nhúng `data:` và URL .svg trong <link rel=icon> (bị extractIconCandidates bỏ qua); dùng sau khi ảnh thường thất bại.
 * @param {string} html @param {string} pageUrl @returns {{ data?: Buffer, url?: string }[]}
 */
export function extractFallbackIcons(html, pageUrl) {
  const out = [];
  for (const tag of tagsOf(html, "link")) {
    const rel = (attr(tag, "rel") ?? "").toLowerCase().split(/\s+/);
    if (!rel.includes("icon") && !rel.includes("apple-touch-icon")) continue;
    const href = attr(tag, "href")?.trim().replace(/&amp;/gi, "&");
    if (!href) continue;
    if (/^data:/i.test(href)) {
      const data = decodeDataImage(href);
      if (data) out.push({ data });
    } else if (/\.svg(\?|#|$)/i.test(href) || (attr(tag, "type") ?? "").toLowerCase().includes("svg")) {
      try {
        const u = new URL(href, pageUrl);
        if (u.protocol === "http:" || u.protocol === "https:") { u.hash = ""; out.push({ url: u.href }); }
      } catch { /* bỏ */ }
    }
    if (out.length >= 3) break;
  }
  return out;
}

/**
 * Các URL ảnh icon ứng viên (đã chuẩn hoá, sắp theo ưu tiên). Bỏ SVG, data:, URL không phải http(s).
 * @param {string} html @param {string} pageUrl
 */
export function extractIconCandidates(html, pageUrl) {
  let base = pageUrl;
  const baseTag = tagsOf(html, "base").next().value;
  if (baseTag) {
    const h = attr(baseTag, "href");
    if (h) try { base = new URL(h, pageUrl).href; } catch { /* bỏ qua */ }
  }
  const out = [];
  const seen = new Set();
  for (const tag of tagsOf(html, "link")) {
    const rel = (attr(tag, "rel") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!rel.includes("icon") && !rel.includes("apple-touch-icon") && !rel.includes("apple-touch-icon-precomposed")) continue;
    const href = attr(tag, "href")?.trim();
    if (!href) continue;
    const type = (attr(tag, "type") ?? "").toLowerCase();
    if (type.includes("svg") || /\.svg(\?|#|$)/i.test(href)) continue;
    let abs;
    try {
      const u = new URL(href.replace(/&amp;/gi, "&"), base);
      if (u.protocol !== "http:" && u.protocol !== "https:") continue;
      u.hash = "";
      abs = u.href;
    } catch {
      continue;
    }
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push({ url: abs, score: sizeScore(attr(tag, "sizes"), rel.join(" "), abs), order: out.length });
  }
  return out.sort((a, b) => b.score - a.score || a.order - b.order).map((c) => c.url);
}

const MAX_CANDIDATES = 4;

/**
 * Lấy icon từ `url`: ảnh trực tiếp, hoặc trang HTML -> <link rel=icon...> -> /favicon.ico.
 * @param {string} url @param {"auto" | "image"} kind @param {import("./safe-get.mjs").GetOptions} opts
 * @returns {Promise<{ body: Buffer, mime: string, sourceUrl: string }>}
 */
export async function resolveIcon(url, kind, opts) {
  let first;
  try {
    first = await safeGet(url, { ...opts, accept: kind === "image" ? "image" : "any" });
  } catch (e) {
    // Trang đích vòng lặp chuyển hướng / lỗi tạm (thường cần cookie hoặc đăng nhập): thử icon chuẩn ở gốc site.
    if (!(e instanceof FetchError) || !["too_many_redirects", "bad_status", "not_image"].includes(e.code) || kind === "image") throw e;
    const origin = new URL(url).origin;
    for (const path of ["/favicon.ico", "/apple-touch-icon.png"]) {
      try {
        const r = await safeGet(origin + path, { ...opts, accept: "image" });
        const mime = sniffImage(r.body);
        if (mime) return { body: r.body, mime, sourceUrl: r.finalUrl };
      } catch (e2) {
        if (e2 instanceof FetchError && e2.code === "timeout") throw e2;
      }
    }
    throw e;
  }
  if (first.kind === "image") {
    const mime = sniffImage(first.body);
    if (!mime) throw new FetchError("not_image", "magic bytes");
    return { body: first.body, mime, sourceUrl: first.finalUrl };
  }
  const html = first.body.toString("utf8");
  const list = extractIconCandidates(html, first.finalUrl).slice(0, MAX_CANDIDATES);
  const fav = new URL("/favicon.ico", first.finalUrl).href;
  if (!list.includes(fav)) list.push(fav);
  const fallback = extractFallbackIcons(html, first.finalUrl);
  for (const cand of list) {
    try {
      const r = await safeGet(cand, { ...opts, accept: "image" });
      const mime = sniffImage(r.body);
      if (mime) return { body: r.body, mime, sourceUrl: r.finalUrl };
    } catch (e) {
      if (e instanceof FetchError && e.code === "timeout") throw e;
      if (opts.signal?.aborted) throw new FetchError("timeout");
      // ứng viên hỏng/bị chặn: thử ứng viên kế
    }
  }
  for (const f of fallback) {
    if (f.data) {
      const mime = sniffImage(f.data);
      if (mime) return { body: f.data, mime, sourceUrl: first.finalUrl };
      continue;
    }
    try {
      const r = await safeGet(f.url, { ...opts, accept: "image" });
      const mime = sniffImage(r.body);
      if (mime) return { body: r.body, mime, sourceUrl: r.finalUrl };
    } catch (e) {
      if (e instanceof FetchError && e.code === "timeout") throw e;
      if (opts.signal?.aborted) throw new FetchError("timeout");
    }
  }
  throw new FetchError("no_icon");
}
