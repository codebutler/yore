import { describe, expect, test } from "bun:test";
import { MAX_ADVERTISED_PORTS, sanitizeAdvertisedPorts } from "../protocol.ts";

describe("net-web hello peer port advertisements (M8.4)", () => {
  test("sanitizes, deduplicates, lowercases, and sorts valid port ads", () => {
    const out = sanitizeAdvertisedPorts([
      { port: 5640, protocol: "9P", zone: "FILES.INTERNAL" },
      { port: 80, protocol: " HTTP ", zone: "yore.internal" },
      { port: 80, protocol: "duplicate" }, // duplicate port ignored
      { port: 25, protocol: "smtp", zone: "mail.internal" },
      { port: 143, protocol: "imap" },
    ]);
    expect(out).toEqual([
      { port: 25, protocol: "smtp", zone: "mail.internal" },
      { port: 80, protocol: "http", zone: "yore.internal" },
      { port: 143, protocol: "imap" },
      { port: 5640, protocol: "9p", zone: "files.internal" },
    ]);
  });

  test("drops malformed entries and handles missing ports for older peers", () => {
    expect(sanitizeAdvertisedPorts(undefined)).toEqual([]);
    expect(sanitizeAdvertisedPorts(null)).toEqual([]);
    expect(sanitizeAdvertisedPorts("bad")).toEqual([]);
    expect(
      sanitizeAdvertisedPorts([
        null,
        { port: 0, protocol: "http" },
        { port: 70000, protocol: "http" },
        { port: 80.5, protocol: "http" },
        { port: 443, protocol: "" },
        { port: 587, protocol: "smtp", zone: "   " },
      ]),
    ).toEqual([{ port: 587, protocol: "smtp" }]);
  });

  test("caps advertised port list at MAX_ADVERTISED_PORTS", () => {
    const many = Array.from({ length: MAX_ADVERTISED_PORTS + 10 }, (_, i) => ({
      port: 1000 + i,
      protocol: "tcp",
    }));
    expect(sanitizeAdvertisedPorts(many)).toHaveLength(MAX_ADVERTISED_PORTS);
  });
});
