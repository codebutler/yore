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
function synFrame(): Uint8Array {
  return rawIp({
    eth: { ethertype: ETHERTYPE_IPV4, src: VM_MAC, dest: GW_MAC },
    ipv4: { proto: IPV4_PROTO_TCP, src: VM_IP, dest: DEST_IP },
    tcp: { sport: 51000, dport: 80, seq: 1000, ackn: 0, winsize: 64240, syn: true },
  });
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
  return { tun: { readable, writable }, written, push: (f: Uint8Array) => controller.enqueue(f) };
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
  const synack = written
    .map(asEth)
    .filter((p) => p.tcp)
    .at(-1)!;
  expect(synack.tcp?.syn).toBe(true);
  expect(synack.tcp?.ack).toBe(true);

  // Server → guest bytes pump out onto the TUN.
  const body = new TextEncoder().encode("hi there");
  fc.opened[0].stream.onData!(body);
  await settle();
  const seg = written
    .map(asEth)
    .filter((p) => p.tcp && (p.tcp_data?.length ?? 0) > 0)
    .at(-1)!;
  expect([...(seg.tcp_data ?? [])]).toEqual([...body]);

  expect(wan.status().tcpFlows).toBe(1);
  wan.disable();
  expect(fc.destroyed).toBe(true);
});

test("guest UDP opens a Wisp UDP stream; the reply reaches the guest", async () => {
  const fc = new FakeClient();
  const { tun, written, push } = fakeTun();
  const wan = enableWan(tun, cfg, { createClient: () => fc, ...noTimers });

  push(udpFrame());
  await settle();
  expect(fc.opened[0].type).toBe("udp");
  expect(fc.opened[0].port).toBe(53);
  expect(fc.opened[0].stream.sent.length).toBe(1);

  fc.opened[0].stream.onData!(new Uint8Array([0x81, 0x80]));
  await settle();
  const reply = written
    .map(asEth)
    .filter((p) => p.udp)
    .at(-1)!;
  expect([...(reply.udp?.data ?? [])]).toEqual([0x81, 0x80]);
  expect(reply.udp?.dport).toBe(40000); // back to the guest source port

  wan.disable();
});

test("queryUdp resolves on the first reply", async () => {
  const fc = new FakeClient();
  const { tun } = fakeTun();
  const wan = enableWan(tun, cfg, { createClient: () => fc, ...noTimers });

  const p = wan.queryUdp("1.1.1.1", 53, new Uint8Array([1, 2, 3]));
  const q = fc.opened.at(-1)!;
  expect(q.type).toBe("udp");
  expect(q.host).toBe("1.1.1.1");
  expect(q.port).toBe(53);
  expect([...q.stream.sent[0]]).toEqual([1, 2, 3]);

  q.stream.onData!(new Uint8Array([9, 9]));
  const answer = await p;
  expect([...(answer ?? [])]).toEqual([9, 9]);
  expect(q.stream.closed).toBe(true); // one-shot: stream closed after the reply

  wan.disable();
});

test("queryTcp frames DNS-over-TCP and unwraps the length-prefixed reply", async () => {
  const fc = new FakeClient();
  const { tun } = fakeTun();
  const wan = enableWan(tun, cfg, { createClient: () => fc, ...noTimers });

  const query = new Uint8Array([0xaa, 0xbb, 0xcc]);
  const p = wan.queryTcp("1.1.1.1", 53, query);
  const q = fc.opened.at(-1)!;
  expect(q.type).toBe("tcp");
  expect(q.port).toBe(53);
  // The query is sent with a 2-byte big-endian length prefix.
  expect([...q.stream.sent[0]]).toEqual([0x00, 0x03, 0xaa, 0xbb, 0xcc]);

  // Reply arrives length-prefixed, split across two DATA frames.
  const answer = [0x12, 0x34, 0x81, 0x80];
  q.stream.onData!(new Uint8Array([0x00, answer.length, answer[0]])); // len + first byte
  q.stream.onData!(new Uint8Array(answer.slice(1))); // the rest
  const got = await p;
  expect([...(got ?? [])]).toEqual(answer); // prefix stripped

  wan.disable();
});

test("disable() is idempotent and reports status down", () => {
  const fc = new FakeClient();
  const { tun } = fakeTun();
  const wan = enableWan(tun, cfg, { createClient: () => fc, ...noTimers });
  wan.disable();
  wan.disable(); // no throw
  expect(wan.status().up).toBe(false);
  expect(fc.destroyed).toBe(true);
});
