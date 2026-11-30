/** Chuẩn bị ảnh biểu tượng ở trình duyệt: thu nhỏ về PNG vuông, nền trong suốt, cắt giữa (ADR 0004). */

/** Cho ô chọn tệp: mọi ảnh; thêm đuôi .ico/.svg vì một số hệ điều hành không gán loại MIME. Trình duyệt giải mã được gì thì nhận nấy. */
export const ICON_INPUT_ACCEPT = "image/*,.ico,.svg";
/** Định dạng không đọc được kích thước từ header (AVIF, BMP lạ, HEIC...): chỉ nhận nếu nhỏ, rồi kiểm lại sau khi giải mã. */
const MAX_UNKNOWN_BYTES = 3 * 1024 * 1024;

/** SVG dạng văn bản (có thể khai báo xml/chú thích/doctype trước thẻ svg). */
function isSvgBytes(b: Uint8Array): boolean {
  const head = new TextDecoder("utf-8").decode(b.subarray(0, 2048)).replace(/^\uFEFF/, "");
  return /^\s*(?:<\?xml[^>]{0,500}>\s*)?(?:<!--[\s\S]{0,2000}?-->\s*)*(?:<!DOCTYPE[^>]{0,1000}>\s*)?<svg[\s>]/i.test(head);
}
/** Trần dung lượng ảnh gốc đem giải mã (chặn ảnh khổng lồ làm treo tab). */
const MAX_SOURCE_BYTES = 12 * 1024 * 1024;
/** Server nhận tối đa 64 KB. */
export const ICON_MAX_BYTES = 64 * 1024;
/** Kích thước thử lần lượt nếu PNG 128 vẫn > 64 KB (ảnh nhiều chi tiết). */
const SIZES = [128, 96, 64];

export interface PreparedIcon {
  blob: Blob;
  /** data: URL để xem trước (CSP img-src cho phép data:, không cho blob:). */
  dataUrl: string;
}

export class IconError extends Error {}

/** Trần số điểm ảnh của ảnh gốc: chặn "pixel bomb" (PNG/GIF 20000x20000 chỉ vài trăm KB nhưng giải mã tốn ~1,6 GB). */
export const MAX_SOURCE_PIXELS = 40_000_000;

/** Số mục tối đa của ICONDIR (count 16 bit nhưng thực tế <= 256; trên mức này coi là rác). */
const ICO_MAX_ENTRIES = 256;

/** ICONDIR hợp lệ: reserved 0, type 1 (icon; 2 = cursor bị loại), 1..256 mục, đủ chỗ cho bảng ICONDIRENTRY (16 byte/mục). */
export function isIcoHeader(b: Uint8Array): boolean {
  if (b.length < 22 || b[0] !== 0 || b[1] !== 0 || b[2] !== 1 || b[3] !== 0) return false;
  const count = b[4] | (b[5] << 8);
  return count >= 1 && count <= ICO_MAX_ENTRIES && b.length >= 6 + count * 16;
}

/**
 * Kích thước lớn nhất của ICO. Mỗi mục khai w/h (0 nghĩa là 256) nhưng dữ liệu bên trong (PNG nhúng hoặc DIB) có header
 * riêng có thể khai lớn hơn nhiều (pixel bomb): nếu dữ liệu nằm trong `b` thì đọc luôn kích thước thật và lấy cái LỚN hơn.
 */
function readIcoSize(b: Uint8Array): { w: number; h: number } | null {
  if (!isIcoHeader(b)) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const count = b[4] | (b[5] << 8);
  let best: { w: number; h: number } | null = null;
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16;
    let w = b[o] || 256;
    let h = b[o + 1] || 256;
    const size = dv.getUint32(o + 8, true);
    const off = dv.getUint32(o + 12, true);
    // Mục nằm ngoài tệp, quá ngắn, hoặc không phải PNG/DIB chuẩn: coi là ICO hỏng (trình duyệt có thể giải mã theo header
    // khác với ICONDIRENTRY → không thể chặn pixel bomb nếu cứ tin kích thước khai). Cần b chứa TOÀN BỘ tệp.
    if (size < 24 || off + size > b.length) return null;
    if (b[off] === 0x89 && b[off + 1] === 0x50 && b[off + 2] === 0x4e && b[off + 3] === 0x47) {
      w = Math.max(w, dv.getUint32(off + 16, false));
      h = Math.max(h, dv.getUint32(off + 20, false));
    } else {
      const bi = dv.getUint32(off, true); // BITMAPINFOHEADER 40 / V4 108 / V5 124; BITMAPCOREHEADER (12) và lạ: từ chối
      if (bi !== 40 && bi !== 108 && bi !== 124) return null;
      w = Math.max(w, Math.abs(dv.getInt32(off + 4, true)));
      h = Math.max(h, Math.abs(dv.getInt32(off + 8, true)) / 2);
    }
    if (!best || w * h > best.w * best.h) best = { w, h };
  }
  return best;
}

/** Đọc rộng x cao từ header (PNG, GIF, JPEG, WebP, ICO) mà KHÔNG giải mã; null nếu không nhận ra. */
export function readImageSize(b: Uint8Array): { w: number; h: number } | null {
  const u16 = (o: number) => b[o] | (b[o + 1] << 8); // little-endian
  const be16 = (o: number) => (b[o] << 8) | b[o + 1];
  const be32 = (o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  if (b.length >= 6 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return readIcoSize(b);
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { w: be32(16), h: be32(20) };
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { w: u16(6), h: u16(8) };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) { o++; continue; }
      const m = b[o + 1];
      if (m === 0xff) { o++; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: be16(o + 5), w: be16(o + 7) };
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { o += 2; continue; }
      o += 2 + be16(o + 2);
    }
    return null;
  }
  if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d) { // BMP: BITMAPINFOHEADER trở lên (w, h có dấu ở 18, 22)
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const bi = dv.getUint32(14, true);
    if (bi === 12) return { w: dv.getUint16(18, true), h: dv.getUint16(20, true) };
    if (bi >= 40) return { w: Math.abs(dv.getInt32(18, true)), h: Math.abs(dv.getInt32(22, true)) };
    return null;
  }
  if (b.length >= 30 && b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) {
    const t = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (t === "VP8X") return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    if (t === "VP8L") { const v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24); return { w: 1 + (v & 0x3fff), h: 1 + ((v >>> 14) & 0x3fff) }; }
    if (t === "VP8 ") return { w: u16(26) & 0x3fff, h: u16(28) & 0x3fff };
  }
  return null;
}

function toBlob(c: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((res) => c.toBlob(res, "image/png"));
}

interface Decoded {
  width: number;
  height: number;
  source: CanvasImageSource;
  close: () => void;
}

/** Dự phòng khi createImageBitmap không giải mã được (vd. một số ICO): <img> qua data: URL (CSP img-src có data:, không có blob:). */
async function decodeViaImg(file: Blob, mime: string): Promise<Decoded> {
  const dataUrl = await new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(new Error("đọc tệp"));
    r.readAsDataURL(new Blob([file], { type: mime }));
  });
  const img = new Image();
  img.decoding = "async";
  img.src = dataUrl;
  await img.decode();
  if (!img.naturalWidth || !img.naturalHeight) throw new Error("ảnh rỗng");
  return { width: img.naturalWidth, height: img.naturalHeight, source: img, close: () => undefined };
}

async function decode(file: Blob, ico: boolean): Promise<Decoded> {
  try {
    const bmp = await createImageBitmap(file);
    return { width: bmp.width, height: bmp.height, source: bmp, close: () => bmp.close() };
  } catch {
    return decodeViaImg(file, ico ? "image/x-icon" : file.type);
  }
}

/**
 * SVG (chỉ từ link dán): vẽ qua <img> data: URL (không chạy script, không tải tài nguyên ngoài), lấy mẫu ra PNG như ảnh thường.
 * Kích thước khai báo quá lớn/không có kích thước thì từ chối.
 */
async function prepareSvg(file: Blob): Promise<PreparedIcon> {
  if (file.size > 1024 * 1024) throw new IconError("Ảnh SVG quá lớn.");
  let bmp: Decoded;
  try {
    bmp = await decodeViaImg(file, "image/svg+xml");
  } catch {
    throw new IconError("Không đọc được ảnh SVG này (thiếu width/height hoặc viewBox?). Hãy thử ảnh khác.");
  }
  return rasterize(bmp);
}

/** Lấy phần giữa hình vuông cạnh min(w,h) của ảnh, vẽ vào canvas size×size (trong suốt), xuất PNG. */
export async function prepareIcon(file: Blob): Promise<PreparedIcon> {
  if (file.size > MAX_SOURCE_BYTES) throw new IconError("Ảnh quá lớn (tối đa 12 MB trước khi thu nhỏ).");
  const first = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  const ico = isIcoHeader(first);
  if (file.type === "image/svg+xml" || isSvgBytes(first)) return prepareSvg(file);
  // Loại ảnh theo MIME của tệp, hoặc theo magic bytes với ICO (nhiều hệ điều hành đặt MIME lạ/rỗng cho .ico).
  if (!file.type.startsWith("image/") && !ico) throw new IconError("Tệp này không phải ảnh.");
  // Kích thước đọc từ header trước khi giải mã; ICO đọc cả tệp (<= 12 MB) để thấy header của ảnh nhúng. Không đọc được/quá lớn thì từ chối.
  const head = ico && file.size > first.length ? new Uint8Array(await file.arrayBuffer()) : first;
  const dim = readImageSize(head);
  if (!dim && file.size > MAX_UNKNOWN_BYTES) throw new IconError("Không đọc được kích thước ảnh này. Hãy thử ảnh nhỏ hơn hoặc PNG/JPEG.");
  if (dim && (dim.w < 1 || dim.h < 1)) throw new IconError("Không đọc được kích thước ảnh. Hãy thử ảnh khác.");
  if (dim && dim.w * dim.h > MAX_SOURCE_PIXELS) throw new IconError("Ảnh có quá nhiều điểm ảnh (tối đa khoảng 40 triệu). Hãy thu nhỏ trước.");
  let bmp: Decoded;
  try {
    bmp = await decode(file, ico);
  } catch {
    throw new IconError("Trình duyệt không đọc được ảnh này (định dạng lạ?). Hãy thử PNG, JPEG, WebP hoặc SVG.");
  }
  if (bmp.width * bmp.height > MAX_SOURCE_PIXELS) { bmp.close(); throw new IconError("Ảnh có quá nhiều điểm ảnh (tối đa khoảng 40 triệu). Hãy thu nhỏ trước."); }
  return rasterize(bmp);
}

async function rasterize(bmp: Decoded): Promise<PreparedIcon> {
  try {
    // Ảnh gần vuông: cắt giữa cho đầy. Ảnh quá dẹt/quá cao (logo chữ ngang...): giữ nguyên cả ảnh, chừa viền trong suốt.
    const ratio = Math.max(bmp.width, bmp.height) / Math.min(bmp.width, bmp.height);
    const contain = ratio > 1.6;
    const side = contain ? Math.max(bmp.width, bmp.height) : Math.min(bmp.width, bmp.height);
    const sx = contain ? 0 : (bmp.width - side) / 2;
    const sy = contain ? 0 : (bmp.height - side) / 2;
    for (const size of SIZES) {
      const c = document.createElement("canvas");
      c.width = size;
      c.height = size;
      const ctx = c.getContext("2d");
      if (!ctx) throw new IconError("Trình duyệt không hỗ trợ thu nhỏ ảnh.");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      if (contain) {
        const k = size / side;
        const dw = bmp.width * k, dh = bmp.height * k;
        ctx.drawImage(bmp.source, 0, 0, bmp.width, bmp.height, (size - dw) / 2, (size - dh) / 2, dw, dh);
      } else {
        ctx.drawImage(bmp.source, sx, sy, side, side, 0, 0, size, size);
      }
      const blob = await toBlob(c);
      if (blob && blob.size <= ICON_MAX_BYTES) return { blob, dataUrl: c.toDataURL("image/png") };
    }
  } finally {
    bmp.close();
  }
  throw new IconError("Ảnh quá phức tạp để làm biểu tượng nhỏ hơn 64 KB. Hãy chọn ảnh đơn giản hơn.");
}

/** Trạng thái ảnh biểu tượng trong form (chưa gửi lên máy chủ cho tới khi bấm Lưu). */
export interface IconImageState {
  /** Địa chỉ đang hiển thị: ảnh hiện có (/api/.../icon?v=) hoặc data: URL của ảnh mới chọn; null nếu không có. */
  url: string | null;
  /** Ảnh mới cần PUT. */
  blob: Blob | null;
  /** Người dùng đã đổi (chọn ảnh mới hoặc bỏ ảnh). */
  dirty: boolean;
}
export const iconStateOf = (url: string | null | undefined): IconImageState => ({ url: url ?? null, blob: null, dirty: false });
