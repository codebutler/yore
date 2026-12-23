import { beforeEach, describe, expect, test } from "bun:test";
import { parseIpv6Text } from "../wan/codecs.ts";
import { IDENTITY_YORE, toIpv6, toLanPrefix } from "../yore6-addr.ts";
import { makeIpv6Packet } from "./packet.ts";
import { createOverlayTransport } from "./transport.ts";

const A = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const B = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";
const aNode = parseIpv6Text(toIpv6(IDENTITY_YORE, A));
const bNode = parseIpv6Text(toIpv6(IDENTITY_YORE, B));
const aGuest = parseIpv6Text(toLanPrefix(IDENTITY_YORE, A).cidr.replace("::/64", "::2"));
const bGuest = parseIpv6Text(toLanPrefix(IDENTITY_YORE, B).cidr.replace("::/64", "::2"));

const aGateway = parseIpv6Text(toLanPrefix(IDENTITY_YORE, A).cidr.replace("::/64", "::1"));
const bGateway = parseIpv6Text(toLanPrefix(IDENTITY_YORE, B).cidr.replace("::/64", "::1"));
const SYN = 2;
const ACK = 16;

function tcp(src: Uint8Array, dest: Uint8Array, srcPort: number, destPort: number, flags: number) {
  const payload = new Uint8Array(20);
  payload.set([srcPort >> 8, srcPort & 0xff, destPort >> 8, destPort & 0xff]);
  payload[12] = 0x50;
  payload[13] = flags;
  return makeIpv6Packet({ src, dest, nextHeader: 6, payload });
}

function icmp(src: Uint8Array, dest: Uint8Array, type: number) {
  const payload = new Uint8Array(8);
  payload[0] = type;
  return makeIpv6Packet({ src, dest, nextHeader: 58, payload });
}

function udp(src: Uint8Array, dest: Uint8Array, srcPort: number, destPort: number) {
  const payload = new Uint8Array(8);
  payload[0] = srcPort >> 8;
  payload[1] = srcPort & 0xff;
  payload[2] = destPort >> 8;
  payload[3] = destPort & 0xff;
  payload[5] = 8;
  return makeIpv6Packet({ src, dest, nextHeader: 17, payload });
}

describe("overlay packet transport", () => {
  let sent: Uint8Array[];
  let injected: Uint8Array[];
  let reachable: { reachable: boolean; ports: number[] } | null;
  let transport: ReturnType<typeof createOverlayTransport>;
  const openPort = (protocol: string, port: number) => protocol === "udp" && port === 80;

  beforeEach(() => {
    sent = [];
    injected = [];
    reachable = null;
    transport = createOverlayTransport({
      ownPubkey: () => B,
      peers: () => [{ peerId: "a", pubkey: A }],
      send: (packet) => void sent.push(packet),
      inject: (packet) => void injected.push(packet),
      findGuest: (address) =>
        address.every((byte, index) => byte === bGuest[index]) ? { mac: "guest" } : null,
      policy: () => reachable,
      openPort,
    });
  });

  test("forwards authenticated node packets and rejects spoofing/transit", async () => {
    await transport.outbound(udp(bNode, aNode, 1000, 1001));
    expect(sent).toHaveLength(1);
    await transport.outbound(udp(aNode, bNode, 1000, 1001));
    expect(sent).toHaveLength(1);

    transport.inbound(udp(aNode, bNode, 1000, 80), "a");
    expect(injected).toHaveLength(1);
    transport.inbound(udp(aNode, aGuest, 1000, 1001), "a");
    expect(injected).toHaveLength(1);
  });

  test("lets in what an open port gets and what answers this computer", async () => {
    for (const dest of [bNode, bGateway]) {
      injected.length = 0;
      transport.inbound(udp(aNode, dest, 9, 5000), "a");
      transport.inbound(tcp(aNode, dest, 9, 80, SYN), "a");
      expect(injected).toHaveLength(0);
      transport.inbound(udp(aNode, dest, 9, 80), "a");
      expect(injected).toHaveLength(1);

      await transport.outbound(udp(dest, aNode, 5000, 9));
      await transport.outbound(tcp(dest, aNode, 5001, 9, SYN));
      transport.inbound(udp(aNode, dest, 9, 5000), "a");
      transport.inbound(tcp(aNode, dest, 9, 5001, SYN | ACK), "a");
      expect(injected).toHaveLength(3);
      // The same neighbor's other ports, and another protocol, are no answer.
      transport.inbound(udp(aNode, dest, 10, 5000), "a");
      transport.inbound(udp(aNode, dest, 9, 5001), "a");
      expect(injected).toHaveLength(3);
    }
  });

  test("a computer answers a datagram from either of its addresses, and only it", async () => {
    const C = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";
    const cNode = parseIpv6Text(toIpv6(IDENTITY_YORE, C));
    const own = createOverlayTransport({
      ownPubkey: () => B,
      peers: () => [
        { peerId: "a", pubkey: A },
        { peerId: "c", pubkey: C },
      ],
      send: () => {},
      inject: (packet) => void injected.push(packet),
      findGuest: () => ({ mac: "guest" }),
      policy: () => null,
      openPort: () => false,
    });
    for (const from of [bNode, bGateway, bGuest]) {
      for (const [asked, other] of [
        [aNode, aGateway],
        [aGateway, aNode],
      ] as const) {
        own.clear();
        injected.length = 0;
        own.inbound(udp(other, from, 9, 5000), "a");
        expect(injected).toHaveLength(0);

        await own.outbound(udp(from, asked, 5000, 9));
        // Neither a guest of its, nor anyone else, nor another port.
        own.inbound(udp(aGuest, from, 9, 5000), "a");
        own.inbound(udp(cNode, from, 9, 5000), "c");
        own.inbound(udp(other, from, 9, 5000), "c");
        own.inbound(udp(other, from, 10, 5000), "a");
        own.inbound(udp(other, from, 9, 5001), "a");
        expect(injected).toHaveLength(0);
        own.inbound(udp(other, from, 9, 5000), "a");
        own.inbound(udp(asked, from, 9, 5000), "a");
        expect(injected).toHaveLength(2);

        // A connection has the one address it was opened to.
        await own.outbound(tcp(from, asked, 5001, 9, SYN));
        own.inbound(tcp(other, from, 9, 5001, SYN | ACK), "a");
        expect(injected).toHaveLength(2);
        own.inbound(tcp(asked, from, 9, 5001, SYN | ACK), "a");
        expect(injected).toHaveLength(3);
      }

      // Asked is a guest: nothing else there answers for it.
      own.clear();
      injected.length = 0;
      await own.outbound(udp(from, aGuest, 5000, 9));
      own.inbound(udp(aNode, from, 9, 5000), "a");
      own.inbound(udp(aGateway, from, 9, 5000), "a");
      expect(injected).toHaveLength(0);
      own.inbound(udp(aGuest, from, 9, 5000), "a");
      expect(injected).toHaveLength(1);
    }
  });

  test("what an open port sends opens nothing", async () => {
    let open = true;
    const own = createOverlayTransport({
      ownPubkey: () => B,
      peers: () => [{ peerId: "a", pubkey: A }],
      send: () => {},
      inject: (packet) => void injected.push(packet),
      findGuest: () => null,
      policy: () => null,
      openPort: () => open,
    });
    await own.outbound(udp(bNode, aNode, 80, 1000));
    open = false;
    own.inbound(udp(aNode, bNode, 1000, 80), "a");
    expect(injected).toHaveLength(0);
  });

  test("pings are answered; other control messages stay out", () => {
    transport.inbound(icmp(aNode, bNode, 128), "a");
    expect(injected).toHaveLength(1);
    for (const type of [1, 2, 129, 134, 136, 137]) transport.inbound(icmp(aNode, bNode, type), "a");
    // A header before the ports, or a fragment, hides them.
    for (const nextHeader of [0, 43, 44, 60])
      transport.inbound(
        makeIpv6Packet({ src: aNode, dest: bNode, nextHeader, payload: new Uint8Array(24) }),
        "a",
      );
    expect(injected).toHaveLength(1);
  });

  test("no packet from outside passes for this computer or a guest of its own", () => {
    // A key of the neighbor's that shares this computer's network prefix.
    const twin = `${B.slice(0, 10)}${"0".repeat(54)}`;
    const own = createOverlayTransport({
      ownPubkey: () => B,
      peers: () => [{ peerId: "twin", pubkey: twin }],
      send: () => {},
      inject: (packet) => void injected.push(packet),
      findGuest: () => ({ mac: "guest" }),
      policy: () => ({ reachable: true, ports: [] }),
      openPort: () => true,
    });
    own.inbound(udp(parseIpv6Text(toIpv6(IDENTITY_YORE, twin)), bNode, 1, 80), "twin");
    expect(injected).toHaveLength(1);
    own.inbound(udp(bGuest, bNode, 1, 80), "twin");
    own.inbound(udp(bGateway, bNode, 1, 80), "twin");
    expect(injected).toHaveLength(1);
  });

  test("applies guest policy and permits tracked return traffic", async () => {
    const unsolicited = udp(aGuest, bGuest, 4000, 7);
    transport.inbound(unsolicited, "a");
    expect(injected).toHaveLength(0);
    reachable = { reachable: true, ports: [7] };
    transport.inbound(unsolicited, "a");
    expect(injected).toHaveLength(1);

    reachable = null;
    await transport.outbound(udp(bGuest, aGuest, 5000, 9));
    transport.inbound(udp(aGuest, bGuest, 9, 5000), "a");
    expect(injected).toHaveLength(2);
  });

  test("propagates send backpressure to the TUN reader", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const backpressured = createOverlayTransport({
      ownPubkey: () => B,
      peers: () => [{ peerId: "a", pubkey: A }],
      send: () => blocked,
      inject: () => {},
      findGuest: () => null,
      policy: () => null,
      openPort,
    });

    const result = backpressured.outbound(udp(bNode, aNode, 1000, 1001));
    expect(result).toBe(blocked);
    release();
    await result;
  });
});
