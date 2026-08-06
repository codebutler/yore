// ping-command leaf tests: argv parsing + target resolution (pure). The live
// transports (vnet ICMP, net-fs GC_PING) are covered by vnet/guest-connect
// tests; runPing is exercised in the browser.
import { describe, expect, test } from "bun:test";
import { parsePingArgv, resolvePingTarget, needsP2pTransport } from "./ping-command.ts";
import { toIpv6, toLanPrefix, hostLanAddress, IDENTITY_YORE } from "./vnet/yore6-addr.ts";

const SELF_KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const PEER_KEY = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";
const OTHER_KEY = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";

const ctx = {
  selfPubkey: SELF_KEY,
  selfHostname: "BASEMENT-PC",
  roster: [{ pubkey: PEER_KEY, hostname: "KIDS-COMPUTER" }],
};

describe("parsePingArgv", () => {
  test("defaults", () => {
    expect(parsePingArgv(["ping", "10.0.2.1"])).toEqual({
      target: "10.0.2.1",
      count: 4,
      intervalMs: 1000,
      timeoutMs: 3000,
    });
  });
  test("flags", () => {
    expect(parsePingArgv(["ping", "-c", "2", "-i", "0.5", "-W", "1", "host"])).toEqual({
      target: "host",
      count: 2,
      intervalMs: 500,
      timeoutMs: 1000,
    });
  });
  test("bad argv → null", () => {
    expect(parsePingArgv(["ping"])).toBeNull();
    expect(parsePingArgv(["ping", "-c"])).toBeNull();
    expect(parsePingArgv(["ping", "-c", "0", "x"])).toBeNull();
    expect(parsePingArgv(["ping", "-x", "host"])).toBeNull();
    expect(parsePingArgv(["ping", "a", "b"])).toBeNull();
  });
});

describe("resolvePingTarget", () => {
  test("own keyId → p2p loopback", () => {
    const plan = resolvePingTarget(SELF_KEY, ctx);
    expect(plan).toMatchObject({ kind: "p2p", pubkey: SELF_KEY, loopback: true });
  });
  test("roster keyId → p2p via peer hostname", () => {
    const plan = resolvePingTarget(PEER_KEY.toUpperCase(), ctx);
    expect(plan).toMatchObject({ kind: "p2p", pubkey: PEER_KEY, via: "KIDS-COMPUTER" });
  });
  test("unknown keyId → error", () => {
    expect(resolvePingTarget(OTHER_KEY, ctx).kind).toBe("error");
  });
  test("retired 32-hex key → error", () => {
    expect(resolvePingTarget(SELF_KEY.slice(0, 32), ctx).kind).toBe("error");
  });
  test("roster hostname (case-insensitive) → p2p", () => {
    const plan = resolvePingTarget("kids-computer", ctx);
    expect(plan).toMatchObject({ kind: "p2p", pubkey: PEER_KEY });
  });
  test("own hostname → loopback", () => {
    expect(resolvePingTarget("BASEMENT-PC", ctx)).toMatchObject({ kind: "p2p", loopback: true });
  });
  test("collision-suffixed /Neighbors name (NAME·abcd) → the suffixed peer", () => {
    // Two peers share a hostname; /Neighbors disambiguates the later one (in
    // pubkey order) with a ·<short-pubkey> suffix — ping accepts that form.
    const twinCtx = {
      selfPubkey: SELF_KEY,
      selfHostname: "BASEMENT-PC",
      roster: [
        { pubkey: PEER_KEY, hostname: "TWIN" },
        { pubkey: OTHER_KEY, hostname: "TWIN" },
      ],
    };
    const [first, second] = [PEER_KEY, OTHER_KEY].sort();
    expect(resolvePingTarget("TWIN", twinCtx)).toMatchObject({ kind: "p2p", pubkey: first });
    expect(resolvePingTarget(`TWIN·${second.slice(0, 4)}`, twinCtx)).toMatchObject({
      kind: "p2p",
      pubkey: second,
    });
  });
  test("peer-not-found errors are marked retryable; structural ones are not", () => {
    expect(resolvePingTarget(OTHER_KEY, ctx)).toMatchObject({ kind: "error", retryable: true });
    const guest = resolvePingTarget(
      toLanPrefix(IDENTITY_YORE, SELF_KEY).cidr.replace("::/64", "::2"),
      ctx,
    );
    expect(guest).toMatchObject({ kind: "error" });
    expect((guest as { retryable?: boolean }).retryable).toBeUndefined();
  });

  test("yore6 sink address of a roster peer → p2p", () => {
    const addr = toIpv6(IDENTITY_YORE, PEER_KEY);
    const plan = resolvePingTarget(addr, ctx);
    expect(plan).toMatchObject({ kind: "p2p", pubkey: PEER_KEY, addr });
  });
  test("yore6 sink address of self → loopback", () => {
    const plan = resolvePingTarget(toIpv6(IDENTITY_YORE, SELF_KEY), ctx);
    expect(plan).toMatchObject({ kind: "p2p", loopback: true });
  });
  test("yore6 sink address nobody owns → error", () => {
    expect(resolvePingTarget(toIpv6(IDENTITY_YORE, OTHER_KEY), ctx).kind).toBe("error");
  });

  test("peer keyed-LAN address → p2p via the owning gateway", () => {
    const { cidr } = toLanPrefix(IDENTITY_YORE, PEER_KEY);
    const guestAddr = cidr.replace("::/64", "::abcd");
    const plan = resolvePingTarget(guestAddr, ctx);
    expect(plan).toMatchObject({ kind: "p2p", pubkey: PEER_KEY, via: "KIDS-COMPUTER" });
  });
  test("own gateway ::1 → loopback; own guest address → honest error", () => {
    expect(resolvePingTarget(hostLanAddress(IDENTITY_YORE, SELF_KEY), ctx)).toMatchObject({
      kind: "p2p",
      loopback: true,
    });
    const { cidr } = toLanPrefix(IDENTITY_YORE, SELF_KEY);
    const guest = resolvePingTarget(cidr.replace("::/64", "::2"), ctx);
    expect(guest.kind).toBe("error");
    expect((guest as { message: string }).message).toContain("guest");
  });
  test("unowned keyed prefix → error", () => {
    const { cidr } = toLanPrefix(IDENTITY_YORE, OTHER_KEY);
    expect(resolvePingTarget(cidr.replace("::/64", "::1"), ctx).kind).toBe("error");
  });

  test("non-yore6 IPv6 → error; malformed v6 → bad address", () => {
    expect(resolvePingTarget("fe80::1", ctx).kind).toBe("error");
    expect(resolvePingTarget("::gg", ctx).kind).toBe("error");
  });

  test("IPv4 literal / DNS name → icmp4", () => {
    expect(resolvePingTarget("10.0.2.1", ctx)).toEqual({ kind: "icmp4", host: "10.0.2.1" });
    expect(resolvePingTarget("gateway.internal", ctx)).toEqual({
      kind: "icmp4",
      host: "gateway.internal",
    });
  });
});

describe("needsP2pTransport", () => {
  test("keys and yore6 literals do; v4/names don't", () => {
    expect(needsP2pTransport(SELF_KEY)).toBe(true);
    expect(needsP2pTransport(toIpv6(IDENTITY_YORE, PEER_KEY))).toBe(true);
    expect(needsP2pTransport(hostLanAddress(IDENTITY_YORE, PEER_KEY))).toBe(true);
    expect(needsP2pTransport("10.0.2.1")).toBe(false);
    expect(needsP2pTransport("KIDS-COMPUTER")).toBe(false);
    expect(needsP2pTransport("fe80::1")).toBe(false);
  });
});
