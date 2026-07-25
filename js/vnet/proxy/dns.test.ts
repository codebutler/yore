import { describe, expect, test, beforeEach } from "bun:test";
import {
  rebuildProxyTable,
  resetProxyRegistryForTests,
  answerProxyDns,
  parseProxyDnsName,
  looksLikeProxyZoneName,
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

  test("bare hostname does not resolve", () => {
    expect(parseProxyDnsName("alice.surf.internal")).toBeNull();
    expect(answerProxyDns("alice.surf.internal", "AAAA")).toBeUndefined();
  });

  test("zone detection", () => {
    expect(looksLikeProxyZoneName(`x-${KEY}.surf.internal`)).toBe(true);
    expect(looksLikeProxyZoneName("example.com")).toBe(false);
  });
});
