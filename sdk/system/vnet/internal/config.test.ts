import { test, expect } from "bun:test";
import {
  DEFAULT_CONFIG,
  storedConfig,
  GATEWAY_CIDR6_AUTO,
  LEGACY_GATEWAY_CIDR6,
  parseCidr,
  parseCidr6,
  validateConfig,
  dhcpServeOptions,
  maskToPrefix,
  parseDnsRecords,
  resolveGatewayCidr6,
  migrateGatewayCidr6,
} from "./config.ts";
import { hostLanAddress, IDENTITY_YORE } from "./yore6-addr.ts";

test("parseCidr computes netmask + network", () => {
  const r = parseCidr("10.0.2.1/24");
  expect(r.ip).toBe("10.0.2.1");
  expect(r.prefix).toBe(24);
  expect(r.netmask).toBe("255.255.255.0");
  expect(r.network).toBe("10.0.2.0");
});

test("parseCidr6 expands ULA and clears host bits for the network", () => {
  const r = parseCidr6("fdcb:0:0:2::1/64");
  expect(r.ip).toBe("fdcb:0:0:2::1");
  expect(r.prefix).toBe(64);
  expect(r.networkText).toBe("fdcb:0:0:2::");
});

test("default config is valid", () => {
  expect(validateConfig(DEFAULT_CONFIG)).toEqual({ ok: true });
});

test('default gatewayCidr6 is the "auto" sentinel and validates', () => {
  expect(DEFAULT_CONFIG.gatewayCidr6).toBe(GATEWAY_CIDR6_AUTO);
  expect(validateConfig({ ...DEFAULT_CONFIG, gatewayCidr6: "auto" })).toEqual({ ok: true });
});

test('resolveGatewayCidr6: "auto" + pubkey derives the keyed LAN gateway /64', () => {
  const key = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
  const resolved = resolveGatewayCidr6({ gatewayCidr6: "auto" }, key);
  expect(resolved).toBe(`${hostLanAddress(IDENTITY_YORE, key)}/64`);
  expect(resolved).toBe("fdcb:a2a1:b2c3:d4e5::1/64");
});

test('resolveGatewayCidr6: "auto" + null falls back to the legacy shared ULA', () => {
  expect(resolveGatewayCidr6({ gatewayCidr6: "auto" }, null)).toBe(LEGACY_GATEWAY_CIDR6);
  expect(resolveGatewayCidr6({ gatewayCidr6: "auto" }, null)).toBe("fdcb:0:0:2::1/64");
});

test("resolveGatewayCidr6: an explicit CIDR passes through untouched", () => {
  expect(resolveGatewayCidr6({ gatewayCidr6: "fdcb:beef::1/64" }, "a".repeat(64))).toBe(
    "fdcb:beef::1/64",
  );
});

test('migrateGatewayCidr6 maps the old default (and empty) to "auto", keeps overrides', () => {
  expect(migrateGatewayCidr6("fdcb:0:0:2::1/64")).toBe(GATEWAY_CIDR6_AUTO);
  expect(migrateGatewayCidr6("")).toBe(GATEWAY_CIDR6_AUTO);
  expect(migrateGatewayCidr6(undefined)).toBe(GATEWAY_CIDR6_AUTO);
  expect(migrateGatewayCidr6("auto")).toBe(GATEWAY_CIDR6_AUTO);
  expect(migrateGatewayCidr6("fdcb:beef::1/64")).toBe("fdcb:beef::1/64");
});

test("rejects non-/64 IPv6 prefix", () => {
  const r = validateConfig({ ...DEFAULT_CONFIG, gatewayCidr6: "fdcb:0:0:2::1/48" });
  expect(r.ok).toBe(false);
});

test("rejects gateway outside its subnet", () => {
  const r = validateConfig({
    ...DEFAULT_CONFIG,
    gatewayCidr: "10.0.2.1/30",
    dhcpStart: "10.0.2.100",
    dhcpEnd: "10.0.2.200",
  });
  expect(r.ok).toBe(false);
});

test("rejects DHCP range outside the subnet", () => {
  const r = validateConfig({ ...DEFAULT_CONFIG, dhcpEnd: "10.0.3.50" });
  expect(r.ok).toBe(false);
});

test("rejects start > end", () => {
  const r = validateConfig({ ...DEFAULT_CONFIG, dhcpStart: "10.0.2.200", dhcpEnd: "10.0.2.100" });
  expect(r.ok).toBe(false);
});

test("rejects DHCP range that includes the gateway", () => {
  const r = validateConfig({ ...DEFAULT_CONFIG, dhcpStart: "10.0.2.1", dhcpEnd: "10.0.2.50" });
  expect(r.ok).toBe(false);
});

test("dhcpServeOptions maps to the @tcpip/dhcp shape", () => {
  expect(dhcpServeOptions(DEFAULT_CONFIG)).toEqual({
    leaseRange: { start: "10.0.2.100", end: "10.0.2.200" },
    serverIdentifier: "10.0.2.1",
    netmask: "255.255.255.0",
    router: "10.0.2.1",
    dnsServers: ["10.0.2.1"],
  });
});

test("dhcpServeOptions advertises a router distinct from the server/DNS (wan uplink)", () => {
  // SPIKE 1: @tcpip/dhcp writes option 3 (router) from `router` and option 54
  // (server id) from `serverIdentifier` independently, so the default route can
  // point at wan0 (10.0.2.2) while DHCP/DNS stay at the lwIP gateway (10.0.2.1).
  const opts = dhcpServeOptions(DEFAULT_CONFIG, { router: "10.0.2.2" });
  expect(opts.router).toBe("10.0.2.2");
  expect(opts.serverIdentifier).toBe("10.0.2.1");
  expect(opts.dnsServers).toEqual(["10.0.2.1"]);
});

test("maskToPrefix converts a dotted-quad mask to a prefix length", () => {
  expect(maskToPrefix("255.255.255.0")).toBe(24);
  expect(maskToPrefix("255.255.0.0")).toBe(16);
  expect(maskToPrefix("255.255.255.252")).toBe(30);
  expect(maskToPrefix("0.0.0.0")).toBe(0);
  expect(maskToPrefix("255.255.255.255")).toBe(32);
});

test("parseDnsRecords parses name=ip lines, skipping blanks and malformed ones", () => {
  expect(parseDnsRecords("gateway.internal=10.0.2.1\nfoo.internal=10.0.2.5")).toEqual([
    { name: "gateway.internal", ip: "10.0.2.1" },
    { name: "foo.internal", ip: "10.0.2.5" },
  ]);
  expect(parseDnsRecords("  gateway.internal = 10.0.2.1  \n\nnoequals\n")).toEqual([
    { name: "gateway.internal", ip: "10.0.2.1" },
  ]);
  expect(parseDnsRecords("")).toEqual([]);
});

test("stored configuration merges partial records, migrates IPv6 and retains explicit false", () => {
  expect(
    storedConfig(JSON.stringify({ gatewayCidr6: LEGACY_GATEWAY_CIDR6, dhcpServerEnabled: false })),
  ).toEqual({ ...DEFAULT_CONFIG, dhcpServerEnabled: false });
  expect(storedConfig(JSON.stringify({ gatewayCidr: "10.8.0.1/24", dnsRecords: [] }))).toEqual({
    ...DEFAULT_CONFIG,
    gatewayCidr: "10.8.0.1/24",
    dnsRecords: [],
  });
});

test("malformed persisted configuration cannot enter the typed network boundary", () => {
  for (const raw of [
    "{",
    "null",
    "[]",
    "42",
    '{"dnsServers":[1]}',
    '{"dnsRecords":[{}]}',
    '{"dhcpServerEnabled":"false"}',
    '{"gatewayCidr":{}}',
  ]) {
    expect(storedConfig(raw)).toEqual(DEFAULT_CONFIG);
  }
});
