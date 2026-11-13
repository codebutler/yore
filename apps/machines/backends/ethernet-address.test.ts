import { describe, expect, test } from "bun:test";
import {
  RESERVED_ETHERNET_PREFIXES,
  formatEthernetAddress,
  isReservedEthernetAddress,
  machineEthernetAddress,
  parseEthernetAddress,
} from "./ethernet-address.ts";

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
      const mac = machineEthernetAddress(`vm-${i}`);
      const bytes = parseEthernetAddress(mac)!;
      expect(bytes).not.toBeNull();
      expect(bytes[0]! & 0x01).toBe(0); // unicast
      expect(bytes[0]! & 0x02).toBe(0x02); // locally administered
      expect(isReservedEthernetAddress(mac)).toBe(false);
      expect(VNET_RESERVED).not.toContain(mac);
    }
  });
});

describe("helpers", () => {
  test("format and parse round-trip", () => {
    const mac = "0a:1b:2c:3d:4e:5f";
    expect(formatEthernetAddress(parseEthernetAddress(mac)!)).toBe(mac);
    expect(parseEthernetAddress("0a:1b:2c:3d:4e")).toBeNull();
    expect(parseEthernetAddress("0a:1b:2c:3d:4e:zz")).toBeNull();
  });

  test("the reserved blocks cover vnet's own addresses", () => {
    for (const mac of VNET_RESERVED) expect(isReservedEthernetAddress(mac)).toBe(true);
    expect(RESERVED_ETHERNET_PREFIXES.length).toBeGreaterThan(0);
    expect(isReservedEthernetAddress("52:54:01:00:00:00")).toBe(false);
  });
});
