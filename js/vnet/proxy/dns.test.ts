import { describe, expect, test, beforeEach } from "bun:test";
import {
  rebuildProxyTable,
  resetProxyRegistryForTests,
  answerProxyDns,
  parseProxyDnsName,
  looksLikeProxyZoneName,
  formatProxyNodeUrl,
} from "./index.ts";
import { toIpv6, IDENTITY_NET_FS } from "../cb6-addr.ts";

const KEY = "a1b2c3d4e5f6789012345678abcdef01";

beforeEach(() => {
  resetProxyRegistryForTests();
  rebuildProxyTable({
    server: {
      proxy: {
        identity: IDENTITY_NET_FS,
        listen: [{ port: 80, protocol: "http" }],
        dns: { zone: "surf.internal" },
        module: async () => ({
          async handleConnection() {},
        }),
      },
    },
  });
});

describe("proxy dns", () => {
  test("parses name-fullkey label", () => {
    const p = parseProxyDnsName(`alice-${KEY}.surf.internal`);
    expect(p?.pubkey).toBe(KEY);
    expect(p?.zone).toBe("surf.internal");
  });

  test("parses pk literal", () => {
    const p = parseProxyDnsName(`${KEY}.pk.surf.internal`);
    expect(p?.pubkey).toBe(KEY);
  });

  test("AAAA equals toIpv6; display ignored", () => {
    const a = answerProxyDns(`alice-${KEY}.surf.internal`, "AAAA");
    const b = answerProxyDns(`bob-${KEY}.surf.internal`, "AAAA");
    expect(a?.ip).toBe(toIpv6(IDENTITY_NET_FS, KEY));
    expect(b?.ip).toBe(a!.ip);
  });

  test("A for name-key points at the gateway (vhost on :80)", () => {
    const a = answerProxyDns(`alice-${KEY}.surf.internal`, "A", {
      gatewayIp: "10.0.2.1",
    });
    expect(a).toEqual({ type: "A", ip: "10.0.2.1", ttl: 60 });
  });

  test("zone apex answers A + AAAA on the gateway", () => {
    expect(answerProxyDns("surf.internal", "A", { gatewayIp: "10.0.2.1" })).toEqual({
      type: "A",
      ip: "10.0.2.1",
      ttl: 60,
    });
    expect(
      answerProxyDns("surf.internal", "AAAA", { gatewayIp6: "fdcb:0:0:2::1" }),
    ).toEqual({
      type: "AAAA",
      ip: "fdcb:0:0:2::1",
      ttl: 60,
    });
  });

  test("bare hostname does not resolve", () => {
    expect(parseProxyDnsName("alice.surf.internal")).toBeNull();
    expect(answerProxyDns("alice.surf.internal", "AAAA")).toBeUndefined();
    expect(answerProxyDns("alice.surf.internal", "A")).toBeUndefined();
  });

  test("zone detection", () => {
    expect(looksLikeProxyZoneName(`x-${KEY}.surf.internal`)).toBe(true);
    expect(looksLikeProxyZoneName("example.com")).toBe(false);
  });

  test("formatProxyNodeUrl prefers name-key form", () => {
    expect(formatProxyNodeUrl({ hostname: "Alice", pubkey: KEY, zone: "surf.internal" })).toBe(
      `http://alice-${KEY}.surf.internal/`,
    );
  });

  test("formatProxyNodeUrl falls back to .pk when name empty", () => {
    expect(formatProxyNodeUrl({ hostname: "  ", pubkey: KEY, zone: "surf.internal" })).toBe(
      `http://${KEY}.pk.surf.internal/`,
    );
  });

  test("formatProxyNodeUrl truncates long hostnames to DNS label limit", () => {
    const long = "a".repeat(40);
    const url = formatProxyNodeUrl({ hostname: long, pubkey: KEY, zone: "surf.internal" });
    const host = new URL(url).hostname;
    const label = host.slice(0, host.length - ".surf.internal".length);
    expect(label.length).toBeLessThanOrEqual(63);
    expect(label.endsWith(`-${KEY}`)).toBe(true);
  });
});
