import { describe, expect, test } from "bun:test";
import {
  RESERVED_ETHERNET_PREFIXES,
  formatEthernetAddress,
  isReservedEthernetAddress,
  machineAppleTalkNodeHint,
  machineEthernetAddress,
  parseEthernetAddress,
} from "./ethernet-address.ts";

function requiredAt<T>(values: ArrayLike<T>, index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new Error(`Missing ${label} at index ${String(index)}`);
  return value;
}

function requiredAddress(value: string): Uint8Array {
  const bytes = parseEthernetAddress(value);
  if (bytes === null) throw new Error(`Expected a valid Ethernet address: ${value}`);
  return bytes;
}

const VNET_RESERVED = [
  "52:54:00:cb:00:01", // gateway
  "52:54:00:cb:02:07", // a pool tap
  "52:54:00:cb:03:01", // station tap
  "02:79:6f:72:65:01", // the AppleShare station
];

describe("machineEthernetAddress", () => {
  test("is the same for the same id, every time", () => {
    const id = "6f1d3c2a-8b4e-4f7a-9c1d-2e3f4a5b6c7d";
    expect(machineEthernetAddress(id)).toBe(machineEthernetAddress(id));
    // Pinned: a change here re-addresses every existing machine.
    expect(machineEthernetAddress(id)).toBe("ba:d4:60:74:47:3e");
    expect(machineEthernetAddress("vm-a")).toBe("ea:e5:f5:d9:54:98");
  });

  test("differs across ids", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20000; i++) seen.add(machineEthernetAddress(crypto.randomUUID()));
    expect(seen.size).toBe(20000);
    expect(machineEthernetAddress("vm-1")).not.toBe(machineEthernetAddress("vm-2"));
  });

  test("is unicast and locally administered, outside every reserved block", () => {
    for (let i = 0; i < 20000; i++) {
      const mac = machineEthernetAddress(`vm-${String(i)}`);
      const bytes = requiredAddress(mac);
      expect(bytes).not.toBeNull();
      const first = requiredAt(bytes, 0, "first address byte");
      expect(first & 0x01).toBe(0); // unicast
      expect(first & 0x02).toBe(0x02); // locally administered
      expect(isReservedEthernetAddress(mac)).toBe(false);
      expect(VNET_RESERVED).not.toContain(mac);
    }
  });
});

describe("machineAppleTalkNodeHint", () => {
  test("is a user node, the same for the same id", () => {
    expect(machineAppleTalkNodeHint("vm-a")).toBe(machineAppleTalkNodeHint("vm-a"));
    // Pinned: a change here moves every new machine's first node.
    expect(machineAppleTalkNodeHint("vm-a")).toBe(50);
    for (let i = 0; i < 20000; i++) {
      const n = machineAppleTalkNodeHint(crypto.randomUUID());
      expect(Number.isInteger(n) && n >= 1 && n <= 253).toBe(true);
    }
  });

  test("spreads across the range", () => {
    const counts: number[] = Array.from({ length: 254 }, () => 0);
    const N = 253 * 200;
    for (let i = 0; i < N; i++) counts[machineAppleTalkNodeHint(`vm-${String(i)}`)]++;
    expect(counts[0]).toBe(0);
    const used = counts.slice(1);
    // Every node is reached, none more than twice its share.
    expect(Math.min(...used)).toBeGreaterThan(100);
    expect(Math.max(...used)).toBeLessThan(400);
    // Two random ids rarely share a node (≈ 1/253).
    let same = 0;
    for (let i = 0; i < 10000; i++)
      if (machineAppleTalkNodeHint(`a${String(i)}`) === machineAppleTalkNodeHint(`b${String(i)}`))
        same++;
    expect(same).toBeLessThan(100);
  });

  test("is not the MAC's hash", () => {
    let differ = 0;
    for (let i = 0; i < 100; i++) {
      const mac = requiredAddress(machineEthernetAddress(`vm-${String(i)}`));
      if (machineAppleTalkNodeHint(`vm-${String(i)}`) !== requiredAt(mac, 5, "last address byte"))
        differ++;
    }
    expect(differ).toBeGreaterThan(90);
  });
});

describe("helpers", () => {
  test("format and parse round-trip", () => {
    const mac = "0a:1b:2c:3d:4e:5f";
    expect(formatEthernetAddress(requiredAddress(mac))).toBe(mac);
    expect(parseEthernetAddress("0a:1b:2c:3d:4e")).toBeNull();
    expect(parseEthernetAddress("0a:1b:2c:3d:4e:zz")).toBeNull();
  });

  test("the reserved blocks cover vnet's own addresses", () => {
    for (const mac of VNET_RESERVED) expect(isReservedEthernetAddress(mac)).toBe(true);
    expect(RESERVED_ETHERNET_PREFIXES.length).toBeGreaterThan(0);
    expect(isReservedEthernetAddress("52:54:01:00:00:00")).toBe(false);
  });
});
