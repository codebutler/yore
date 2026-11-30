import { requiredProperty as requiredFixtureProperty } from "../../../../std/testing/required.ts";
import { required as requiredFixture } from "../../../../std/testing/required.ts";
import { required as requireFixture } from "../../../../std/testing/required.ts";
import { test, expect } from "bun:test";
import { enableWan, type WanConfig, type WispClientLike } from "./wan.ts";
import type { WispStream, WispStreamType } from "./wisp-client.ts";
import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  ETHERTYPE_IPV4,
  IPV4_PROTO_TCP,
  IPV4_PROTO_UDP,
  type PacketSpec,
} from "./codecs.ts";

const mac = (s: string) => new Uint8Array(s.split(":").map((x) => parseInt(x, 16)));
const ip = (s: string) => new Uint8Array(s.split(".").map((x) => parseInt(x, 10)));

const VM_MAC = mac("52:54:00:cb:01:01");
const GW_MAC = mac("52:54:00:cb:00:03");
const VM_IP = ip("10.0.2.100");
const DEST_IP = ip("93.184.216.34");

const cfg: WanConfig = { url: "wss://wisp.example/", routerMac: GW_MAC, routerIp: ip("10.0.2.2") };

const enc = createEthEncoderBuf();
// wan0 is an L3 TUN: it carries RAW IP, no ethernet. Build the raw-IP packets
// lwIP would forward by stripping makePacket's 14-byte ethernet header, and read
// the raw-IP replies back by re-wrapping a dummy header so parseEthernet applies.
function rawIp(spec: PacketSpec): Uint8Array {
  return new Uint8Array(makePacket(enc, spec).subarray(14));
}
function asEth(ipPkt: Uint8Array) {
  const f = new Uint8Array(14 + ipPkt.length);
  f[12] = 0x08;
  f[13] = 0x00; // ethertype IPv4
  f.set(ipPkt, 14);
  return parseEthernet(f);
}
function tcpFrame(tcp: Partial<NonNullable<PacketSpec["tcp"]>>, data?: Uint8Array): Uint8Array {
  return rawIp({
    eth: { ethertype: ETHERTYPE_IPV4, src: VM_MAC, dest: GW_MAC },
    ipv4: { proto: IPV4_PROTO_TCP, src: VM_IP, dest: DEST_IP },
    tcp: { sport: 51000, dport: 80, seq: 1000, ackn: 0, winsize: 64240, ...tcp },
    tcp_data: data,
  });
}
function synFrame(): Uint8Array {
  return tcpFrame({ syn: true });
}
function udpFrame(): Uint8Array {
  return rawIp({
    eth: { ethertype: ETHERTYPE_IPV4, src: VM_MAC, dest: GW_MAC },
    ipv4: { proto: IPV4_PROTO_UDP, src: VM_IP, dest: DEST_IP },
    udp: { sport: 40000, dport: 53, data: new Uint8Array([0x12, 0x34]) },
  });
}

class FakeStream implements WispStream {
  readonly streamId: number;
  sent: Uint8Array[] = [];
  closed = false;
  onData: ((data: Uint8Array) => void) | null = null;
  onClose: ((reason: number) => void) | null = null;
  constructor(id: number) {
    this.streamId = id;
  }
  send(data: Uint8Array): void {
    this.sent.push(new Uint8Array(data));
  }
  close(): void {
    this.closed = true;
  }
}

class FakeClient implements WispClientLike {
  opened: { type: WispStreamType; host: string; port: number; stream: FakeStream }[] = [];
  destroyed = false;
  connected = true;
  phase = "ready" as const;
  dialFailed = false;
  open(type: WispStreamType, host: string, port: number): WispStream {
    const stream = new FakeStream(this.opened.length + 1);
    this.opened.push({ type, host, port, stream });
    return stream;
  }
  destroy(): void {
    this.destroyed = true;
  }
}

function fakeTun() {
  const written: Uint8Array[] = [];
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      written.push(new Uint8Array(chunk));
    },
  });
  return {
    tun: { readable, writable },
    written,
    push: (f: Uint8Array) => {
      controller.enqueue(f);
    },
  };
}

const settle = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

const noTimers = {
  setInterval: () => 0 as unknown as ReturnType<typeof setInterval>,
  clearInterval: () => {},
};

test("SYN in → Wisp CONNECT out; server data reaches the guest", async () => {
  const fc = new FakeClient();
  const { tun, written, push } = fakeTun();
  const wan = enableWan(tun, cfg, { createClient: () => fc, ...noTimers });

  push(synFrame());
  await settle();

  // A Wisp TCP CONNECT was opened to the dialed endpoint.
  expect(fc.opened.length).toBe(1);
  expect(fc.opened[0].type).toBe("tcp");
  expect(fc.opened[0].host).toBe("93.184.216.34");
  expect(fc.opened[0].port).toBe(80);

  // A SYN/ACK was written back to the guest.
  const synack = requireFixture(
    written
      .map(asEth)
      .filter((p) => p.tcp)
      .at(-1),
    "wan.test.ts:126: expected written .map(asEth) .filter((p) => p.tcp) .at(-1)",
  );
  expect(synack.tcp?.syn).toBe(true);
  expect(synack.tcp?.ack).toBe(true);

  // Server → guest bytes pump out onto the TUN.
  const body = new TextEncoder().encode("hi there");
  requiredFixtureProperty(fc.opened[0].stream, "onData", "Missing test capability: onData").onData(
    body,
  );
  await settle();
  const seg = requiredFixture(
    written
      .map(asEth)
      .filter((p) => p.tcp && (p.tcp_data?.length ?? 0) > 0)
      .at(-1),
    "Missing test fixture: written\n    .map(asEth)\n    .filter((p) => p.tcp && (p.tcp_data?.length ?? 0) > 0)\n    .at",
  );
  expect([...(seg.tcp_data ?? [])]).toEqual([...body]);

  expect(wan.status().tcpFlows).toBe(1);
  wan.disable();
  expect(fc.destroyed).toBe(true);
});

test.each(["relay close", "idle timeout"] as const)(
  "guest FIN preserves Wisp replies until %s",
  async (end) => {
    const fc = new FakeClient();
    const { tun, written, push } = fakeTun();
    let time = 0;
    const reaper = { run: () => {} };
    const wan = enableWan(tun, cfg, {
      createClient: () => fc,
      now: () => time,
      clearInterval: () => {},
      setInterval: (fn) => {
        reaper.run = fn;
        return 0;
      },
    });
    try {
      push(synFrame());
      await settle();
      const stream = requiredFixture(fc.opened[0], "Expected a Wisp CONNECT").stream;
      const request = new TextEncoder().encode("GET / HTTP/1.0\r\n\r\n");
      const guestNextSeq = 1002 + request.length;
      const fin = tcpFrame({ seq: guestNextSeq - 1, ackn: 1338, ack: true, fin: true });
      if (end === "relay close") {
        push(tcpFrame({ seq: 1001, ackn: 1338, ack: true }, request));
        push(fin);
      } else {
        push(tcpFrame({ seq: 1001, ackn: 1338, ack: true, fin: true }, request));
      }
      await settle();
      expect(stream.sent).toEqual([request]);
      expect(stream.closed).toBe(false);

      push(fin); // Lost FIN ACK: the retransmission must not close the stream.
      await settle();
      expect(asEth(requiredFixture(written.at(-1), "Expected a FIN ACK")).tcp?.ackn).toBe(
        guestNextSeq,
      );
      expect(stream.sent).toEqual([request]);
      expect(stream.closed).toBe(false);

      time = 20000;
      const response = new TextEncoder().encode("HTTP/1.0 200 OK\r\n\r\nHello");
      requiredFixtureProperty(stream, "onData", "Expected a Wisp data handler").onData(response);
      await settle();
      expect(asEth(requiredFixture(written.at(-1), "Expected a guest reply")).tcp_data).toEqual(
        response,
      );
      const nextRelaySeq = 1338 + response.length;
      if (end === "relay close") {
        requiredFixtureProperty(stream, "onClose", "Expected a Wisp close handler").onClose(0x02);
      } else {
        time = 30000;
        reaper.run();
        expect(stream.closed).toBe(false); // Reply data refreshed the idle window.
        time = 50000;
        reaper.run();
        expect(stream.closed).toBe(true);
      }
      push(tcpFrame({ seq: guestNextSeq, ackn: nextRelaySeq, ack: true }));
      await settle();
      expect(asEth(requiredFixture(written.at(-1), "Expected a relay FIN")).tcp?.fin).toBe(true);

      push(tcpFrame({ seq: guestNextSeq, ackn: nextRelaySeq + 1, ack: true }));
      await settle();
      expect(wan.status().tcpFlows).toBe(0);
    } finally {
      wan.disable();
    }
  },
);

test("guest UDP opens a Wisp UDP stream; the reply reaches the guest", async () => {
  const fc = new FakeClient();
  const { tun, written, push } = fakeTun();
  const wan = enableWan(tun, cfg, { createClient: () => fc, ...noTimers });

  push(udpFrame());
  await settle();
  expect(fc.opened[0].type).toBe("udp");
  expect(fc.opened[0].port).toBe(53);
  expect(fc.opened[0].stream.sent.length).toBe(1);

  requiredFixtureProperty(fc.opened[0].stream, "onData", "Missing test capability: onData").onData(
    new Uint8Array([0x81, 0x80]),
  );
  await settle();
  const reply = requireFixture(
    written
      .map(asEth)
      .filter((p) => p.udp)
      .at(-1),
    "wan.test.ts:161: expected written .map(asEth) .filter((p) => p.udp) .at(-1)",
  );
  expect([...(reply.udp?.data ?? [])]).toEqual([0x81, 0x80]);
  expect(reply.udp?.dport).toBe(40000); // back to the guest source port

  wan.disable();
});

// queryUdp/queryTcp were removed from WanHandle: the wan terminator no longer
// exposes host-initiated queries — the DNS forwarder now runs DNS-over-TCP
// THROUGH the stack (sdk/system/vnet.ts dnsQueryOverStack → hostConnect → wan0),
// proven end to end in ./integration.test.ts.

test("disable() is idempotent and reports status down", () => {
  const fc = new FakeClient();
  const { tun } = fakeTun();
  const wan = enableWan(tun, cfg, { createClient: () => fc, ...noTimers });
  wan.disable();
  wan.disable(); // no throw
  expect(wan.status().up).toBe(false);
  expect(fc.destroyed).toBe(true);
});
