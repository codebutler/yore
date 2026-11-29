import { loadTcpipTestModule, type TcpipTestModule, type NetworkStack } from "./tcpip-test.ts";
import { required } from "../../../std/testing/required.ts";
// bridge-switching.test.ts — what the vendored tcpip.js bridge (lwIP bridgeif)
// does with every frame class between guest-facing taps, on the real wasm.
// Built the way vnet builds it: taps carry their OWN hwaddr (52:54:00:cb:02:0N,
// like vnet's pool) and the guests behind them transmit from DIFFERENT MACs
// (as v86 / Basilisk II / QEMU guests do).
//
// Measured for the AfterTalk plan (docs/superpowers/plans/
// 2026-11-12-aftertalk-appletalk-neighbors.md §5): the bridge switches known
// unicast, floods unknown unicast, broadcast and multicast, and never looks at
// the ethertype, so 802.3+SNAP EtherTalk crosses intact. The one exception is
// a unicast for a port's OWN hwaddr, which goes to the CPU by design (case g,
// and bridge-unicast.test.ts).
//
// Negative cases ("did NOT reach C") send a broadcast sentinel from the same
// source afterwards and wait for it at the tap in question: frames on one
// path arrive in order, so once the sentinel is there the frame under test
// would have been too.
import { test, expect, beforeAll } from "bun:test";

const TAP_A = "52:54:00:cb:02:01";
const TAP_B = "52:54:00:cb:02:02";
const TAP_C = "52:54:00:cb:02:03";
const GW = "52:54:00:cb:00:01";
const GUEST_A = "52:54:00:12:34:0a"; // behind tap A
const GUEST_B = "52:54:00:12:34:0b"; // behind tap B
const BCAST = "ff:ff:ff:ff:ff:ff";
const hexMac = (m: string) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));
const macOf = (f: Uint8Array, off: number) =>
  Array.from(f.subarray(off, off + 6), (b) => b.toString(16).padStart(2, "0")).join(":");

let createStack: TcpipTestModule["createStack"];
beforeAll(async () => {
  ({ createStack } = await loadTcpipTestModule());
});

/** Poll until `pred()` holds; fail after `ms`. */
async function waitFor(pred: () => boolean, what: string, ms = 2000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

let sentinelSeq = 0;
function frame(dst: string, src: string, typeOrLen: number, payload?: Uint8Array) {
  const body = payload ?? new Uint8Array(46);
  const f = new Uint8Array(Math.max(60, 14 + body.length));
  f.set(hexMac(dst), 0);
  f.set(hexMac(src), 6);
  f[12] = (typeOrLen >> 8) & 0xff;
  f[13] = typeOrLen & 0xff;
  f.set(body, 14);
  return f;
}

/** 802.3 + LLC AA AA 03 + SNAP (oui[3], type[2]) + a small body. */
function snapFrame(dst: string, src: string, oui: readonly number[], type: number) {
  const body = new Uint8Array(40);
  body.set([0xaa, 0xaa, 0x03, ...oui, (type >> 8) & 0xff, type & 0xff], 0);
  body.fill(0x5a, 8);
  return frame(dst, src, body.length, body); // length field, not an ethertype
}

function drive(tap: Awaited<ReturnType<NetworkStack["interfaces"]["createTap"]>>) {
  const writer = tap.writable.getWriter();
  const got: Uint8Array[] = [];
  // Process-lifetime fixture pump; Bun still fails on an unhandled rejection.
  void (async () => {
    const reader = tap.readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      got.push(value);
    }
  })();
  const port = {
    got,
    inject: (f: Uint8Array) => writer.write(f),
    /** Frames received whose destination is `mac`. */
    to: (mac: string) => got.filter((f) => macOf(f, 0) === mac),
    /** Wait for a frame to `mac` at this tap. */
    expectTo: (mac: string) => waitFor(() => port.to(mac).length > 0, `a frame to ${mac}`),
  };
  return port;
}

/** Broadcast a tagged frame from `src` via `from` and wait for it at every `at`. */
async function sentinel(
  from: ReturnType<typeof drive>,
  src: string,
  ...at: ReturnType<typeof drive>[]
) {
  const tag = ++sentinelSeq;
  const body = new Uint8Array(46);
  body[0] = 0xee;
  body[1] = tag;
  await from.inject(frame(BCAST, src, 0x88b5, body)); // local experimental ethertype
  const seen = (f: Uint8Array) =>
    f[12] === 0x88 && f[13] === 0xb5 && f[14] === 0xee && f[15] === tag;
  for (const p of at) await waitFor(() => p.got.some(seen), `sentinel ${String(tag)}`);
}

async function lan() {
  const stack = await createStack();
  const ta = await stack.interfaces.createTap({ mac: TAP_A });
  const tb = await stack.interfaces.createTap({ mac: TAP_B });
  const tc = await stack.interfaces.createTap({ mac: TAP_C });
  await stack.interfaces.createBridge({ ports: [ta, tb, tc], mac: GW, ip: "10.0.2.1/24" });
  return { a: drive(ta), b: drive(tb), c: drive(tc) };
}

const ipSum = (b: Uint8Array) => {
  let s = 0;
  for (let i = 0; i < b.length; i += 2)
    s += (required(b[i], "checksum byte in bounds") << 8) | (b[i + 1] ?? 0);
  while (s >> 16) s = (s & 0xffff) + (s >> 16);
  return ~s & 0xffff;
};
/** IPv4 ICMP echo request src→dst. */
function icmpEcho(src: number[], dst: number[]) {
  const icmp = new Uint8Array(16);
  icmp[0] = 8;
  icmp[4] = 0x12;
  icmp[7] = 0x01;
  icmp.fill(0x61, 8);
  const c = ipSum(icmp);
  icmp[2] = c >> 8;
  icmp[3] = c & 0xff;
  const ip = new Uint8Array(20 + icmp.length);
  ip.set([0x45, 0, 0, ip.length, 0, 1, 0, 0, 64, 1, 0, 0, ...src, ...dst]);
  const h = ipSum(ip.subarray(0, 20));
  ip[10] = h >> 8;
  ip[11] = h & 0xff;
  ip.set(icmp, 20);
  return ip;
}
/** ARP request who-has tpa tell spa. */
function arpReq(sha: string, spa: number[], tpa: number[]) {
  const zero = [0, 0, 0, 0, 0, 0];
  return Uint8Array.from([0, 1, 8, 0, 6, 4, 0, 1, ...hexMac(sha), ...spa, ...zero, ...tpa]);
}

/** Make the bridge learn GUEST_B behind tap B (as the guest's own ARP would). */
async function learnB({ a, b, c }: Awaited<ReturnType<typeof lan>>) {
  await b.inject(frame(BCAST, GUEST_B, 0x0806));
  await waitFor(() => a.to(BCAST).length > 0 && c.to(BCAST).length > 0, "B's announce");
}

test("(a) known unicast guest A → guest B is switched to tap B only", async () => {
  const l = await lan();
  await learnB(l);
  await l.a.inject(frame(GUEST_B, GUEST_A, 0x0800));
  await l.b.expectTo(GUEST_B);
  await sentinel(l.a, GUEST_A, l.c);
  expect(l.b.to(GUEST_B).length).toBe(1);
  expect(l.c.to(GUEST_B).length).toBe(0); // switched, not flooded
  expect(l.a.to(GUEST_B).length).toBe(0); // never echoed back
});

test("(b) unknown unicast floods to every other tap", async () => {
  const { a, b, c } = await lan();
  const nobody = "52:54:00:99:99:99";
  await a.inject(frame(nobody, GUEST_A, 0x0800));
  await b.expectTo(nobody);
  await c.expectTo(nobody);
  expect(a.to(nobody).length).toBe(0);
});

test("(c) AppleTalk multicast 09:00:07:ff:ff:ff floods", async () => {
  const { a, b, c } = await lan();
  await a.inject(snapFrame("09:00:07:ff:ff:ff", GUEST_A, [0x08, 0x00, 0x07], 0x809b));
  await b.expectTo("09:00:07:ff:ff:ff");
  await c.expectTo("09:00:07:ff:ff:ff");
});

test("(d) 802.3+SNAP EtherTalk DDP and AARP unicast cross, bytes intact", async () => {
  const l = await lan();
  await learnB(l);
  const ddp = snapFrame(GUEST_B, GUEST_A, [0x08, 0x00, 0x07], 0x809b);
  const aarp = snapFrame(GUEST_B, GUEST_A, [0x00, 0x00, 0x00], 0x80f3);
  await l.a.inject(ddp);
  await l.a.inject(aarp);
  await waitFor(() => l.b.to(GUEST_B).length >= 2, "DDP and AARP at tap B");
  const same = (x: Uint8Array, y: Uint8Array) =>
    x.length >= y.length && y.every((v, i) => x[i] === v);
  const [first, second] = l.b.to(GUEST_B);
  expect(same(required(first, "first received frame"), ddp)).toBe(true);
  expect(same(required(second, "second received frame"), aarp)).toBe(true);
});

test("(e) broadcast floods", async () => {
  const { a, b, c } = await lan();
  await a.inject(frame(BCAST, GUEST_A, 0x0806));
  await b.expectTo(BCAST);
  await c.expectTo(BCAST);
});

test("(f) gateway MAC reaches the stack: ARP and ICMP echo answered, not leaked", async () => {
  const { a, b } = await lan();
  await a.inject(frame(BCAST, GUEST_A, 0x0806, arpReq(GUEST_A, [10, 0, 2, 15], [10, 0, 2, 1])));
  const isArpReply = (f: Uint8Array) => f[12] === 0x08 && f[13] === 0x06 && f[21] === 2;
  await waitFor(() => a.got.some(isArpReply), "ARP reply");
  expect(macOf(required(a.got.find(isArpReply), "ARP reply received"), 22)).toBe(GW);
  await a.inject(frame(GW, GUEST_A, 0x0800, icmpEcho([10, 0, 2, 15], [10, 0, 2, 1])));
  // IPv4, ICMP, type 0 (echo reply).
  const isEchoReply = (f: Uint8Array) =>
    f[12] === 0x08 && f[13] === 0x00 && f[23] === 1 && f[34] === 0;
  await waitFor(() => a.got.some(isEchoReply), "ICMP echo reply");
  await sentinel(a, GUEST_A, b);
  expect(b.to(GW).length).toBe(0);
});

test("(g) a unicast for a TAP's own hwaddr goes to the CPU, not the port", async () => {
  const { a, b } = await lan();
  await a.inject(frame(TAP_B, GUEST_A, 0x0800));
  await sentinel(a, GUEST_A, b);
  expect(b.to(TAP_B).length).toBe(0); // bridgeif_is_local_mac
});
