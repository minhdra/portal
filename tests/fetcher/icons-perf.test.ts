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
