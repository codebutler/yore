// ethernet-address.ts — a machine's own Ethernet address, derived from its
// VM id. Pure (no VFS, no DOM), so bun tests load it headless.
//
// A real machine keeps its hardware address for life. A guest NIC that gets a
// new one every boot breaks everything keyed on it: the vnet reach policy
// (sdk/system/vnet/internal/reach-policy.ts keys by MAC), DHCP leases, and
// AppleTalk, whose stations bind their node address to the hardware address
// and refuse one that comes back with the same node but a different MAC until
// the old binding ages out. So the address is a function of the VM id: the
// same across boots, page reloads and Reset Hard Disk, different for every VM
// (a new VM gets a new random id, so a new address).
//
// The address is unicast with the locally-administered bit set (first octet
// x2/x6/xA/xE), never in the 52:54:00 block (QEMU's OUI; vnet keeps its
// gateway, taps and station tap in 52:54:00:cb) and never in Yore's own
// station block 02:79:6f:72:65 ("yore", the AppleShare station). A hash that
// lands in a reserved block is re-drawn with the next counter, so the result
// is still a pure function of the id.

/** Address blocks no machine may take, as lower-case colon-separated prefixes. */
export const RESERVED_ETHERNET_PREFIXES: readonly string[] = ["52:54:00", "02:79:6f:72:65"];

/** FNV-1a over `text`'s UTF-8, from `seed`, finished with murmur3's fmix32. */
function hash32(text: string, seed: number): number {
  let h = seed >>> 0;
  for (const byte of new TextEncoder().encode(text)) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/** Formats 6 bytes as `aa:bb:cc:dd:ee:ff`. */
export function formatEthernetAddress(bytes: ArrayLike<number>): string {
  return Array.from({ length: 6 }, (_, i) =>
    ((bytes[i] ?? 0) & 0xff).toString(16).padStart(2, "0"),
  ).join(":");
}

/** Parses `aa:bb:cc:dd:ee:ff` into 6 bytes; null for anything else. */
export function parseEthernetAddress(mac: string): Uint8Array | null {
  const parts = mac.split(":");
  if (parts.length !== 6 || parts.some((p) => !/^[0-9a-fA-F]{2}$/.test(p))) return null;
  return Uint8Array.from(parts, (p) => parseInt(p, 16));
}

/** Whether `mac` is in one of RESERVED_ETHERNET_PREFIXES. */
export function isReservedEthernetAddress(mac: string): boolean {
  const lower = mac.toLowerCase();
  return RESERVED_ETHERNET_PREFIXES.some((prefix) => lower.startsWith(`${prefix}:`));
}

/**
 * The AppleTalk node a new machine with this VM id tries first: its factory
 * parameter RAM's node hint. EtherTalk Phase 2 user nodes are 1–253 (0 is
 * "unknown", 254 reserved, 255 broadcast). Without it every new machine,
 * being a clone, starts at node 1; then shutting one Mac down and starting
 * another puts a second hardware address on the same AppleTalk address, which
 * a station that bound the address to the first one refuses for minutes. Two
 * machines whose hints match still sort it out the usual way: AARP probes
 * and the holder answers.
 */
export function machineAppleTalkNodeHint(vmId: string): number {
  return (hash32(`yore-machines-atalk-node/${vmId}`, 0x811c9dc5) % 253) + 1;
}

/**
 * The Ethernet address of the machine with this VM id: unicast, locally
 * administered, outside RESERVED_ETHERNET_PREFIXES, and the same every time
 * it is asked for the same id.
 */
export function machineEthernetAddress(vmId: string): string {
  for (let round = 0; ; round++) {
    const key = `yore-machines-nic/${String(round)}/${vmId}`;
    const a = hash32(key, 0x811c9dc5);
    const b = hash32(key, 0x9e3779b9);
    const bytes = [
      ((a >>> 24) & 0xfc) | 0x02,
      (a >>> 16) & 0xff,
      (a >>> 8) & 0xff,
      a & 0xff,
      (b >>> 24) & 0xff,
      (b >>> 16) & 0xff,
    ];
    const mac = formatEthernetAddress(bytes);
    if (!isReservedEthernetAddress(mac)) return mac;
  }
}
