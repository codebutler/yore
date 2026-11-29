// station-mac.ts — the address rule for the vnet host station port.
//
// lwIP's bridge (bridgeif_input) hands a unicast addressed to the bridge's own
// hardware address, or to ANY port's own hardware address, to the CPU instead
// of switching it (bridgeif_is_local_mac). So a station that transmits from one
// of those addresses can never be answered: replies to it land in lwIP, not at
// the station. The station must therefore use an address of its own. A source
// address must also be an individual (unicast) address. Leaf module, bun-tested.

const MAC_RE = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;

/**
 * Normalise and check a station MAC. Returns it lower-cased; throws when it is
 * malformed, a group (multicast/broadcast) address, or one of `reserved` (the
 * bridge's and its ports' own hardware addresses).
 */
export function checkStationMac(mac: string, reserved: readonly string[]): string {
  const normal = mac.trim().toLowerCase();
  if (!MAC_RE.test(normal)) {
    throw new Error(`vnet: host station MAC "${mac}" is not an xx:xx:xx:xx:xx:xx address`);
  }
  if (parseInt(normal.slice(0, 2), 16) & 0x01) {
    throw new Error(
      `vnet: host station MAC ${normal} is a group address; a station needs a unicast MAC`,
    );
  }
  if (reserved.some((r) => r.toLowerCase() === normal)) {
    throw new Error(
      `vnet: host station MAC ${normal} is the bridge's or a bridge port's own address; ` +
        "frames to it go to the gateway stack, not the station",
    );
  }
  return normal;
}
