import { describe, test, expect } from "bun:test";
import {
  fieldsToConfig,
  configToFields,
  WAN_PROVIDERS,
  loadWan,
  saveWan,
  buildServiceRows,
  yoreAddressFor,
  type NetFormFields,
} from "./store.ts";

const memStore = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => memStore.get(k) ?? null,
  setItem: (k: string, v: string) => void memStore.set(k, v),
  removeItem: (k: string) => void memStore.delete(k),
  clear: () => memStore.clear(),
  key: () => null,
  length: 0,
} as Storage;

const fields: NetFormFields = {
  ip: "10.0.2.1",
  mask: "255.255.255.0",
  ip6: "fdcb:0:0:2::1",
  prefix6: "64",
  preferredDns: "10.0.2.1",
  alternateDns: "0.0.0.0",
  dhcpStart: "10.0.2.100",
  dhcpEnd: "10.0.2.200",
  dnsRecordsText: "gateway.internal=10.0.2.1\nfiler.internal=10.0.2.2",
  dhcpServerEnabled: true,
  routerAdvertisementsEnabled: true,
};

describe("fieldsToConfig", () => {
  test("assembles dual-stack CIDRs and filters empty/placeholder DNS", () => {
    const cfg = fieldsToConfig(fields);
    expect(cfg.gatewayCidr).toBe("10.0.2.1/24");
    expect(cfg.gatewayCidr6).toBe("fdcb:0:0:2::1/64");
    expect(cfg.dhcpServerEnabled).toBe(true);
    expect(cfg.routerAdvertisementsEnabled).toBe(true);
    expect(cfg.dhcpStart).toBe("10.0.2.100");
    expect(cfg.dhcpEnd).toBe("10.0.2.200");
    // "0.0.0.0" placeholder alternate DNS is dropped.
    expect(cfg.dnsServers).toEqual(["10.0.2.1"]);
    expect(cfg.dnsRecords).toEqual([
      { name: "gateway.internal", ip: "10.0.2.1" },
      { name: "filer.internal", ip: "10.0.2.2" },
    ]);
  });

  test("preserves DHCP/RA toggles when turned off", () => {
    const cfg = fieldsToConfig({
      ...fields,
      dhcpServerEnabled: false,
      routerAdvertisementsEnabled: false,
    });
    expect(cfg.dhcpServerEnabled).toBe(false);
    expect(cfg.routerAdvertisementsEnabled).toBe(false);
  });
});

describe("configToFields", () => {
  test("splits a stored config back into display strings", () => {
    const f = configToFields({
      gatewayCidr: "10.0.2.1/24",
      gatewayCidr6: "fdcb:0:0:2::1/64",
      dhcpServerEnabled: true,
      routerAdvertisementsEnabled: false,
      dhcpStart: "10.0.2.100",
      dhcpEnd: "10.0.2.200",
      dnsServers: ["10.0.2.1"],
      dnsRecords: [{ name: "gateway.internal", ip: "10.0.2.1" }],
    });
    expect(f.ip).toBe("10.0.2.1");
    expect(f.mask).toBe("255.255.255.0");
    expect(f.ip6).toBe("fdcb:0:0:2::1");
    expect(f.prefix6).toBe("64");
    expect(f.preferredDns).toBe("10.0.2.1");
    expect(f.alternateDns).toBe(""); // no second server → blank
    expect(f.dnsRecordsText).toBe("gateway.internal=10.0.2.1");
    expect(f.dhcpServerEnabled).toBe(true);
    expect(f.routerAdvertisementsEnabled).toBe(false);
  });

  test("a malformed gatewayCidr falls back to 0.0.0.0 defaults", () => {
    const f = configToFields({
      gatewayCidr: "not-a-cidr",
      gatewayCidr6: "also-bad",
      dhcpServerEnabled: true,
      routerAdvertisementsEnabled: true,
      dhcpStart: "",
      dhcpEnd: "",
      dnsServers: [],
      dnsRecords: [],
    });
    expect(f.ip).toBe("0.0.0.0");
    expect(f.mask).toBe("0.0.0.0");
    // An unparsable v6 CIDR falls back to identity-derived addressing.
    expect(f.ip6).toBe("auto");
    expect(f.dhcpStart).toBe("0.0.0.0");
    expect(f.dnsRecordsText).toBe("");
  });

  test('gatewayCidr6 "auto" round-trips through the form fields', () => {
    const f = configToFields({
      gatewayCidr: "10.0.2.1/24",
      gatewayCidr6: "auto",
      dhcpServerEnabled: true,
      routerAdvertisementsEnabled: true,
      dhcpStart: "10.0.2.100",
      dhcpEnd: "10.0.2.200",
      dnsServers: ["10.0.2.1"],
      dnsRecords: [],
    });
    expect(f.ip6).toBe("auto");
    expect(f.prefix6).toBe("64");
    expect(fieldsToConfig(f).gatewayCidr6).toBe("auto");
    // An empty field also means "auto"; "AUTO" is case-insensitive.
    expect(fieldsToConfig({ ...f, ip6: "" }).gatewayCidr6).toBe("auto");
    expect(fieldsToConfig({ ...f, ip6: " AUTO " }).gatewayCidr6).toBe("auto");
  });
});

describe("wan uplink", () => {
  test("WAN_PROVIDERS lists the demo gateways, Puter, and your own relay", () => {
    expect(WAN_PROVIDERS.map((p) => p.id)).toEqual([
      "demo-mercury",
      "demo-anura",
      "puter",
      "custom",
    ]);
    // Only Puter needs a credential; the demos are anonymous.
    expect(WAN_PROVIDERS.filter((p) => p.requiresAuth).map((p) => p.id)).toEqual(["puter"]);
    // Only the custom relay asks the panel for a URL (pc#799).
    expect(WAN_PROVIDERS.filter((p) => p.needsEndpoint).map((p) => p.id)).toEqual(["custom"]);
  });

  test("saveWan refuses to cycle the uplink on an unusable custom relay URL", async () => {
    memStore.clear();
    const err = await saveWan({
      enabled: true,
      provider: "custom",
      custom: { url: "nope", wispVersion: 1 },
    });
    expect(err).toMatch(/valid URL/);
    // What the user typed is still persisted — they're mid-edit, not wrong forever.
    expect(loadWan().custom?.url).toBe("nope");
  });

  test("loadWan defaults to disabled + the first (default) provider", () => {
    memStore.clear();
    const prefs = loadWan();
    expect(prefs.enabled).toBe(false);
    expect(prefs.provider).toBe(WAN_PROVIDERS[0].id);
  });
});

// ── the merged service list ────────────────────────────────────────────────
// "Host services" and "the YoreNet proxy" are one listener reached two ways
// (gateway = location, yore6 = identity), so the panel shows one row carrying
// both addresses. A key-32 net-fs zone and a key-64 buzz zone exercise both
// label layouts formatProxyNodeUrl emits.

// One identity family ("yore") and one key shape (64-hex) — every proxy on
// this machine resolves to the same key, so both zones below share it.
const KEY = "a".repeat(64);
const KEY_LABELS = `${"a".repeat(32)}.${"a".repeat(32)}`;

describe("service rows", () => {
  const listeners = [
    { port: 80, label: "Surf HTTP", listening: true },
    { port: 564, label: "9P file sharing", listening: true },
    { port: 6667, label: "Buzz IRC", listening: false },
  ];
  const bindings = [
    { identity: "yore", port: 80, protocol: "http", dnsZone: "yore.internal" },
    { identity: "yore", port: 6667, protocol: "irc", dnsZone: "buzz.internal" },
  ];
  const keys = { yore: KEY };

  test("one row per listener, carrying both addresses", () => {
    const rows = buildServiceRows({
      gateway: "10.0.2.1",
      services: listeners,
      bindings,
      keys,
      hostname: "buttercup",
    });
    expect(rows.map((r) => r.label)).toEqual(["Surf HTTP", "9P file sharing", "Buzz IRC"]);
    // Every service is reachable at the gateway...
    expect(rows.map((r) => r.gateway)).toEqual(["10.0.2.1:80", "10.0.2.1:564", "10.0.2.1:6667"]);
    // ...but only the ones whose app declares a `proxy:` manifest have a keyed
    // address. 9P registers a gateway listener only — that absence is the real
    // difference between the two, and the reason they're one table now.
    expect(rows[0].yore).toBe(`http://buttercup-${KEY_LABELS}.yore.internal/`);
    expect(rows[1].yore).toBe("");
    expect(rows[2].yore).toBe(`irc://buttercup-${KEY_LABELS}.buzz.internal:6667`);
    expect(rows.map((r) => r.listening)).toEqual([true, true, false]);
  });

  test("a keyless identity family yields no keyed address (not a broken one)", () => {
    const rows = buildServiceRows({
      gateway: "10.0.2.1",
      services: listeners,
      bindings,
      keys: {},
      hostname: "buttercup",
    });
    expect(rows.every((r) => r.yore === "")).toBe(true);
  });

  test("the protocol picks the scheme; an unknown one falls back to host:port", () => {
    const b = { identity: "yore", port: 5190, protocol: "oscar", dnsZone: "buzz.internal" };
    expect(yoreAddressFor(b, { yore: KEY }, "buttercup")).toBe(
      `buttercup-${KEY_LABELS}.buzz.internal:5190`,
    );
    // No zone → no keyed address at all.
    expect(yoreAddressFor({ ...b, dnsZone: undefined }, { yore: KEY }, "buttercup")).toBe("");
  });
});
