import { expect, test } from "bun:test";
import { ownSide } from "./own-side.ts";
import { hostLanAddress, IDENTITY_YORE, toIpv6 } from "./yore6-addr.ts";

const ME = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";
const OTHER = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";
const lan = (key: string, host: string) =>
  hostLanAddress(IDENTITY_YORE, key).replace(/::1$/, `::${host}`);

const own = ownSide({
  pubkey: () => ME,
  gatewayCidr: "10.0.2.1/24",
  gatewayCidr6: `${lan(ME, "1")}/64`,
});

test("this computer and its guests, by any form of their addresses", () => {
  for (const address of [
    "127.0.0.1",
    "::1",
    "10.0.2.1",
    "10.0.2.15",
    "::ffff:10.0.2.15",
    "::ffff:a00:20f",
    "fe80::5054:ff:fecb:7701",
    "fe80::1%3",
    toIpv6(IDENTITY_YORE, ME),
    toIpv6(IDENTITY_YORE, ME).toUpperCase(),
    lan(ME, "1"),
    lan(ME, "5054:ff:fecb:7701"),
  ])
    expect([address, own(address)]).toEqual([address, true]);
});

test("nobody else, and nobody it cannot place", () => {
  for (const address of [
    toIpv6(IDENTITY_YORE, OTHER),
    lan(OTHER, "1"),
    lan(OTHER, "50"),
    "10.0.3.15",
    "::ffff:10.0.3.15",
    "8.8.8.8",
    "0.0.0.0",
    "::",
    "2001:db8::1",
    "fdcb:0:0:2::50",
    "",
    "guest",
    "10.0.2.15.example",
    "10.0.2.999",
    ":::1",
  ])
    expect([address, own(address)]).toEqual([address, false]);
});

test("a wide LAN does not take in the neighbors", () => {
  const wide = ownSide({ pubkey: () => ME, gatewayCidr: "10.0.0.1/8", gatewayCidr6: "fd00::1/8" });
  expect(wide("10.9.9.9")).toBe(true);
  expect(wide("fd12::9")).toBe(true);
  expect(wide(lan(ME, "9"))).toBe(true);
  expect(wide(lan(OTHER, "9"))).toBe(false);
  expect(wide(toIpv6(IDENTITY_YORE, OTHER))).toBe(false);
});

test("without a key, no YoreNet address is its own", () => {
  const keyless = ownSide({
    pubkey: () => null,
    gatewayCidr: "10.0.2.1/24",
    gatewayCidr6: "fdcb:0:0:2::1/64",
  });
  expect(keyless("fdcb:0:0:2::50")).toBe(true);
  expect(keyless(toIpv6(IDENTITY_YORE, OTHER))).toBe(false);
});
