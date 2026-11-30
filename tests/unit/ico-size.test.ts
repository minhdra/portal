import { describe, expect, it } from "vitest";
import { readImageSize } from "../../src/lib/icon-image";

function ico(entryBytes: Uint8Array, declaredOff?: number, declaredSize?: number): Uint8Array {
  const b = new Uint8Array(22 + entryBytes.length);
  const dv = new DataView(b.buffer);
  b[2] = 1; b[4] = 1; b[6] = 16; b[7] = 16;
  dv.setUint32(14, declaredSize ?? entryBytes.length, true);
  dv.setUint32(18, declaredOff ?? 22, true);
  b.set(entryBytes, 22);
  return b;
}
function dib(biSize: number, w: number, h: number): Uint8Array {
  const e = new Uint8Array(64);
  const dv = new DataView(e.buffer);
  dv.setUint32(0, biSize, true); dv.setInt32(4, w, true); dv.setInt32(8, h * 2, true);
  return e;
}

describe("readImageSize: ICO", () => {
  it("DIB 40 hợp lệ → đọc kích thước thật", () => expect(readImageSize(ico(dib(40, 16, 16)))).toEqual({ w: 16, h: 16 }));
  it("DIB khai lớn hơn mục → lấy lớn hơn", () => expect(readImageSize(ico(dib(40, 30000, 30000)))).toEqual({ w: 30000, h: 30000 }));
  it("BITMAPCOREHEADER (12) bị từ chối", () => expect(readImageSize(ico(dib(12, 16, 16)))).toBeNull());
  it("offset ngoài tệp bị từ chối", () => expect(readImageSize(ico(dib(40, 16, 16), 5000))).toBeNull());
  it("size vượt tệp bị từ chối", () => expect(readImageSize(ico(dib(40, 16, 16), 22, 99999))).toBeNull());
});

describe("readImageSize: BMP", () => {
  it("đọc w x h (h có thể âm)", () => {
    const b = new Uint8Array(54);
    const dv = new DataView(b.buffer);
    b[0] = 0x42; b[1] = 0x4d; dv.setUint32(14, 40, true); dv.setInt32(18, 300, true); dv.setInt32(22, -200, true);
    expect(readImageSize(b)).toEqual({ w: 300, h: 200 });
  });
});
