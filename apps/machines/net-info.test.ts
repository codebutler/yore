import { test, expect } from "bun:test";
import { vmGuestUrl, pickGuestIp6 } from "./net-info.ts";

const KEY = "a1b2c3d4e5f60718293a4b5c6d7e8f90fedcba9876543210abcdef0123456789";
// A 64-hex key is split across two DNS labels (see formatProxyNodeUrl).
const KEY_LABELS = `${KEY.slice(0, 32)}.${KEY.slice(32)}`;

test("vmGuestUrl composes <vmlabel>.<host>-<key>.<zone>", () => {
  expect(vmGuestUrl("Windows 98 SE", "Buttercup", KEY, "yore.internal")).toBe(
    `http://windows-98-se.buttercup-${KEY_LABELS}.yore.internal/`,
  );
});

test("vmGuestUrl returns null for a name that sanitizes to nothing", () => {
  expect(vmGuestUrl("!!!", "Buttercup", KEY, "yore.internal")).toBeNull();
});

test("vmGuestUrl returns null on a bad key instead of throwing", () => {
  expect(vmGuestUrl("VM", "host", "not-hex", "yore.internal")).toBeNull();
});

const entry = (mac: string, ip6: string[], ll: string[] = []) => ({
  mac,
  ip4: [],
  ip6,
  ip6LinkLocal: ll,
  lastSeen: 0,
});

test("pickGuestIp6 prefers a non-link-local address and reports its mac", () => {
  const entries = [
    entry("aa:aa:aa:aa:aa:01", [], ["fe80::1"]),
    entry("aa:aa:aa:aa:aa:02", ["fdcb:a1a1:b2c3:d4e5::10"]),
  ];
  expect(pickGuestIp6(entries)).toEqual({
    ip6: "fdcb:a1a1:b2c3:d4e5::10",
    ip4: null,
    mac: "aa:aa:aa:aa:aa:02",
  });
});

test("pickGuestIp6 falls back to link-local, then to no address", () => {
  expect(pickGuestIp6([entry("aa:aa:aa:aa:aa:01", [], ["fe80::1"])])).toEqual({
    ip6: "fe80::1",
    ip4: null,
    mac: "aa:aa:aa:aa:aa:01",
  });
  expect(pickGuestIp6([entry("aa:aa:aa:aa:aa:01", [])])).toEqual({
    ip6: null,
    ip4: null,
    mac: "aa:aa:aa:aa:aa:01",
  });
  expect(pickGuestIp6(null)).toEqual({ ip6: null, ip4: null, mac: null });

  const withV4 = { ...entry("aa:aa:aa:aa:aa:01", []), ip4: ["10.0.2.100"] };
  expect(pickGuestIp6([withV4])).toEqual({
    ip6: null,
    ip4: "10.0.2.100",
    mac: "aa:aa:aa:aa:aa:01",
  });
});
