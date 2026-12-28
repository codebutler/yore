// End-to-end integration test against the real tcpip.js lwIP stack:
// verifies Tailscale TUN dynamic addressing/routing, MagicDNS resolution,
// host UDP round-trip to a tailnet peer, guest LAN -> Tailscale SNAT/un-NAT
// round-trip, and clean teardown on disconnect.

import { afterEach, describe, expect, test } from "bun:test";
import * as vnet from "../../../vnet.ts";
import type {
  TailscaleEngineCallbacks,
  TailscaleEngineClient,
} from "../../../../platform/vendors/tailscale.ts";
import {
  ETHERTYPE_IPV4,
  IPV4_PROTO_UDP,
  createEthEncoderBuf,
  makePacket,
  parseIp,
} from "../wan/codecs.ts";
import { updateIpv4HeaderChecksum, updateIpv4L4Checksum } from "./nat.ts";
import type { TailscaleNetMap } from "./types.ts";

const NETMAP: TailscaleNetMap = {
  tailnetName: "demo.ts.net",
  magicDNSSuffix: "tail9999.ts.net",
  magicDNSEnabled: true,
  self: {
    name: "yore.tail9999.ts.net",
    hostName: "yore",
    addresses: ["100.64.2.10", "fd7a:115c:a1e0::10"],
    online: true,
    machineStatus: "MachineAuthorized",
  },
  peers: [
    {
      id: "1",
      name: "echo-peer.tail9999.ts.net",
      hostName: "echo-peer",
      os: "linux",
      addresses: ["100.64.2.20", "fd7a:115c:a1e0::20"],
      online: true,
    },
  ],
  subnetRoutes: ["192.168.77.0/24", "0.0.0.0/0"],
};

function makeUdpReply(outbound: Uint8Array, replyPayload: Uint8Array): Uint8Array {
  const ihl = ((outbound[0] ?? 0x45) & 0x0f) * 4;
  const srcIp = outbound.subarray(12, 16);
  const dstIp = outbound.subarray(16, 20);
  const sport = ((outbound[ihl] ?? 0) << 8) | (outbound[ihl + 1] ?? 0);
  const dport = ((outbound[ihl + 2] ?? 0) << 8) | (outbound[ihl + 3] ?? 0);
  const totalLen = 20 + 8 + replyPayload.length;
  const pkt = new Uint8Array(totalLen);
  pkt[0] = 0x45;
  pkt[2] = (totalLen >> 8) & 0xff;
  pkt[3] = totalLen & 0xff;
  pkt[8] = 64;
  pkt[9] = IPV4_PROTO_UDP;
  pkt.set(dstIp, 12);
  pkt.set(srcIp, 16);
  pkt[20] = (dport >> 8) & 0xff;
  pkt[21] = dport & 0xff;
  pkt[22] = (sport >> 8) & 0xff;
  pkt[23] = sport & 0xff;
  const udpLen = 8 + replyPayload.length;
  pkt[24] = (udpLen >> 8) & 0xff;
  pkt[25] = udpLen & 0xff;
  pkt.set(replyPayload, 28);
  updateIpv4HeaderChecksum(pkt, 20);
  updateIpv4L4Checksum(pkt, 20, IPV4_PROTO_UDP);
  return pkt;
}

afterEach(async () => {
  await vnet.disconnectTailscale();
  await vnet.disable({ persist: false });
  vnet.setTailscaleClientFactoryForTests(null);
});

describe("vnet Tailscale integration (real lwIP stack)", () => {
  test("routes MagicDNS + host UDP + guest SNAT UDP over tsTun and cleans up on disconnect", async () => {
    const outboundPackets: Uint8Array[] = [];
    let cbs: TailscaleEngineCallbacks | null = null;

    vnet.setTailscaleClientFactoryForTests((callbacks): TailscaleEngineClient => {
      cbs = callbacks;
      return {
        start() {
          callbacks.onState("Running");
          callbacks.onNetMap(NETMAP);
        },
        sendPacket(pkt) {
          outboundPackets.push(pkt);
          // Echo UDP packets sent to 100.64.2.20:9000 back to sender.
          if ((pkt[0] ?? 0) >> 4 === 4 && pkt[9] === IPV4_PROTO_UDP) {
            const dst = `${String(pkt[16])}.${String(pkt[17])}.${String(pkt[18])}.${String(pkt[19])}`;
            const ihl = ((pkt[0] ?? 0x45) & 0x0f) * 4;
            const dport = ((pkt[ihl + 2] ?? 0) << 8) | (pkt[ihl + 3] ?? 0);
            if (dst === "100.64.2.20" && dport === 9000) {
              const payload = pkt.subarray(ihl + 8);
              const reply = new Uint8Array(payload.length + 3);
              reply.set(new TextEncoder().encode("ok:"), 0);
              reply.set(payload, 3);
              callbacks.onPacket(makeUdpReply(pkt, reply));
            }
          }
        },
        login() {},
        loginWithAuthKey() {},
        logout() {},
        stop() {},
      };
    });

    await vnet.enable({ persist: false });
    const err = await vnet.connectTailscale({ hostname: "yore", persist: false });
    expect(err).toBeNull();
    expect(cbs).not.toBeNull();

    // Give async addAddress on tsTun a microtask turn to settle.
    await new Promise((r) => setTimeout(r, 30));

    const tsStatus = vnet.getTailscaleStatus();
    expect(tsStatus.phase).toBe("running");
    expect(tsStatus.ipv4).toBe("100.64.2.10");
    expect(tsStatus.ipv6).toBe("fd7a:115c:a1e0::10");
    expect(tsStatus.routes).toContain("100.64.0.0/10");
    expect(tsStatus.routes).toContain("fd7a:115c:a1e0::/48");
    expect(tsStatus.routes).toContain("192.168.77.0/24");
    expect(tsStatus.routes).not.toContain("0.0.0.0/0");

    // MagicDNS resolution via hostResolve.
    expect(await vnet.hostResolve("echo-peer")).toBe("100.64.2.20");
    expect(await vnet.hostResolve("echo-peer.tail9999.ts.net")).toBe("100.64.2.20");
    expect(await vnet.hostResolve("missing.tail9999.ts.net")).toBeNull();

    // Host UDP round-trip to tailnet peer by MagicDNS name.
    const sock = await vnet.hostUdpConnect("echo-peer", 9000, "terminal");
    const hostReply = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("host UDP reply timeout"));
      }, 3000);
      sock.onData = (data) => {
        clearTimeout(timer);
        resolve(new TextDecoder().decode(data));
      };
      sock.send(new TextEncoder().encode("hello"));
    });
    sock.close();
    expect(hostReply).toBe("ok:hello");
    // Host packet left tsTun sourced from our Tailscale IP (100.64.2.10).
    const firstOutbound = outboundPackets[0];
    expect(firstOutbound).toBeDefined();
    expect(Array.from(firstOutbound?.subarray(12, 16) ?? [])).toEqual([100, 64, 2, 10]);

    // Guest VM UDP packet (10.0.2.50:4444 -> 100.64.2.20:9000) gets SNATed to
    // 100.64.2.10:<ephemeral>, echoed by fake peer, and un-NATed back to 10.0.2.50:4444!
    const guestMac = new Uint8Array([0x52, 0x54, 0x00, 0xaa, 0xbb, 0x50]);
    const gwMac = new Uint8Array([0x52, 0x54, 0x00, 0xcb, 0x00, 0x01]);
    let guestPush: ((frame: Uint8Array) => void) | null = null;
    const guestReadable = new ReadableStream<Uint8Array>({
      start(controller) {
        guestPush = (frame) => {
          controller.enqueue(frame);
        };
      },
    });
    let resolveGuestReply: ((payload: string) => void) | null = null;
    const guestReplyPromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("guest SNAT reply timeout"));
      }, 3000);
      resolveGuestReply = (val) => {
        clearTimeout(timer);
        resolve(val);
      };
    });
    const guestWritable = new WritableStream<Uint8Array>({
      write(frame) {
        const ethertype = ((frame[12] ?? 0) << 8) | (frame[13] ?? 0);
        // Answer ARP request from gateway for 10.0.2.50 so lwIP can deliver the reply!
        if (ethertype === 0x0806 && frame.length >= 42) {
          const oper = ((frame[20] ?? 0) << 8) | (frame[21] ?? 0);
          const targetIp = `${String(frame[38])}.${String(frame[39])}.${String(frame[40])}.${String(frame[41])}`;
          if (oper === 1 && targetIp === "10.0.2.50") {
            const arpReply = new Uint8Array(
              makePacket(createEthEncoderBuf(), {
                eth: { ethertype: 0x0806, src: guestMac, dest: frame.subarray(6, 12) },
                arp: {
                  htype: 1,
                  ptype: 0x0800,
                  oper: 2,
                  sha: guestMac,
                  spa: parseIp("10.0.2.50"),
                  tha: frame.subarray(22, 28),
                  tpa: frame.subarray(28, 32),
                },
              }),
            );
            guestPush?.(arpReply);
          }
          return;
        }
        if (ethertype === ETHERTYPE_IPV4 && frame.length >= 42 && frame[23] === IPV4_PROTO_UDP) {
          const dstIp = `${String(frame[30])}.${String(frame[31])}.${String(frame[32])}.${String(frame[33])}`;
          const dport = ((frame[36] ?? 0) << 8) | (frame[37] ?? 0);
          if (dstIp === "10.0.2.50" && dport === 4444) {
            const udpLen = ((frame[38] ?? 0) << 8) | (frame[39] ?? 0);
            const payload = frame.subarray(42, 42 + udpLen - 8);
            resolveGuestReply?.(new TextDecoder().decode(payload));
          }
        }
      },
    });
    const port = vnet.addPort(
      { readable: guestReadable, writable: guestWritable },
      { mac: "52:54:00:aa:bb:50" },
    );
    try {
      const guestFrame = new Uint8Array(
        makePacket(createEthEncoderBuf(), {
          eth: { ethertype: ETHERTYPE_IPV4, src: guestMac, dest: gwMac },
          ipv4: {
            proto: IPV4_PROTO_UDP,
            src: parseIp("10.0.2.50"),
            dest: parseIp("100.64.2.20"),
          },
          udp: {
            sport: 4444,
            dport: 9000,
            data: new TextEncoder().encode("vm"),
          },
        }),
      );
      const push = guestPush as ((frame: Uint8Array) => void) | null;
      if (!push) throw new Error("guestPush not initialized");
      push(guestFrame);
      expect(await guestReplyPromise).toBe("ok:vm");
    } finally {
      port.detach();
    }

    // Disconnect clears routes and phase.
    await vnet.disconnectTailscale();
    expect(vnet.getTailscaleStatus().phase).toBe("off");
    expect(vnet.getTailscaleStatus().routes).toEqual([]);
  });
});
