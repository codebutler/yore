import { expect, test } from "bun:test";
import type { NetworkInterfaceInfo } from "node:os";
import { isNear, refusals } from "./who.ts";

test("only computers nearby are heard", () => {
  const own = (cidr: string, family: "IPv4" | "IPv6") =>
    ({ cidr, family }) as unknown as NetworkInterfaceInfo;
  const interfaces = {
    eth0: [own("203.0.113.5/24", "IPv4"), own("2001:db8:1:2::5/64", "IPv6")],
  };
  for (const near of ["192.168.4.9", "10.1.1.1", "203.0.113.77", "2001:db8:1:2::9", "fe80::1"])
    expect([near, isNear(near, interfaces)]).toEqual([near, true]);
  for (const far of ["198.51.100.1", "8.8.8.8", "2001:db8:1:3::9"])
    expect([far, isNear(far, interfaces)]).toEqual([far, false]);
});

test("who guesses is turned away for a while, and nobody else", () => {
  let now = 0;
  const wrong = refusals(() => now);
  for (let i = 0; i < 20; i++) void wrong.refused("192.168.1.9");
  expect(wrong.isTurnedAway("192.168.1.9")).toBe(true);
  expect(wrong.isTurnedAway("192.168.1.8")).toBe(false);
  wrong.cameIn("192.168.1.7");
  for (let i = 0; i < 300; i++) void wrong.refused(`fd00::${i.toString(16)}`);
  expect(wrong.isTurnedAway("192.168.1.8")).toBe(true);
  expect(wrong.isTurnedAway("192.168.1.7")).toBe(false);
  now = 11 * 60_000;
  expect(wrong.isTurnedAway("192.168.1.9")).toBe(false);
});
