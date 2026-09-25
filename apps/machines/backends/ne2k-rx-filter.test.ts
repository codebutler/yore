// Documents the intended NE2000 RXCR accept filter after
// vendor/v86/patches/pc-ne2k-multicast.patch. Upstream stubbed the multicast
// branch with `return`, so IPv6 NDP (33:33:…) never reached guests.

import { test, expect } from "bun:test";

/** Mirror of Ne2k.prototype.receive's accept decision (post-patch). */
function ne2kAccepts(rxcr: number, dest: number[], mac: number[]): boolean {
  const isBcast = dest.every((b) => b === 0xff);
  const isMcast = (dest[0]! & 1) === 1;
  const uniMatch = dest.every((b, i) => b === mac[i]);
  if (rxcr & 0x10) return true; // promiscuous
  if (rxcr & 4 && isBcast) return true; // broadcast
  if (rxcr & 8 && isMcast) return true; // multicast (FIXED — upstream returned here)
  return uniMatch;
}

const MAC = [0x52, 0x54, 0x00, 0xcb, 0x02, 0x01];
const RA_MCAST = [0x33, 0x33, 0x00, 0x00, 0x00, 0x01]; // ff02::1
const BCAST = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff];

test("ne2k with AM+AB accepts IPv6 RA multicast (SLAAC path)", () => {
  // Typical guest RXCR after enabling IPv6: AB|AM = 0x0c
  expect(ne2kAccepts(0x0c, RA_MCAST, MAC)).toBe(true);
  expect(ne2kAccepts(0x0c, BCAST, MAC)).toBe(true);
  expect(ne2kAccepts(0x0c, MAC, MAC)).toBe(true);
});

test("ne2k without AM rejects RA multicast (pre-IPv6 / filter off)", () => {
  expect(ne2kAccepts(0x04, RA_MCAST, MAC)).toBe(false); // broadcast only
  expect(ne2kAccepts(0x00, RA_MCAST, MAC)).toBe(false);
});

test("promiscuous accepts everything", () => {
  expect(ne2kAccepts(0x10, RA_MCAST, MAC)).toBe(true);
  expect(ne2kAccepts(0x10, [1, 2, 3, 4, 5, 6], MAC)).toBe(true);
});
