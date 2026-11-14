import { requiredProperty as requiredFixtureProperty } from "../../../../std/testing/required.ts";
import { test, expect } from "bun:test";
import { UdpConntrack } from "./udp.ts";
import type { WispStream } from "./wisp-client.ts";
import type { UdpDatagram } from "./slirp.ts";

const mac = (s: string) => new Uint8Array(s.split(":").map((x) => parseInt(x, 16)));
const ip = (s: string) => new Uint8Array(s.split(".").map((x) => parseInt(x, 10)));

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

function dg(
  guestPort: number,
  remotePort: number,
  remoteIp = "93.184.216.34",
  data = [1],
): UdpDatagram {
  return {
    guestMac: mac("52:54:00:cb:01:01"),
    guestIp: ip("10.0.2.100"),
    guestPort,
    remoteIp: ip(remoteIp),
    remotePort,
    data: new Uint8Array(data),
  };
}

function harness(idleMs = 30000) {
  let t = 1000;
  let nextId = 1;
  const opened: { host: string; port: number; stream: FakeStream }[] = [];
  const replies: { dg: UdpDatagram; data: Uint8Array }[] = [];
  const ct = new UdpConntrack({
    openUdpStream: (host, port) => {
      const s = new FakeStream(nextId++);
      opened.push({ host, port, stream: s });
      return s;
    },
    deliverReply: (d, data) => replies.push({ dg: d, data }),
    now: () => t,
    idleMs,
  });
  return { ct, opened, replies, advance: (ms: number) => (t += ms) };
}

test("two datagrams on one tuple reuse a single Wisp stream", () => {
  const { ct, opened } = harness();
  ct.handle(dg(40000, 53, "93.184.216.34", [1]));
  ct.handle(dg(40000, 53, "93.184.216.34", [2]));

  expect(opened.length).toBe(1);
  expect(opened[0].host).toBe("93.184.216.34");
  expect(opened[0].port).toBe(53);
  expect(opened[0].stream.sent.map((b) => [...b])).toEqual([[1], [2]]);
});

test("a distinct tuple opens its own stream", () => {
  const { ct, opened } = harness();
  ct.handle(dg(40000, 53));
  ct.handle(dg(40001, 53)); // different guest port → different flow
  ct.handle(dg(40000, 123)); // different remote port → different flow
  expect(opened.length).toBe(3);
  expect(ct.size).toBe(3);
});

test("a stream reply routes back to the originating guest port", () => {
  const { ct, opened, replies } = harness();
  ct.handle(dg(40000, 53));
  requiredFixtureProperty(opened[0].stream, "onData", "Missing test capability: onData").onData(
    new Uint8Array([0x81, 0x80]),
  );

  expect(replies.length).toBe(1);
  expect(replies[0].dg.guestPort).toBe(40000);
  expect(replies[0].dg.remotePort).toBe(53);
  expect([...replies[0].data]).toEqual([0x81, 0x80]);
});

test("idle flows are reaped; active flows survive", () => {
  const { ct, opened, advance } = harness(30000);
  ct.handle(dg(40000, 53)); // lastSeen = 1000
  advance(40000); // now 41000 → cutoff 11000 → flow is idle
  ct.reap();
  expect(ct.size).toBe(0);
  expect(opened[0].stream.closed).toBe(true);

  ct.handle(dg(40001, 53)); // fresh flow at now
  advance(10000); // still within the idle window
  ct.reap();
  expect(ct.size).toBe(1);
});

test("a server-initiated close drops the flow", () => {
  const { ct, opened } = harness();
  ct.handle(dg(40000, 53));
  expect(ct.size).toBe(1);
  requiredFixtureProperty(opened[0].stream, "onClose", "Missing test capability: onClose").onClose(
    0x02,
  );
  expect(ct.size).toBe(0);
});

test("clear() closes every flow", () => {
  const { ct, opened } = harness();
  ct.handle(dg(40000, 53));
  ct.handle(dg(40001, 53));
  ct.clear();
  expect(ct.size).toBe(0);
  expect(opened.every((o) => o.stream.closed)).toBe(true);
});
