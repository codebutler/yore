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
    });
  });

  test("forwards authenticated node packets and rejects spoofing/transit", async () => {
    await transport.outbound(udp(bNode, aNode, 1000, 1001));
    expect(sent).toHaveLength(1);
    await transport.outbound(udp(aNode, bNode, 1000, 1001));
    expect(sent).toHaveLength(1);

    transport.inbound(udp(aNode, bNode, 1000, 1001), "a");
    expect(injected).toHaveLength(1);
    transport.inbound(udp(aNode, aGuest, 1000, 1001), "a");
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
    });

    const result = backpressured.outbound(udp(bNode, aNode, 1000, 1001));
    expect(result).toBe(blocked);
    release();
    await result;
  });
});
