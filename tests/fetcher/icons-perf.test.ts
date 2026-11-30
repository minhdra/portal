import { describe, expect, it } from "vitest";
import { extractIconCandidates } from "../../fetcher/icons.mjs";

describe("fetcher: phân tích HTML không bị ReDoS", () => {
  const N = 256 * 1024;
  const cases: Record<string, string> = {
    "link không đóng": "<link " + "a ".repeat(N / 2),
    "nhiều <link": "<link ".repeat(N / 6),
    "sizes dài": '<link rel="icon" href="/a.png" sizes="' + "1x".repeat(N / 2) + '">',
    "base không đóng": "<base " + "x".repeat(N),
    "nhiều <base": "<base ".repeat(N / 6),
  };
  it.each(Object.keys(cases))("%s < 200 ms", (k) => {
    const t = Date.now();
    extractIconCandidates(cases[k], "https://example.com/");
    expect(Date.now() - t).toBeLessThan(200);
  });
});

import { decodeDataImage, extractFallbackIcons, looksLikeSvg, sniffImage } from "../../fetcher/icons.mjs";
import { isSvgText } from "../../src/server/services/icon-fetch";

describe("fetcher: icon SVG / data:", () => {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32'/></svg>`;
  const html = `<html><head><link rel="icon" href="data:image/svg+xml,${encodeURIComponent(svg)}" /><link rel="stylesheet" href="/a.css"></head></html>`;
  it("lấy icon data:image/svg+xml từ <link>", () => {
    const [f] = extractFallbackIcons(html, "https://example.com/");
    expect(f?.data?.toString()).toBe(svg);
    expect(sniffImage(f!.data!)).toBe("image/svg+xml");
  });
  it("data: base64 và URL .svg", () => {
    const h = `<link rel="icon" href="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"><link rel="icon" type="image/svg+xml" href="/i.svg">`;
    const r = extractFallbackIcons(h, "https://example.com/x/");
    expect(r[0]?.data?.toString()).toBe(svg);
    expect(r[1]?.url).toBe("https://example.com/i.svg");
  });
  it("từ chối data: không phải ảnh, hỏng, hoặc quá lớn", () => {
    expect(decodeDataImage("data:text/html,<script>1</script>")).toBeNull();
    expect(decodeDataImage("data:image/svg+xml,%E0%A4%A")).toBeNull();
    expect(decodeDataImage("data:image/svg+xml;base64," + "A".repeat(400_000))).toBeNull();
  });
  it("looksLikeSvg / isSvgText: có khai báo xml, BOM; từ chối HTML", () => {
    expect(looksLikeSvg(Buffer.from(`﻿<?xml version="1.0"?>\n<!-- c -->\n${svg}`))).toBe(true);
    expect(looksLikeSvg(Buffer.from("<html><svg></svg></html>"))).toBe(false);
    expect(isSvgText(Buffer.from(svg))).toBe(true);
    expect(isSvgText(Buffer.from("<html>"))).toBe(false);
  });
  it("hiệu năng: nhiều <link> + data lớn < 300 ms", () => {
    const t = Date.now();
    extractFallbackIcons(('<link rel="icon" href="data:image/svg+xml,' + "%".repeat(50_000) + '">').repeat(5) + "<link ".repeat(40_000), "https://e.com/");
    expect(Date.now() - t).toBeLessThan(300);
  });
});

describe("fetcher: BMP/AVIF", () => {
  it("nhận BMP và AVIF theo magic bytes", () => {
    const bmp = Buffer.alloc(54); bmp[0] = 0x42; bmp[1] = 0x4d; bmp.writeUInt32LE(40, 14);
    expect(sniffImage(bmp)).toBe("image/bmp");
    const avif = Buffer.alloc(32); avif.write("ftyp", 4, "latin1"); avif.write("avif", 8, "latin1");
    expect(sniffImage(avif)).toBe("image/avif");
    expect(sniffImage(Buffer.from("BM not an image at all, just text........"))).toBeNull();
  });
});
