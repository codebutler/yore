// Two Macs on one server, and a newcomer probing one of their addresses —
// headless, the real aftertalk.wasm three times on a simulated segment.
//
// The case a second Mac VM caused on a real LAN: a Mac that boots from the
// same disk state as one already in session AARP-probes that Mac's node
// number before settling elsewhere. The server once took the probe as a new
// binding and sent the first Mac's replies (its NBP lookup answers included)
// to the newcomer's MAC, so the first Mac's Chooser went empty. Here Yore's
// server (its volumes answered by ./volumes.ts) serves two client stations,
// A and B, each in its own session; forged probes for A's address come from
// a MAC no station owns; A's and B's sessions and lookups must still work,
// and nothing addressed to A's node may go to the prober's MAC.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { wasmHost } from "../../../platform/wasm.ts";
import { memoryVfs } from "./memory-vfs.fixture.ts";
import { OP, RecordReader, RecordWriter, type AtRecord } from "./records.ts";
import { createInbox, StationPump } from "./station.ts";
import { VolumeHost, volumeSpecs } from "./volumes.ts";
import { loadAfterTalk } from "./wasm.ts";

interface Station {
  mac: Uint8Array;
  pump: StationPump;
  session: number;
  /** This station's AppleTalk address, learned from its own DDP frames. */
  net: number;
  node: number;
}

const DDP_SNAP = [0x08, 0x00, 0x07, 0x80, 0x9b];
const AARP_SNAP = [0x00, 0x00, 0x00, 0x80, 0xf3];
const MULTICAST = [0x09, 0x00, 0x07, 0xff, 0xff, 0xff];
const PROBER = [0x02, 0x00, 0x00, 0x00, 0x00, 0x09];

const stations: Station[] = [];
/** Every frame sent to the prober's MAC. */
const atProber: Uint8Array[] = [];
const sameMac = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  Array.from({ length: 6 }, (_, i) => a[i] === b[i]).every(Boolean);
const isDdp = (f: Uint8Array) => DDP_SNAP.every((x, i) => f[17 + i] === x);

function route(from: Station | null, frame: Uint8Array): void {
  const dst = frame.subarray(0, 6);
  const multicast = (dst[0]! & 1) === 1;
  if (from && isDdp(frame) && from.node === 0) {
    from.net = (frame[28]! << 8) | frame[29]!;
    from.node = frame[31]!;
  }
  if (sameMac(dst, PROBER)) atProber.push(frame.slice());
  for (const to of stations)
    if (to !== from && (multicast || sameMac(dst, to.mac))) to.pump.receiveFrame(frame.slice());
}

async function station(mac: number[], onVolumeCall?: (call: AtRecord, s: Station) => void) {
  const inbox = createInbox();
  const wasm = await loadAfterTalk(wasmHost(), {
    sendFrame: (f) => inbox.frames.push(f),
    event: (r) => inbox.events.push(r),
    volumeCall: (r) => inbox.volumeCalls.push(r),
    log: () => {},
  });
  const self: Station = { mac: Uint8Array.from(mac), pump: null!, session: 0, net: 0, node: 0 };
  self.pump = new StationPump(wasm, inbox, {
    frame: (f) => route(self, f),
    volumeCall: (call) => onVolumeCall?.(call, self),
  });
  self.pump.open(self.mac, 3);
  stations.push(self);
  return self;
}

const ok = (r: AtRecord, what: string): RecordReader => {
  if (r.status !== 0)
    throw new Error(`${what}: status ${r.status} ${new TextDecoder().decode(r.payload)}`);
  return new RecordReader(r.payload);
};
const clientOp = (s: Station, op: number, payload: Uint8Array = new Uint8Array(0)) =>
  s.pump.request(op, new RecordWriter().u32(s.session).bytes(payload).done());
const str = (s: string) => new RecordWriter().str(s).done();

async function discover(s: Station) {
  const r = ok(
    await s.pump.request(OP.discover, new RecordWriter().u32(1500).str("AFPServer").done()),
    "discover",
  );
  return Array.from({ length: r.u16() }, () => ({
    object: r.str(),
    type: r.str(),
    zone: r.str(),
    net: r.u16(),
    node: r.u8(),
    socket: r.u8(),
  }));
}

async function connect(s: Station) {
  const [server] = await discover(s);
  expect(server?.object).toBe("Yore Test");
  s.session = ok(
    await s.pump.request(
      OP.clientConnect,
      new RecordWriter().u16(server!.net).u8(server!.node).u8(server!.socket).done(),
    ),
    "connect",
  ).u32();
  ok(await clientOp(s, OP.clientLoginGuest), "login");
  ok(await clientOp(s, OP.clientOpenVolume, str("Shared")), "open Shared");
}

async function read(s: Station, path: string): Promise<string> {
  const r = ok(await clientOp(s, OP.clientRead, str(path)), `read ${path}`);
  return new TextDecoder().decode(r.rest());
}

/** An AARP Probe for net.node from the prober's MAC, as a booting Mac sends. */
function probe(net: number, node: number): Uint8Array {
  const proto = [0, net >> 8, net & 0xff, node];
  const aarp = [0x00, 0x01, 0x80, 0x9b, 6, 4, 0x00, 0x03, ...PROBER, ...proto];
  aarp.push(0, 0, 0, 0, 0, 0, ...proto);
  const body = [0xaa, 0xaa, 0x03, ...AARP_SNAP, ...aarp];
  return Uint8Array.from([...MULTICAST, ...PROBER, body.length >> 8, body.length & 0xff, ...body]);
}

let host: VolumeHost;
let a: Station;
let b: Station;

beforeAll(async () => {
  const vfs = memoryVfs({ "/Home/Shared/Read Me.txt": "Hello from Yore.\r" });
  const volumes = volumeSpecs(["/Shared"], (p) => vfs.isWritablePath(p));
  host = new VolumeHost({ vfs, volumes });
  const server = await station([0x02, 0x79, 0x6f, 0x72, 0x65, 0x01], (call, s) => {
    void host.handle(call).then((reply) => s.pump.volumeReply(reply));
  });
  ok(
    await server.pump.request(
      OP.serverStart,
      VolumeHost.encodeVolumes(new RecordWriter().str("Yore Test"), volumes).done(),
    ),
    "serverStart",
  );
  a = await station([0x02, 0x00, 0x00, 0x00, 0x00, 0x0a]);
  b = await station([0x02, 0x00, 0x00, 0x00, 0x00, 0x0b]);
  await connect(a);
  await connect(b);
}, 30_000);

afterAll(async () => {
  await host.close();
  for (const s of stations) s.pump.close();
});

test("two client stations hold sessions to one server at once", async () => {
  expect(a.node).toBeGreaterThan(0);
  expect(b.node).toBeGreaterThan(0);
  expect(`${a.net}.${a.node}`).not.toBe(`${b.net}.${b.node}`);
  const [ra, rb] = await Promise.all([read(a, "Read Me.txt"), read(b, "Read Me.txt")]);
  expect(ra).toBe("Hello from Yore.\r");
  expect(rb).toBe("Hello from Yore.\r");
}, 30_000);

test("a newcomer probing A's node address does not steal A's replies", async () => {
  atProber.length = 0;
  for (let i = 0; i < 10; i++) route(null, probe(a.net, a.node));
  await new Promise((r) => setTimeout(r, 200));
  // A's session and its Chooser-shaped lookup still work, and B's too.
  expect(await read(a, "Read Me.txt")).toBe("Hello from Yore.\r");
  expect((await discover(a)).map((e) => e.object)).toEqual(["Yore Test"]);
  expect(await read(b, "Read Me.txt")).toBe("Hello from Yore.\r");
  // The probes were heard: A defended its address (AARP Responses to the
  // prober), and nothing addressed to A's node went to the prober's MAC.
  const misdelivered = atProber.filter((f) => isDdp(f) && f[30] === a.node);
  expect(misdelivered).toHaveLength(0);
  const isAarp = (f: Uint8Array) => AARP_SNAP.every((x, i) => f[17 + i] === x);
  const defended = atProber.filter((f) => isAarp(f) && f[29] === 2 && f[39] === a.node);
  expect(defended.length).toBeGreaterThan(0);
}, 30_000);
