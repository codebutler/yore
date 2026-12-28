import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { beforeEach as beforeStorageTest, afterEach as afterStorageTest } from "bun:test";
import { describe, test, expect } from "bun:test";
import {
  fieldsToConfig,
  configToFields,
  WAN_PROVIDERS,
  loadWan,
  saveWan,
  buildServiceRows,
  yoreAddressFor,
  tailscaleStatusSummary,
  buildTailscalePeerRows,
  defaultTailscaleStatus,
  normalizeTailscaleHostname,
  type NetFormFields,
} from "./store.ts";

// A localStorage of this file's own, for its tests only: test files can share
// one process (a plain `bun test a b c`), so a global left installed — holding
// the WAN prefs saveWan wrote — would be what the next file's vnet stack reads.
// Install it for these tests, empty it after each, and put back what was there.
const memStore = new Map<string, string>();
let releaseStorage = () => {};
beforeStorageTest(() => {
  releaseStorage = bindTestStorage(memStore);
});
afterStorageTest(() => {
  releaseStorage();
});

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
    expect(err).toMatch(/not an address/);
    // What the user typed is still persisted — they're mid-edit, not wrong forever.
    expect(loadWan().custom?.url).toBe("nope");
  });

  test("loadWan defaults to enabled + the first (default) provider", () => {
    memStore.clear();
    const prefs = loadWan();
    expect(prefs.enabled).toBe(true);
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
  test("one row per listener, carrying both IP addresses", () => {
    const rows = buildServiceRows({
      gateway: "10.0.2.1",
      gateway6: "fdcb:0:0:2::1",
      services: listeners,
    });
    expect(rows.map((r) => r.label)).toEqual(["Surf HTTP", "9P file sharing", "Buzz IRC"]);
    expect(rows.map((r) => r.ipv4)).toEqual(["10.0.2.1:80", "10.0.2.1:564", "10.0.2.1:6667"]);
    expect(rows.map((r) => r.ipv6)).toEqual([
      "[fdcb:0:0:2::1]:80",
      "[fdcb:0:0:2::1]:564",
      "[fdcb:0:0:2::1]:6667",
    ]);
    expect(rows.map((r) => r.listening)).toEqual([true, true, false]);
  });

  test("an unavailable IPv6 interface leaves its address blank", () => {
    const rows = buildServiceRows({ gateway: "10.0.2.1", services: listeners });
    expect(rows.every((r) => r.ipv6 === "")).toBe(true);
  });

  test("the protocol picks the scheme; an unknown one falls back to host:port", () => {
    const b = { identity: "yore", port: 5190, protocol: "oscar", dnsZone: "buzz.internal" };
    expect(yoreAddressFor(b, { yore: KEY }, "buttercup")).toBe(
      `buttercup-${KEY_LABELS}.buzz.internal:5190`,
    );
    expect(
      yoreAddressFor(
        { identity: "yore", port: 443, protocol: "https", dnsZone: "yore.internal" },
        { yore: KEY },
        "buttercup",
      ),
    ).toBe(`https://buttercup-${KEY_LABELS}.yore.internal/`);
    // No zone → no keyed address at all.
    expect(yoreAddressFor({ ...b, dnsZone: undefined }, { yore: KEY }, "buttercup")).toBe("");
  });
});

test("legacy form normalizers retain native prefix coercion and checkbox truthiness", () => {
  const hints: string[] = [];
  const prefix = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(prefix);
      hints.push(hint);
      return " 56 ";
    },
  };
  const cfg = fieldsToConfig({
    ...fields,
    prefix6: prefix,
    dhcpServerEnabled: 0,
    routerAdvertisementsEnabled: "false",
  });
  expect(cfg.gatewayCidr6).toBe("fdcb:0:0:2::1/56");
  expect(hints).toEqual(["string"]);
  expect(cfg.dhcpServerEnabled).toBe(false);
  expect(cfg.routerAdvertisementsEnabled).toBe(true);
  expect(fieldsToConfig({ ...fields, prefix6: null }).gatewayCidr6).toBe("fdcb:0:0:2::1/64");
});

test("older stored configs retain omitted-toggle and DNS display defaults", () => {
  const value = configToFields({ gatewayCidr: "10.0.2.1/24" });
  expect(value.dhcpServerEnabled).toBe(true);
  expect(value.routerAdvertisementsEnabled).toBe(true);
  expect(value.preferredDns).toBe("0.0.0.0");
  expect(value.alternateDns).toBe("");
  expect(value.dnsRecordsText).toBe("");
});

describe("Tailscale store helpers", () => {
  test("summarizes status across lifecycle phases", () => {
    const off = defaultTailscaleStatus({ enabled: false, hostname: "yore" });
    expect(tailscaleStatusSummary(off, false)).toEqual({
      text: "The virtual network is off.",
      tone: "off",
    });
    expect(tailscaleStatusSummary(off, true)).toEqual({ text: "Off", tone: "off" });
    expect(
      tailscaleStatusSummary(
        {
          ...off,
          enabled: true,
          phase: "needs-login",
          authUrl: "https://login.tailscale.com/a/123",
        },
        true,
      ),
    ).toEqual({ text: "Sign in to finish connecting.", tone: "busy" });
    expect(
      tailscaleStatusSummary(
        {
          ...off,
          enabled: true,
          phase: "running",
          tailnetName: "home.ts.net",
          peers: [
            {
              id: "1",
              name: "nas.home.ts.net",
              hostName: "nas",
              os: "linux",
              addresses: ["100.64.0.2"],
              online: true,
            },
          ],
        },
        true,
      ),
    ).toEqual({ text: "Connected to home.ts.net — 1 device.", tone: "ok" });
  });

  test("sorts online tailnet peers first and formats addresses", () => {
    const rows = buildTailscalePeerRows([
      {
        id: "2",
        name: "zed.ts.net",
        hostName: "zed",
        os: "linux",
        addresses: ["100.64.0.5"],
        online: false,
      },
      {
        id: "1",
        name: "box.ts.net",
        hostName: "box",
        os: "macOS",
        addresses: ["fd7a:115c:a1e0::1", "100.64.0.2"],
        online: true,
      },
      {
        id: "3",
        name: "alpha.ts.net",
        hostName: "alpha",
        os: "linux",
        addresses: ["fd7a:115c:a1e0::3"],
        online: true,
      },
    ]);
    expect(rows).toEqual([
      { id: "3", name: "alpha", ip: "fd7a:115c:a1e0::3", os: "linux", online: true },
      { id: "1", name: "box", ip: "100.64.0.2", os: "macOS", online: true },
      { id: "2", name: "zed", ip: "100.64.0.5", os: "linux", online: false },
    ]);
  });

  test("normalizes device hostnames", () => {
    expect(normalizeTailscaleHostname("  My Yore PC! ")).toBe("my-yore-pc");
    expect(normalizeTailscaleHostname("   ")).toBe("yore");
  });
});
