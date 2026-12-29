// Phase 0 transport verification against the real vendored tcpip.js lwIP stack:
// confirms UDP broadcast receive/send (NBNS :137, NetBIOS Datagram/Browser :138),
// host-originated unicast UDP queries (NBSTAT → guest :137), and TCP :445/:139
// service registration across stack re-cycles.

import { beforeAll, describe, expect, test } from "bun:test";
import {
  loadTcpipTestModule,
  type NetworkStack,
  type TcpipTestModule,
} from "../../vnet/internal/tcpip-test.ts";
import {
  attachAll,
  openWayIn,
  detachAll,
  registerService,
  registerUdpService,
  resetServicesForTests,
  setServiceHandler,
  trackOpener,
} from "../../vnet/internal/services.ts";
import { heldAddress } from "../../vnet/internal/own-side.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

const GUEST_MAC = Uint8Array.from([0x00, 0x22, 0x15, 0x38, 0xb0, 0x3d]);
const GW_MAC = Uint8Array.from([0x52, 0x54, 0x00, 0xcb, 0x00, 0x01]);
const BCAST_MAC = Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
const GUEST_IP = [10, 0, 2, 100] as const;
const GW_IP = [10, 0, 2, 1] as const;
const SUBNET_BCAST_IP = [10, 0, 2, 255] as const;
const LIMITED_BCAST_IP = [255, 255, 255, 255] as const;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let createStack: TcpipTestModule["createStack"];
beforeAll(async () => {
  ({ createStack } = await loadTcpipTestModule());
});

function checksum16(bytes: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 2) {
    sum += ((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0);
  }
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
  return ~sum & 0xffff;
}

/** ARP who-has 10.0.2.1 from GUEST_IP so the bridge learns GUEST_MAC ↔ GUEST_IP. */
function arpWhoHasGateway(): Uint8Array {
  const f = new Uint8Array(42);
  f.set(BCAST_MAC, 0);
  f.set(GUEST_MAC, 6);
  f[12] = 0x08;
  f[13] = 0x06; // ARP
  f[15] = 1; // Ethernet
  f[16] = 0x08; // IPv4
  f[18] = 6;
  f[19] = 4;
  f[21] = 1; // request
  f.set(GUEST_MAC, 22);
  f.set(GUEST_IP, 28);
  f.set(GW_IP, 38);
  return f;
}

/** Build an Ethernet+IPv4+UDP frame from the guest tap. */
function guestUdpFrame(opts: {
  dstMac: Uint8Array;
  dstIp: readonly [number, number, number, number];
  srcPort: number;
  dstPort: number;
  payload: Uint8Array;
}): Uint8Array {
  const udp = new Uint8Array(8 + opts.payload.length);
  const uv = new DataView(udp.buffer);
  uv.setUint16(0, opts.srcPort);
  uv.setUint16(2, opts.dstPort);
  uv.setUint16(4, udp.length);
  uv.setUint16(6, 0); // UDP checksum optional in IPv4
  udp.set(opts.payload, 8);

  const ip = new Uint8Array(20 + udp.length);
  const iv = new DataView(ip.buffer);
  ip[0] = 0x45;
  iv.setUint16(2, ip.length);
  iv.setUint16(6, 0x4000);
  ip[8] = 64;
  ip[9] = 17; // UDP
  ip.set(GUEST_IP, 12);
  ip.set(opts.dstIp, 16);
  iv.setUint16(10, checksum16(ip.subarray(0, 20)));
  ip.set(udp, 20);

  const eth = new Uint8Array(14 + ip.length);
  eth.set(opts.dstMac, 0);
  eth.set(GUEST_MAC, 6);
  eth[12] = 0x08;
  eth[13] = 0x00;
  eth.set(ip, 14);
  return eth;
}

interface ParsedUdp {
  dstMac: Uint8Array;
  srcIp: string;
  dstIp: string;
  srcPort: number;
  dstPort: number;
  payload: Uint8Array;
}

function parseUdpFrame(frame: Uint8Array): ParsedUdp | null {
  if (frame.length < 42) return null;
  if (frame[12] !== 0x08 || frame[13] !== 0x00) return null;
  const ihl = ((frame[14] ?? 0) & 0x0f) * 4;
  if (frame[14 + 9] !== 17) return null;
  const udpOff = 14 + ihl;
  if (frame.length < udpOff + 8) return null;
  const dv = new DataView(frame.buffer, frame.byteOffset);
  const srcPort = dv.getUint16(udpOff);
  const dstPort = dv.getUint16(udpOff + 2);
  const len = dv.getUint16(udpOff + 4);
  return {
    dstMac: frame.subarray(0, 6),
    srcIp: `${String(frame[26])}.${String(frame[27])}.${String(frame[28])}.${String(frame[29])}`,
    dstIp: `${String(frame[30])}.${String(frame[31])}.${String(frame[32])}.${String(frame[33])}`,
    srcPort,
    dstPort,
    payload: frame.subarray(udpOff + 8, udpOff + len),
  };
}

function isBroadcastMac(mac: Uint8Array): boolean {
  return mac.length === 6 && mac.every((b) => b === 0xff);
}

async function waitFor<T>(fn: () => T | null | undefined, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = fn();
    if (val !== null && val !== undefined) return val;
    await sleep(25);
  }
  throw new Error("timed out waiting for condition");
}

/** The gateway's own address; a guest has another. */
const held = heldAddress(() => ["10.0.2.1/24"]);

/** A connection the listeners take for a guest's. */
function connectAsGuest(stack: NetworkStack, port: number) {
  const connecting = stack.tcp.connect({ host: "127.0.0.1", port });
  trackOpener(stack, "guest", connecting);
  return connecting;
}

async function makeLanRig() {
  resetServicesForTests();
  const stack = await createStack();
  const tap = await stack.interfaces.createTap({ mac: "52:54:00:cb:02:01" });
  await stack.interfaces.createBridge({
    ports: [tap],
    mac: "52:54:00:cb:00:01",
    ip: "10.0.2.1/24",
  });
  const got: Uint8Array[] = [];
  const writer = tap.writable.getWriter();
  const reader = tap.readable.getReader();
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        got.push(value);
      }
    } catch {
      /* disposed */
    }
  })();

  await writer.write(arpWhoHasGateway());
  await sleep(100);

  // The guest's network card, as the network runs one.
  const card = openWayIn("guest");
  return {
    stack,
    got,
    inject(frame: Uint8Array) {
      card.frame(frame);
      return writer.write(frame);
    },
    async close() {
      card.close();
      detachAll();
      resetServicesForTests();
      await reader.cancel().catch(() => {});
      await writer.close().catch(() => {});
      await stack.dispose().catch(() => {});
    },
  };
}

describe("SMB transport assumptions on real tcpip.js lwIP stack", () => {
  test("UDP :137 receives subnet-directed broadcast (10.0.2.255) and replies unicast", async () => {
    const rig = await makeLanRig();
    try {
      const received: Array<{ host: string; port: number; text: string }> = [];
      const svc = registerUdpService({
        port: 137,
        service: "smb",
        label: "NBNS",
        async onDatagram(d) {
          received.push({ host: d.host, port: d.port, text: dec.decode(d.data) });
          await d.reply(enc.encode("nbns-reply"));
        },
      });
      await attachAll(rig.stack, held);

      await rig.inject(
        guestUdpFrame({
          dstMac: BCAST_MAC,
          dstIp: SUBNET_BCAST_IP,
          srcPort: 137,
          dstPort: 137,
          payload: enc.encode("nbns-query"),
        }),
      );

      await waitFor(() => (received.length > 0 ? received[0] : null));
      expect(received[0]).toEqual({ host: "10.0.2.100", port: 137, text: "nbns-query" });

      const reply = await waitFor(() =>
        rig.got
          .map(parseUdpFrame)
          .find((p) => p && p.srcPort === 137 && p.dstPort === 137 && p.dstIp === "10.0.2.100"),
      );
      expect(dec.decode(reply.payload)).toBe("nbns-reply");
      svc.unregister();
    } finally {
      await rig.close();
    }
  });

  test("UDP :138 receives limited broadcast (255.255.255.255) and subnet broadcast (10.0.2.255)", async () => {
    const rig = await makeLanRig();
    try {
      const received: string[] = [];
      const svc = registerUdpService({
        port: 138,
        service: "smb",
        label: "NetBIOS-DGM",
        onDatagram(d) {
          received.push(dec.decode(d.data));
        },
      });
      await attachAll(rig.stack, held);

      await rig.inject(
        guestUdpFrame({
          dstMac: BCAST_MAC,
          dstIp: LIMITED_BCAST_IP,
          srcPort: 138,
          dstPort: 138,
          payload: enc.encode("browse-limited"),
        }),
      );
      await rig.inject(
        guestUdpFrame({
          dstMac: BCAST_MAC,
          dstIp: SUBNET_BCAST_IP,
          srcPort: 138,
          dstPort: 138,
          payload: enc.encode("browse-subnet"),
        }),
      );

      await waitFor(() => (received.length >= 2 ? received : null));
      expect(received).toEqual(["browse-limited", "browse-subnet"]);
      svc.unregister();
    } finally {
      await rig.close();
    }
  });

  test("host UDP :138 can transmit subnet (10.0.2.255) and limited (255.255.255.255) broadcasts to guest tap", async () => {
    const rig = await makeLanRig();
    try {
      const sock = await rig.stack.udp.open({ port: 138 });
      const w = sock.writable.getWriter();

      await w.write({
        host: "10.0.2.255",
        port: 138,
        data: enc.encode("host-announce-subnet"),
      });
      await w.write({
        host: "255.255.255.255",
        port: 138,
        data: enc.encode("host-announce-limited"),
      });

      const subnetFrame = await waitFor(() =>
        rig.got
          .map(parseUdpFrame)
          .find(
            (p) =>
              p &&
              p.srcPort === 138 &&
              p.dstPort === 138 &&
              dec.decode(p.payload) === "host-announce-subnet",
          ),
      );
      expect(isBroadcastMac(subnetFrame.dstMac)).toBe(true);
      expect(subnetFrame.dstIp).toBe("10.0.2.255");

      const limitedFrame = await waitFor(() =>
        rig.got
          .map(parseUdpFrame)
          .find(
            (p) =>
              p &&
              p.srcPort === 138 &&
              p.dstPort === 138 &&
              dec.decode(p.payload) === "host-announce-limited",
          ),
      );
      expect(isBroadcastMac(limitedFrame.dstMac)).toBe(true);
      expect(limitedFrame.dstIp).toBe("255.255.255.255");

      w.releaseLock();
      await sock.close();
    } finally {
      await rig.close();
    }
  });

  test("host ephemeral UDP socket sends unicast NBSTAT to guest :137 and receives reply", async () => {
    const rig = await makeLanRig();
    try {
      const sock = await rig.stack.udp.open();
      const w = sock.writable.getWriter();
      const r = sock.readable.getReader();

      await w.write({
        host: "10.0.2.100",
        port: 137,
        data: enc.encode("nbstat-req"),
      });

      const outFrame = await waitFor(() =>
        rig.got.map(parseUdpFrame).find((p) => p && p.dstIp === "10.0.2.100" && p.dstPort === 137),
      );
      expect(dec.decode(outFrame.payload)).toBe("nbstat-req");

      await rig.inject(
        guestUdpFrame({
          dstMac: GW_MAC,
          dstIp: GW_IP,
          srcPort: 137,
          dstPort: outFrame.srcPort,
          payload: enc.encode("nbstat-resp"),
        }),
      );

      const reply = await Promise.race([
        r.read(),
        sleep(2000).then(() => {
          throw new Error("timed out waiting for NBSTAT reply");
        }),
      ]);
      expect(reply.done).toBe(false);
      expect(reply.value?.host).toBe("10.0.2.100");
      expect(reply.value?.port).toBe(137);
      expect(dec.decode(reply.value?.data)).toBe("nbstat-resp");

      w.releaseLock();
      r.releaseLock();
      await sock.close();
    } finally {
      await rig.close();
    }
  });

  test("TCP :445 and :139 accept connections and cleanly rebind across stack re-cycles", async () => {
    resetServicesForTests();
    const hits445: string[] = [];
    const hits139: string[] = [];
    const s445 = registerService({
      port: 445,
      service: "smb",
      label: "SMB",
      onConnection(conn) {
        hits445.push("v1");
        void conn.writable
          .getWriter()
          .close()
          .catch(() => {});
      },
    });
    const s139 = registerService({
      port: 139,
      service: "smb",
      label: "NetBIOS-SSN",
      onConnection(conn) {
        hits139.push("v1");
        void conn.writable
          .getWriter()
          .close()
          .catch(() => {});
      },
    });

    const stack1 = await createStack();
    try {
      await attachAll(stack1, held);
      const c1 = await connectAsGuest(stack1, 445);
      const c2 = await connectAsGuest(stack1, 139);
      await waitFor(() => (hits445.length === 1 && hits139.length === 1 ? true : null));
      await c1.close().catch(() => {});
      await c2.close().catch(() => {});
    } finally {
      detachAll();
      await stack1.dispose().catch(() => {});
    }

    // Rebind handlers and bring up a fresh stack (simulating vnet disable → enable).
    setServiceHandler(445, (conn) => {
      hits445.push("v2");
      void conn.writable
        .getWriter()
        .close()
        .catch(() => {});
    });
    setServiceHandler(139, (conn) => {
      hits139.push("v2");
      void conn.writable
        .getWriter()
        .close()
        .catch(() => {});
    });

    const stack2 = await createStack();
    try {
      await attachAll(stack2, held);
      const c3 = await connectAsGuest(stack2, 445);
      const c4 = await connectAsGuest(stack2, 139);
      await waitFor(() => (hits445.length === 2 && hits139.length === 2 ? true : null));
      await c3.close().catch(() => {});
      await c4.close().catch(() => {});
      expect(hits445).toEqual(["v1", "v2"]);
      expect(hits139).toEqual(["v1", "v2"]);
    } finally {
      s445.unregister();
      s139.unregister();
      detachAll();
      resetServicesForTests();
      await stack2.dispose().catch(() => {});
    }
  });
});
