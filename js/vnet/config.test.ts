// @ts-nocheck
import { test, expect } from "bun:test";
import {
  DEFAULT_CONFIG,
  parseCidr,
  parseCidr6,
  validateConfig,
  dhcpServeOptions,
  maskToPrefix,
  parseDnsRecords,
} from "./config.ts";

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
