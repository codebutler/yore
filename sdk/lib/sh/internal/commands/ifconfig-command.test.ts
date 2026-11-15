import { required as requireFixture } from "../../../../std/testing/required.ts";
// Tests for the pure ifconfig leaves: netmask math, interface building, and
// the argv → text renderer (sdk/lib/sh/internal/commands/ifconfig-command.ts). The live gatherer
// (runIfconfig) is exercised in the browser; everything else is covered here.

import { describe, test, expect } from "bun:test";
import {
  netmaskFromPrefix,
  buildInterfaces,
  renderIfconfig,
  type IfconfigSnapshot,
} from "./ifconfig-command.ts";
import {
  IDENTITY_YORE,
  toIpv6,
  hostLanAddress,
} from "../../../../system/vnet/internal/yore6-addr.ts";

const KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function snap(over: Partial<IfconfigSnapshot> = {}): IfconfigSnapshot {
  return {
    vnet: {
      enabled: true,
      cidr: "10.0.2.1/24",
      gateway6: "fdcb:0:1:2::1",
      prefix6: "fdcb:0:1:2::/64",
      wan6: "fdcb:0:0:2::2",
      wan: null,
      wanError: null,
      ports: 2,
      leases: 1,
    },
    identity: { pubkey: KEY, hostname: "BUTTERCUP" },
    p2p: { started: true, peers: 3 },
    ...over,
  };
}

describe("netmaskFromPrefix", () => {
  test("common prefixes", () => {
    expect(netmaskFromPrefix(24)).toBe("255.255.255.0");
    expect(netmaskFromPrefix(8)).toBe("255.0.0.0");
    expect(netmaskFromPrefix(16)).toBe("255.255.0.0");
    expect(netmaskFromPrefix(20)).toBe("255.255.240.0");
    expect(netmaskFromPrefix(32)).toBe("255.255.255.255");
    expect(netmaskFromPrefix(0)).toBe("0.0.0.0");
  });
});

describe("buildInterfaces", () => {
  test("full snapshot yields lo0/lan0/wan0/yore0", () => {
    const names = buildInterfaces(snap()).map((i) => i.name);
    expect(names).toEqual(["lo0", "lan0", "wan0", "yore0"]);
  });

  test("lan0 carries gateway addrs, ports and leases", () => {
    const lan = requireFixture(
      buildInterfaces(snap()).find((i) => i.name === "lan0"),
      'ifconfig-command.test.ts:57: expected buildInterfaces(snap()).find((i) => i.name === "lan0")',
    );
    expect(lan.flags).toContain("UP");
    expect(lan.lines).toContain("inet 10.0.2.1 netmask 255.255.255.0");
    expect(lan.lines).toContain("inet6 fdcb:0:1:2::1 prefixlen 64");
    expect(lan.lines).toContain("status: active (2 ports, 1 lease)");
  });

  test("vnet disabled → lan0 DOWN and no wan0", () => {
    const s = snap();
    s.vnet = { ...s.vnet, enabled: false };
    const ifaces = buildInterfaces(s);
    expect(ifaces.map((i) => i.name)).toEqual(["lo0", "lan0", "yore0"]);
    const lan = requireFixture(
      ifaces.find((i) => i.name === "lan0"),
      'ifconfig-command.test.ts:69: expected ifaces.find((i) => i.name === "lan0")',
    );
    expect(lan.flags).not.toContain("UP");
    expect(lan.lines).toEqual(["status: inactive (virtual network is down)"]);
    // Loopback rides the vnet gateway rewrite — down with it.
    expect(
      requireFixture(
        ifaces.find((i) => i.name === "lo0"),
        'ifconfig-command.test.ts:73: expected ifaces.find((i) => i.name === "lo0")',
      ).flags,
    ).toEqual(["LOOPBACK"]);
  });

  test("wan0 without an uplink is honest about it", () => {
    const wan = requireFixture(
      buildInterfaces(snap()).find((i) => i.name === "wan0"),
      'ifconfig-command.test.ts:77: expected buildInterfaces(snap()).find((i) => i.name === "wan0")',
    );
    expect(wan.flags).not.toContain("UP");
    expect(wan.lines).toContain("inet6 fdcb:0:0:2::2 prefixlen 64");
    expect(wan.lines).toContain("status: no uplink configured");
  });

  test("wan0 with a connected uplink shows endpoint + flows", () => {
    const s = snap();
    s.vnet = {
      ...s.vnet,
      wan: { endpoint: "wss://wisp.example/", connected: true, tcpFlows: 3, udpFlows: 0 },
    };
    const wan = requireFixture(
      buildInterfaces(s).find((i) => i.name === "wan0"),
      'ifconfig-command.test.ts:89: expected buildInterfaces(s).find((i) => i.name === "wan0")',
    );
    expect(wan.flags).toEqual(["UP", "POINTOPOINT", "RUNNING"]);
    expect(wan.lines).toContain("wisp wss://wisp.example/");
    expect(wan.lines).toContain("status: connected (3 tcp / 0 udp flows)");
  });

  test("wan0 with a failed uplink reports the error, not 'no uplink'", () => {
    const s = snap();
    s.vnet = { ...s.vnet, wanError: "bad token" };
    const wan = requireFixture(
      buildInterfaces(s).find((i) => i.name === "wan0"),
      'ifconfig-command.test.ts:98: expected buildInterfaces(s).find((i) => i.name === "wan0")',
    );
    expect(wan.flags).not.toContain("UP");
    expect(wan.lines).toContain("status: uplink error (bad token)");
    expect(wan.lines.join("\n")).not.toContain("no uplink configured");
  });

  test("yore0 carries the identity /128, keyed-LAN /64, hostname and key", () => {
    const yore = requireFixture(
      buildInterfaces(snap()).find((i) => i.name === "yore0"),
      'ifconfig-command.test.ts:105: expected buildInterfaces(snap()).find((i) => i.name === "yore0")',
    );
    expect(yore.flags).toEqual(["UP", "POINTOPOINT", "RUNNING"]);
    expect(yore.lines).toContain(`inet6 ${toIpv6(IDENTITY_YORE, KEY)} prefixlen 128`);
    expect(yore.lines).toContain(`inet6 ${hostLanAddress(IDENTITY_YORE, KEY)} prefixlen 64`);
    expect(yore.lines).toContain("hostname BUTTERCUP");
    expect(yore.lines).toContain(`key ${KEY}`);
    expect(yore.lines).toContain("status: active (3 peers online)");
  });

  test("yore0 without identity / with lobby down", () => {
    const noId = requireFixture(
      buildInterfaces(snap({ identity: null })).find((i) => i.name === "yore0"),
      'ifconfig-command.test.ts:115: expected buildInterfaces(snap({ identity: null })).find((i) => i.name === "yore0")',
    );
    expect(noId.flags).toEqual(["POINTOPOINT"]);
    expect(noId.lines).toEqual(["status: inactive (no machine identity yet)"]);

    const down = requireFixture(
      buildInterfaces(snap({ p2p: { started: false, peers: 0 } })).find((i) => i.name === "yore0"),
      'ifconfig-command.test.ts:119: expected buildInterfaces(snap({ p2p: { started: false, peers: 0 } })).find( (i) => i.name === "yore0", )',
    );
    expect(down.flags).toEqual(["POINTOPOINT"]);
    expect(down.lines).toContain("status: inactive (YoreNet bridge is down)");
  });
});

describe("renderIfconfig", () => {
  test("renders headers with flags and mtu", () => {
    const r = renderIfconfig(snap(), ["ifconfig"]);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("lo0: flags=<UP,LOOPBACK,RUNNING> mtu 65536");
    expect(r.stdout).toContain("lan0: flags=<UP,BROADCAST,RUNNING> mtu 1500");
    expect(r.stdout).toContain("        inet 10.0.2.1 netmask 255.255.255.0");
    // yore0 has no meaningful MTU (the bridge carries TCP streams).
    expect(r.stdout).toContain("yore0: flags=<UP,POINTOPOINT,RUNNING>\n");
    expect(r.stdout.endsWith("\n")).toBe(true);
  });

  test("interface filter shows just that interface", () => {
    const r = renderIfconfig(snap(), ["ifconfig", "yore0"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("yore0:");
    expect(r.stdout).not.toContain("lan0:");
  });

  test("-a is accepted (same as no filter)", () => {
    const r = renderIfconfig(snap(), ["ifconfig", "-a"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("lan0:");
  });

  test("unknown interface / bad flag / extra args error out", () => {
    const unknown = renderIfconfig(snap(), ["ifconfig", "eth9"]);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toBe("ifconfig: interface eth9 does not exist\n");

    const badFlag = renderIfconfig(snap(), ["ifconfig", "-x"]);
    expect(badFlag.status).toBe(1);
    expect(badFlag.stderr).toContain("usage:");

    const extra = renderIfconfig(snap(), ["ifconfig", "lan0", "up"]);
    expect(extra.status).toBe(1);
    expect(extra.stderr).toContain("usage:");
  });
});
