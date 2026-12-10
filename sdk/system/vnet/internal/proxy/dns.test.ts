import { fixturePromise } from "../../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../../std/testing/required.ts";
import { describe, expect, test, beforeEach } from "bun:test";
import {
  rebuildProxyTable,
  resetProxyRegistryForTests,
  answerProxyDns,
  parseProxyDnsName,
  looksLikeProxyZoneName,
  formatProxyNodeUrl,
  sanitizeDnsLabel,
} from "./index.ts";
import { toIpv6, IDENTITY_YORE } from "../yore6-addr.ts";

const KEY = "a1b2c3d4e5f6789012345678abcdef01fedcba9876543210abcdef0123456789";
/**
 * A 64-hex key never fits one 63-char DNS label, so every keyed name is split:
 * `<name>-<first32>.<second32>.<zone>`, or `<first32>.<second32>.pk.<zone>`
 * when there is no display name.
 */
const keyLabels = (k: string) => `${k.slice(0, 32)}.${k.slice(32)}`;
const nodeName = (name: string, k: string = KEY) => `${name}-${keyLabels(k)}`;

beforeEach(() => {
  resetProxyRegistryForTests();
  rebuildProxyTable({
    server: {
      proxy: {
        identity: IDENTITY_YORE,
        listen: [{ port: 80, protocol: "http" }],
        dns: { zone: "yore.internal" },
        module: () =>
          fixturePromise(() => ({
            async handleConnection() {},
          })),
      },
    },
  });
});

describe("proxy dns", () => {
  test("parses name-fullkey label", () => {
    const p = parseProxyDnsName(`${nodeName("alice")}.yore.internal`);
    expect(p?.pubkey).toBe(KEY);
    expect(p?.zone).toBe("yore.internal");
  });

  test("parses pk literal", () => {
    const p = parseProxyDnsName(`${keyLabels(KEY)}.pk.yore.internal`);
    expect(p?.pubkey).toBe(KEY);
  });

  test("AAAA equals toIpv6; display ignored", () => {
    const a = answerProxyDns(`${nodeName("alice")}.yore.internal`, "AAAA");
    const b = answerProxyDns(`${nodeName("bob")}.yore.internal`, "AAAA");
    expect(a?.ip).toBe(toIpv6(IDENTITY_YORE, KEY));
    expect(b?.ip).toBe(requireFixture(a, "dns.test.ts:54: expected a").ip);
  });

  test("A for name-key points at the gateway (vhost on :80)", () => {
    const a = answerProxyDns(`${nodeName("alice")}.yore.internal`, "A", {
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
    expect(looksLikeProxyZoneName(`${nodeName("x")}.yore.internal`)).toBe(true);
    expect(looksLikeProxyZoneName("example.com")).toBe(false);
  });

  test("formatProxyNodeUrl prefers name-key form", () => {
    expect(formatProxyNodeUrl({ hostname: "Alice", pubkey: KEY, zone: "yore.internal" })).toBe(
      `http://${nodeName("alice")}.yore.internal/`,
    );
  });

  test("formatProxyNodeUrl falls back to .pk when name empty", () => {
    expect(formatProxyNodeUrl({ hostname: "  ", pubkey: KEY, zone: "yore.internal" })).toBe(
      `http://${keyLabels(KEY)}.pk.yore.internal/`,
    );
  });

  test("formatProxyNodeUrl truncates long hostnames to DNS label limit", () => {
    const long = "a".repeat(40);
    const url = formatProxyNodeUrl({ hostname: long, pubkey: KEY, zone: "yore.internal" });
    const host = new URL(url).hostname;
    // The display name shares the FIRST label with the key's first half, so
    // that label is what the 63-char limit applies to.
    const label = host.split(".")[0];
    expect(label.length).toBeLessThanOrEqual(63);
    expect(label.endsWith(`-${KEY.slice(0, 32)}`)).toBe(true);
    expect(label.startsWith("a".repeat(30))).toBe(true);
  });
});

describe("vm names left of the key (L6)", () => {
  const OTHER = "ffb2c3d4e5f6789012345678abcdef01fedcba9876543210abcdef0123456789";

  test("parses vm label left of name-key", () => {
    const p = parseProxyDnsName(`dos622.${nodeName("alice")}.yore.internal`);
    expect(p?.pubkey).toBe(KEY);
    expect(p?.vmLabel).toBe("dos622");
    expect(p?.display).toBe("alice");
  });

  test("parses vm label left of pk form", () => {
    const p = parseProxyDnsName(`win95.${keyLabels(KEY)}.pk.yore.internal`);
    expect(p?.pubkey).toBe(KEY);
    expect(p?.vmLabel).toBe("win95");
  });

  test("rejects bad left labels", () => {
    expect(parseProxyDnsName(`-bad.${nodeName("alice")}.yore.internal`)).toBeNull();
    expect(parseProxyDnsName(`two.deep.${nodeName("alice")}.yore.internal`)).toBeNull();
  });

  test("own key answers AAAA from the local resolver at 30s TTL", () => {
    const calls: string[] = [];
    const ans = answerProxyDns(`dos622.${nodeName("alice")}.yore.internal`, "AAAA", {
      ownPubkey: KEY,
      resolveVmLabel: (label) => {
        calls.push(label);
        return "fdcb:a1a1:b2c3:d4e5::abcd";
      },
    });
    expect(ans).toEqual({ type: "AAAA", ip: "fdcb:a1a1:b2c3:d4e5::abcd", ttl: 30 });
    expect(calls).toEqual(["dos622"]);
  });

  test("own key + unknown label → undefined (NXDOMAIN)", () => {
    const ans = answerProxyDns(`nope.${nodeName("alice")}.yore.internal`, "AAAA", {
      ownPubkey: KEY,
      resolveVmLabel: () => null,
    });
    expect(ans).toBeUndefined();
  });

  test("A query for a vm name is not answered", () => {
    const ans = answerProxyDns(`dos622.${nodeName("alice")}.yore.internal`, "A", {
      ownPubkey: KEY,
      resolveVmLabel: () => "fdcb::1",
    });
    expect(ans).toBeUndefined();
  });

  test("foreign guest names are not advertised out of band", () => {
    const q = `dos622.${nodeName("bob", OTHER)}.yore.internal`;
    expect(answerProxyDns(q, "AAAA", { ownPubkey: KEY })).toBeUndefined();
  });

  test("sanitizeDnsLabel", () => {
    expect(sanitizeDnsLabel("DOS 6.22 (backup)")).toBe("dos-6-22-backup");
    expect(sanitizeDnsLabel("  ---  ")).toBe("");
  });
});

describe("proxy dns second zone", () => {
  beforeEach(() => {
    resetProxyRegistryForTests();
    rebuildProxyTable({
      buzz: {
        proxy: {
          identity: IDENTITY_YORE,
          listen: [
            { port: 6667, protocol: "irc" },
            { port: 5190, protocol: "oscar" },
          ],
          dns: { zone: "buzz.internal" },
          module: () =>
            fixturePromise(() => ({
              async handleConnection() {},
            })),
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

  test("local.<zone> file:// gateway → gateway (#875)", () => {
    expect(answerProxyDns("local.buzz.internal", "A", { gatewayIp: "10.0.2.1" })).toEqual({
      type: "A",
      ip: "10.0.2.1",
      ttl: 60,
    });
    expect(answerProxyDns("local.buzz.internal", "AAAA", { gatewayIp6: "fdcb:0:0:2::1" })).toEqual({
      type: "AAAA",
      ip: "fdcb:0:0:2::1",
      ttl: 60,
    });
  });

  test("parses split 64-hex labels", () => {
    const a = KEY.slice(0, 32);
    const b = KEY.slice(32);
    const p = parseProxyDnsName(`alice-${a}.${b}.buzz.internal`);
    expect(p?.pubkey).toBe(KEY);
    expect(formatProxyNodeUrl({ hostname: "Alice", pubkey: KEY, zone: "buzz.internal" })).toBe(
      `http://alice-${a}.${b}.buzz.internal/`,
    );
  });
});

describe("proxy dns M8 zones (files.internal & mail.internal)", () => {
  beforeEach(() => {
    resetProxyRegistryForTests();
    rebuildProxyTable({
      filer: {
        proxy: {
          identity: IDENTITY_YORE,
          listen: [{ port: 5640, protocol: "9p" }],
          dns: { zone: "files.internal" },
          module: () =>
            fixturePromise(() => ({
              async handleConnection() {},
            })),
        },
      },
      mail: {
        proxy: {
          identity: IDENTITY_YORE,
          listen: [
            { port: 25, protocol: "smtp" },
            { port: 587, protocol: "smtp" },
            { port: 143, protocol: "imap" },
          ],
          dns: { zone: "mail.internal" },
          module: () =>
            fixturePromise(() => ({
              async handleConnection() {},
            })),
        },
      },
    });
  });

  test("smtp/imap/files/neighbors service labels resolve to gateway", () => {
    expect(answerProxyDns("smtp.mail.internal", "A", { gatewayIp: "10.0.2.1" })).toEqual({
      type: "A",
      ip: "10.0.2.1",
      ttl: 60,
    });
    expect(answerProxyDns("imap.mail.internal", "AAAA", { gatewayIp6: "fdcb:0:0:2::1" })).toEqual({
      type: "AAAA",
      ip: "fdcb:0:0:2::1",
      ttl: 60,
    });
    expect(answerProxyDns("neighbors.files.internal", "A", { gatewayIp: "10.0.2.1" })).toEqual({
      type: "A",
      ip: "10.0.2.1",
      ttl: 60,
    });
    expect(answerProxyDns("files.internal", "AAAA", { gatewayIp6: "fdcb:0:0:2::1" })).toEqual({
      type: "AAAA",
      ip: "fdcb:0:0:2::1",
      ttl: 60,
    });
  });

  test("key-bearing names under files.internal and mail.internal resolve to yore6 AAAA", () => {
    const expected = toIpv6(IDENTITY_YORE, KEY);
    expect(answerProxyDns(`${nodeName("alice")}.files.internal`, "AAAA")?.ip).toBe(expected);
    expect(answerProxyDns(`${nodeName("alice")}.mail.internal`, "AAAA")?.ip).toBe(expected);
  });
});
