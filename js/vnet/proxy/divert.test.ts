// dispatch + slirp: yore6 SYN is accepted and never treated as clearnet.
import { describe, expect, test, beforeEach } from "bun:test";
import { Slirp, type WanCtx, type TCPConnection, type UdpDatagram } from "../wan/slirp.ts";
import {
  createEthEncoderBuf,
  makePacket,
  ETHERTYPE_IPV6,
  IPV6_NEXT_TCP,
  parseIpv6Text,
  type PacketSpec,
} from "../wan/codecs.ts";
import { toIpv6, IDENTITY_YORE } from "../yore6-addr.ts";
import { rebuildProxyTable, resetProxyRegistryForTests, tryHandleYore6Tcp } from "./index.ts";

const mac = (s: string) => new Uint8Array(s.split(":").map((x) => parseInt(x, 16)));
const KEY = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";
const VM_MAC = mac("52:54:00:cb:01:01");
const GW_MAC = mac("52:54:00:cb:00:03");
const VM_IP6 = parseIpv6Text("fdcb:0:0:2::100");
const GW_IP6 = parseIpv6Text("fdcb:0:0:2::2");
const YORE6_DEST = parseIpv6Text(toIpv6(IDENTITY_YORE, KEY));

beforeEach(() => {
  resetProxyRegistryForTests();
});

describe("yore6 divert", () => {
  test("tryHandleYore6Tcp accepts and loads plugin; clearnet dest returns false", async () => {
    let handled = false;
    let seenDestAddr = "";
    rebuildProxyTable({
      server: {
        proxy: {
          identity: IDENTITY_YORE,
          listen: [{ port: 80, protocol: "http" }],
          module: async () => ({
            async handleConnection(conn: { destAddr: string }) {
              handled = true;
              seenDestAddr = conn.destAddr;
            },
          }),
        },
      },
    });

    const connects: TCPConnection[] = [];
    const ctx: WanCtx = {
      routerMac: GW_MAC,
      routerIp: new Uint8Array([10, 0, 2, 2]),
      routerIp6: GW_IP6,
      lan: { network: new Uint8Array([10, 0, 2, 0]), mask: new Uint8Array([255, 255, 255, 0]) },
      lan6: { network: parseIpv6Text("fdcb:0:0:2::"), prefixLen: 64 },
      receive() {},
      onTcpConnect(conn, destIp, destPort) {
        if (tryHandleYore6Tcp(conn, destIp, destPort)) {
          connects.push(conn);
          return;
        }
        connects.push(conn);
        conn.accept();
      },
      onUdpDatagram(_dg: UdpDatagram) {},
    };
    const slirp = new Slirp(ctx);
    const enc = createEthEncoderBuf();
    const syn: PacketSpec = {
      eth: { ethertype: ETHERTYPE_IPV6, src: VM_MAC, dest: GW_MAC },
      ipv6: { nextHeader: IPV6_NEXT_TCP, src: VM_IP6, dest: YORE6_DEST },
      tcp: {
        sport: 51000,
        dport: 80,
        seq: 1,
        ackn: 0,
        winsize: 64240,
        syn: true,
      },
    };
    slirp.handleFrame(makePacket(enc, syn));
    expect(connects.length).toBe(1);
    // Allow microtask for plugin load.
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 10));
    expect(handled).toBe(true);
    // destAddr carries the accepted yore6 dest so the plugin can self-divert
    // (net-web/proxy.ts matches it against this pc's own key).
    expect(seenDestAddr).toBe(toIpv6(IDENTITY_YORE, KEY));

    // Clearnet dest is not claimed by tryHandleYore6Tcp alone.
    expect(tryHandleYore6Tcp(connects[0]!, parseIpv6Text("2001:db8::1"), 80)).toBe(false);
  });
});
