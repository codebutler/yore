import { describe, expect, test } from "bun:test";
import {
  parsePortList,
  isPortAllowed,
  sanitizePolicyMap,
  getReachPolicy,
  setReachPolicy,
  hasAnyReachable,
} from "./reach-policy.ts";

describe("reach policy core", () => {
  test("default OFF: no policy refuses every port", () => {
    expect(isPortAllowed(null, 80)).toBe(false);
    expect(isPortAllowed(undefined, 22)).toBe(false);
  });

  test("toggle off refuses even with an allowlist", () => {
    expect(isPortAllowed({ reachable: false, ports: [80] }, 80)).toBe(false);
  });

  test("empty allowlist = all ports while reachable", () => {
    const p = { reachable: true, ports: [] };
    expect(isPortAllowed(p, 1)).toBe(true);
    expect(isPortAllowed(p, 65535)).toBe(true);
  });

  test("non-empty allowlist is a strict membership check", () => {
    const p = { reachable: true, ports: [22, 80] };
    expect(isPortAllowed(p, 80)).toBe(true);
    expect(isPortAllowed(p, 8080)).toBe(false);
  });

  test("parsePortList: commas/spaces, dedupe, sort, range filter", () => {
    expect(parsePortList("80, 22 80,443")).toEqual([22, 80, 443]);
    expect(parsePortList("0, 65536, -1, abc, 8080.5")).toEqual([]);
    expect(parsePortList("")).toEqual([]);
  });

  test("sanitizePolicyMap drops malformed rows and bad ports", () => {
    const m = sanitizePolicyMap({
      "AA:BB:00:00:00:01": { reachable: true, ports: [80, 0, "x", 99999] },
      bad: 7,
    });
    expect(m["aa:bb:00:00:00:01"]).toEqual({ reachable: true, ports: [80] });
    expect(m["bad"]).toBeUndefined();
  });
});

describe("reach policy store (in-memory fallback)", () => {
  test("set / get / clear round-trip, MAC case-insensitive", () => {
    setReachPolicy("52:54:00:CB:01:01", { reachable: true, ports: [80] });
    expect(getReachPolicy("52:54:00:cb:01:01")).toEqual({ reachable: true, ports: [80] });
    expect(hasAnyReachable()).toBe(true);
    setReachPolicy("52:54:00:cb:01:01", null);
    expect(getReachPolicy("52:54:00:cb:01:01")).toBeNull();
    expect(hasAnyReachable()).toBe(false);
  });
});
