import { describe, expect, test, beforeEach } from "bun:test";
import {
  rebuildProxyTable,
  resetProxyRegistryForTests,
  answerProxyDns,
  parseProxyDnsName,
  looksLikeProxyZoneName,
  formatProxyNodeUrl,
} from "./index.ts";
import { toIpv6, IDENTITY_NET_FS } from "../yore6-addr.ts";

const KEY = "a1b2c3d4e5f6789012345678abcdef01";

beforeEach(() => {
  resetProxyRegistryForTests();
  rebuildProxyTable({
    server: {
      proxy: {
        identity: IDENTITY_NET_FS,
        listen: [{ port: 80, protocol: "http" }],
        dns: { zone: "yore.internal" },
        module: async () => ({
          async handleConnection() {},
        }),
      },
    },
  });
});

describe("proxy dns", () => {
  test("parses name-fullkey label", () => {
    const p = parseProxyDnsName(`alice-${KEY}.yore.internal`);
    expect(p?.pubkey).toBe(KEY);
    expect(p?.zone).toBe("yore.internal");
  });

  test("parses pk literal", () => {
    const p = parseProxyDnsName(`${KEY}.pk.yore.internal`);
    expect(p?.pubkey).toBe(KEY);
  });

  test("AAAA equals toIpv6; display ignored", () => {
    const a = answerProxyDns(`alice-${KEY}.yore.internal`, "AAAA");
    const b = answerProxyDns(`bob-${KEY}.yore.internal`, "AAAA");
    expect(a?.ip).toBe(toIpv6(IDENTITY_NET_FS, KEY));
    expect(b?.ip).toBe(a!.ip);
  });

  test("A for name-key points at the gateway (vhost on :80)", () => {
    const a = answerProxyDns(`alice-${KEY}.yore.internal`, "A", {
      gatewayIp: "10.0.2.1",
    });
    expect(a).toEqual({ type: "A", ip: "10.0.2.1", ttl: 60 });
  });

  test("zone apex answers A + AAAA on the gateway", () => {
    expect(answerProxyDns("yore.internal", "A", { gatewayIp: "10.0.2.1" })).toEqual({
      type: "A",
      ip: "10.0.2.1",
      ttl: 60,
    });
    expect(answerProxyDns("yore.internal", "AAAA", { gatewayIp6: "fdcb:0:0:2::1" })).toEqual({
      type: "AAAA",
      ip: "fdcb:0:0:2::1",
      ttl: 60,
    });
  });

  test("bare hostname does not resolve", () => {
    expect(parseProxyDnsName("alice.yore.internal")).toBeNull();
    expect(answerProxyDns("alice.yore.internal", "AAAA")).toBeUndefined();
    expect(answerProxyDns("alice.yore.internal", "A")).toBeUndefined();
  });

  test("zone detection", () => {
    expect(looksLikeProxyZoneName(`x-${KEY}.yore.internal`)).toBe(true);
    expect(looksLikeProxyZoneName("example.com")).toBe(false);
  });

  test("formatProxyNodeUrl prefers name-key form", () => {
    expect(formatProxyNodeUrl({ hostname: "Alice", pubkey: KEY, zone: "yore.internal" })).toBe(
      `http://alice-${KEY}.yore.internal/`,
    );
  });

  test("formatProxyNodeUrl falls back to .pk when name empty", () => {
    expect(formatProxyNodeUrl({ hostname: "  ", pubkey: KEY, zone: "yore.internal" })).toBe(
      `http://${KEY}.pk.yore.internal/`,
    );
  });

  test("formatProxyNodeUrl truncates long hostnames to DNS label limit", () => {
    const long = "a".repeat(40);
    const url = formatProxyNodeUrl({ hostname: long, pubkey: KEY, zone: "yore.internal" });
    const host = new URL(url).hostname;
    const label = host.slice(0, host.length - ".yore.internal".length);
    expect(label.length).toBeLessThanOrEqual(63);
    expect(label.endsWith(`-${KEY}`)).toBe(true);
  });
});

const KEY64 = "a1b2c3d4e5f6789012345678abcdef01fedcba9876543210abcdef0123456789";

describe("proxy dns buzz zone", () => {
  beforeEach(() => {
    resetProxyRegistryForTests();
    rebuildProxyTable({
      buzz: {
        proxy: {
          identity: "buzz",
          listen: [
            { port: 6667, protocol: "irc" },
            { port: 5190, protocol: "oscar" },
          ],
          dns: { zone: "buzz.internal" },
          module: async () => ({
            async handleConnection() {},
          }),
        },
      },
    });
  });

  test("irc/aim service labels → gateway", () => {
    expect(answerProxyDns("irc.buzz.internal", "A", { gatewayIp: "10.0.2.1" })).toEqual({
      type: "A",
      ip: "10.0.2.1",
      ttl: 60,
    });
    expect(answerProxyDns("aim.buzz.internal", "AAAA", { gatewayIp6: "fdcb:0:0:2::1" })).toEqual({
      type: "AAAA",
      ip: "fdcb:0:0:2::1",
      ttl: 60,
    });
  });

  test("parses split 64-hex labels", () => {
    const a = KEY64.slice(0, 32);
    const b = KEY64.slice(32);
    const p = parseProxyDnsName(`alice-${a}.${b}.buzz.internal`);
    expect(p?.pubkey).toBe(KEY64);
    expect(formatProxyNodeUrl({ hostname: "Alice", pubkey: KEY64, zone: "buzz.internal" })).toBe(
      `http://alice-${a}.${b}.buzz.internal/`,
    );
  });
});
