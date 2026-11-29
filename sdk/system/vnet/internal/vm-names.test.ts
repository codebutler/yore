// vm-names.test.ts — the VM DNS label registry (plan L6). Pure leaf: the
// address lookup is injected, so no stack import.
import { describe, expect, test, beforeEach } from "bun:test";
import {
  registerVmName,
  unregisterVmName,
  lookupVmName,
  listVmNames,
  resolveVmLabel,
  resetVmNamesForTests,
} from "./vm-names.ts";
import type { AddrLearnEntry } from "./addr-learn.ts";

function entry(partial: Partial<AddrLearnEntry> & { mac: string }): AddrLearnEntry {
  return { ip4: [], ip6: [], ip6LinkLocal: [], lastSeen: 0, ...partial };
}

beforeEach(() => {
  resetVmNamesForTests();
});

describe("vm-names registry", () => {
  test("registers under the sanitized label", () => {
    registerVmName("DOS 6.22 (backup)", { portId: "port1" });
    expect(lookupVmName("dos-6-22-backup")).toEqual({ portId: "port1", mac: undefined });
    expect(listVmNames()).toEqual([{ label: "dos-6-22-backup", portId: "port1", mac: undefined }]);
  });

  test("empty-sanitizing name registers nothing", () => {
    const dispose = registerVmName("  --- ", { portId: "port1" });
    expect(listVmNames()).toEqual([]);
    dispose(); // no-op
  });

  test("dispose removes only its own registration (last-wins re-register survives)", () => {
    const d1 = registerVmName("Win95", { portId: "port1" });
    registerVmName("Win95", { portId: "port2" }); // last wins
    d1(); // stale dispose must not clobber the live registration
    expect(lookupVmName("win95")).toEqual({ portId: "port2", mac: undefined });
    unregisterVmName("Win95");
    expect(lookupVmName("win95")).toBeNull();
  });

  test("resolveVmLabel prefers non-link-local ip6, falls back to link-local", () => {
    registerVmName("Win95", { portId: "port7" });
    const addrs: Record<string, AddrLearnEntry[]> = {
      port7: [
        entry({ mac: "aa:bb:cc:dd:ee:01", ip6LinkLocal: ["fe80::1"] }),
        entry({ mac: "aa:bb:cc:dd:ee:02", ip6: ["fdcb:a1a1:b2c3:d4e5::7"] }),
      ],
    };
    const get = (id: string) => addrs[id] ?? null;
    expect(resolveVmLabel("win95", get)).toBe("fdcb:a1a1:b2c3:d4e5::7");
    addrs.port7 = [entry({ mac: "aa:bb:cc:dd:ee:01", ip6LinkLocal: ["fe80::1"] })];
    expect(resolveVmLabel("win95", get)).toBe("fe80::1");
    addrs.port7 = [];
    expect(resolveVmLabel("win95", get)).toBeNull();
  });

  test("resolveVmLabel honors the mac filter and unknown labels/ports", () => {
    registerVmName("Win95", { portId: "port7", mac: "AA:BB:CC:DD:EE:02" });
    const get = () => [
      entry({ mac: "aa:bb:cc:dd:ee:01", ip6: ["fdcb::1"] }),
      entry({ mac: "aa:bb:cc:dd:ee:02", ip6: ["fdcb::2"] }),
    ];
    expect(resolveVmLabel("win95", get)).toBe("fdcb::2");
    expect(resolveVmLabel("nope", get)).toBeNull();
    registerVmName("gone", { portId: "portX" });
    expect(resolveVmLabel("gone", () => null)).toBeNull();
  });
});
