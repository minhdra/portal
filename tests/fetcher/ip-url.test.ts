import { describe, expect, it } from "vitest";
import { isPublicIp, parseIPv6 } from "../../fetcher/ip.mjs";
import { parseTarget, parsePorts } from "../../fetcher/url.mjs";

describe("fetcher: bộ lọc IP", () => {
  const FORBIDDEN_V4 = [
    "0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.127.255.255", "100.100.100.200", "127.0.0.1", "127.255.0.9",
    "169.254.169.254", "169.254.0.1", "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.0.0.192", "192.0.2.5", "192.88.99.1", "192.168.0.1", "192.168.10.222",
    "198.18.0.1", "198.19.255.255", "198.51.100.7", "203.0.113.9", "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255",
  ];
  const ALLOWED_V4 = ["8.8.8.8", "1.1.1.1", "93.184.216.34", "100.63.255.255", "100.128.0.1", "172.15.255.255", "172.32.0.1", "169.253.1.1", "192.169.0.1", "198.17.0.1", "198.20.0.1", "223.255.255.255", "11.0.0.1", "126.0.0.1", "128.0.0.1"];
  it.each(FORBIDDEN_V4)("IPv4 cấm: %s", (ip) => expect(isPublicIp(ip)).toBe(false));
  it.each(ALLOWED_V4)("IPv4 cho phép: %s", (ip) => expect(isPublicIp(ip)).toBe(true));

  const FORBIDDEN_V6 = [
    "::", "::1", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:8.8.8.8", "::127.0.0.1", "0000:0000:0000:0000:0000:ffff:c0a8:0001",
    "fc00::1", "fd00:ec2::254", "fdff::1", "fe80::1", "febf::1", "fec0::1", "ff02::1", "ff00::", "100::1", "64:ff9b::7f00:1", "64:ff9b::8.8.8.8", "64:ff9b:1::1",
    "2001::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001:db8::1", "2001:1::1", "2001:10::1", "3fff::1", "2002:7f00:1::1", "2002:0a00:0001::", "2002:c0a8:0101::", "2002:a9fe:a9fe::",
    "1::1", "4000::1", "5f00::1", "e000::1",
  ];
  const ALLOWED_V6 = ["2606:4700:4700::1111", "2001:4860:4860::8888", "2a00:1450:4001::200e", "2002:0808:0808::1", "2001:200::1", "2400:cb00::1", "3000::1"];
  it.each(FORBIDDEN_V6)("IPv6 cấm: %s", (ip) => expect(isPublicIp(ip)).toBe(false));
  it.each(ALLOWED_V6)("IPv6 cho phép: %s", (ip) => expect(isPublicIp(ip)).toBe(true));

  it("không phân tích được -> cấm (không bao giờ mặc định cho phép)", () => {
    for (const bad of ["", "abc", "1.2.3", "1.2.3.4.5", "256.1.1.1", "1.2.3.4%eth0", "fe80::1%eth0", "::g", "1:2:3:4:5:6:7:8:9", "[::1]", "0x7f.1", "2130706433", "127.1"]) {
      expect(isPublicIp(bad), bad).toBe(false);
    }
    expect(isPublicIp(undefined as unknown as string)).toBe(false);
  });

  it("parseIPv6 xử lý :: ở đầu/giữa/cuối và đuôi IPv4", () => {
    expect(parseIPv6("::1")).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(parseIPv6("1::")).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    expect(parseIPv6("1:2::7:8")).toEqual([1, 2, 0, 0, 0, 0, 7, 8]);
    expect(parseIPv6("::ffff:1.2.3.4")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x102, 0x304]);
  });
});

describe("fetcher: phân tích URL đích", () => {
  const code = (u: string, ports?: number[]) => {
    try { parseTarget(u, ports); return "ok"; } catch (e) { return (e as { code: string }).code; }
  };

  it("chấp nhận http/https cổng mặc định và cổng cho phép", () => {
    for (const u of ["http://example.com/", "https://example.com/a?b=1", "http://example.com:8080/", "https://example.com:8443/x", "http://example.com:80/", "https://sub.example.co.uk/favicon.ico"]) {
      expect(code(u), u).toBe("ok");
    }
  });
  it("từ chối scheme lạ", () => {
    for (const u of ["ftp://example.com/", "file:///etc/passwd", "gopher://example.com/", "javascript:alert(1)", "data:text/html,x", "ws://example.com/", "//example.com/", "example.com"]) {
      expect(code(u), u).toBe("invalid_url");
    }
  });
  it("từ chối userinfo", () => {
    for (const u of ["http://user:pass@example.com/", "http://user@example.com/", "https://:pw@example.com/"]) expect(code(u), u).toBe("invalid_url");
    // "http://example.com@evil.com/" thực chất là userinfo "example.com" + host evil.com
    expect(code("http://example.com@evil.com/")).toBe("invalid_url");
  });
  it("từ chối cổng lạ, cho cấu hình cổng khác", () => {
    for (const u of ["http://example.com:22/", "http://example.com:3100/", "http://example.com:5432/", "https://example.com:444/", "http://example.com:65535/"]) expect(code(u), u).toBe("invalid_url");
    expect(code("http://example.com:3100/", [3100])).toBe("ok");
    expect(code("http://example.com/", [3100])).toBe("invalid_url");
    expect(parsePorts("80, 443,abc,99999")).toEqual([80, 443]);
    expect(parsePorts(undefined)).toEqual([80, 443, 8080, 8443]);
  });
  it("giới hạn độ dài 2048 và ký tự điều khiển", () => {
    expect(code("http://example.com/" + "a".repeat(2048 - 19))).toBe("ok");
    expect(code("http://example.com/" + "a".repeat(2048 - 18))).toBe("invalid_url");
    expect(code("http://example.com/a b")).toBe("invalid_url");
    expect(code("http://example.com/\r\nHost: evil")).toBe("invalid_url");
    expect(code("")).toBe("invalid_url");
    expect(code(123 as unknown as string)).toBe("invalid_url");
  });
  it("IP dạng thập phân/hex/bát phân/viết tắt được chuẩn hoá thành 127.0.0.1 rồi mới kiểm", () => {
    for (const u of ["http://2130706433/", "http://0x7f.1/", "http://0x7f000001/", "http://017700000001/", "http://127.1/", "http://127.0.0.1./", "http://0177.0.0.1/", "http://[::ffff:127.0.0.1]/", "http://[::1]/", "http://[0:0:0:0:0:ffff:7f00:1]/"]) {
      const t = parseTarget(u);
      expect(t.ipLiteral, u).toBeTruthy();
      expect(isPublicIp(t.ipLiteral!), u).toBe(false);
    }
    expect(parseTarget("http://2130706433/").ipLiteral).toBe("127.0.0.1");
    expect(parseTarget("http://0x7f.1/").ipLiteral).toBe("127.0.0.1");
    expect(parseTarget("http://[::ffff:127.0.0.1]/").ipLiteral).toBe("::ffff:7f00:1");
    expect(parseTarget("http://0xa9fea9fe/").ipLiteral).toBe("169.254.169.254");
  });
  it("tên nội bộ bị chặn: localhost, localhost., *.localhost, *.internal, *.local, tên một nhãn, fullwidth", () => {
    for (const u of ["http://localhost/", "http://localhost./", "http://LOCALHOST/", "http://foo.localhost/", "http://a.internal/", "http://printer.local/", "http://nas.lan/", "http://portal/", "http://postgres:80/", "http://host.docker.internal/", "http://ｌｏｃａｌｈｏｓｔ/", "http://x.home.arpa/", "http://metadata.google.internal/"]) {
      expect(code(u), u).toBe("blocked_address");
    }
  });
  it("tên miền hợp lệ: dấu chấm cuối bị bỏ, punycode/unicode chuẩn hoá", () => {
    expect(parseTarget("http://example.com./").host).toBe("example.com");
    expect(parseTarget("http://münchen.de/").host).toBe("xn--mnchen-3ya.de");
    expect(parseTarget("http://xn--mnchen-3ya.de/").host).toBe("xn--mnchen-3ya.de");
    expect(parseTarget("http://Example.COM/").host).toBe("example.com");
    expect(parseTarget("http://example.com/").ipLiteral).toBeNull();
  });
});
