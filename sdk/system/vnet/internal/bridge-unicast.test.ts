import { loadTcpipTestModule, type TcpipTestModule, type NetworkStack } from "./tcpip-test.ts";
// bridge-unicast.test.ts — a unicast addressed to a bridge port's OWN hardware
// address is delivered to the CPU (the lwIP gateway), never out that port.
// That is lwIP's bridgeif design (bridgeif_is_local_mac), not a switching bug.
//
// History: #710 found that a slirp on a bridged tap never received guest
// frames, and this test was written to "prove the bridge does not switch
// tap→tap unicast". It proved something narrower: the slirp answered as its
// tap's own address (MAC_B below is both the tap's hwaddr and the address the
// frame is sent to), so the bridge took those frames for itself. Guests
// transmit from their own MACs, and unicast between them IS switched — see
// bridge-switching.test.ts, and bridge-vnet-l2.test.ts for the same through
// vnet. Egress terminating at the gateway (pc#714) stays the right design for
// other reasons (wan/wan.ts).
import { test, expect, beforeAll } from "bun:test";

const MAC_A = "52:54:00:cb:02:01"; // tap A's own hwaddr, also the sender
const MAC_B = "52:54:00:cb:00:03"; // tap B's own hwaddr (== WAN_ROUTER_MAC)
const BCAST = "ff:ff:ff:ff:ff:ff";
const hexMac = (m: string) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));
const dstMacOf = (f: Uint8Array) =>
  Array.from(f.subarray(0, 6), (b) => b.toString(16).padStart(2, "0")).join(":");

let createStack: TcpipTestModule["createStack"];
beforeAll(async () => {
  ({ createStack } = await loadTcpipTestModule());
});

async function waitFor(pred: () => boolean, what: string, ms = 2000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

/** Minimal ethernet frame: dst[6] src[6] ethertype[2] + payload. */
function ethFrame(dstMac: string, srcMac: string, ethertype: number, payload = new Uint8Array(46)) {
  const f = new Uint8Array(14 + payload.length);
  f.set(hexMac(dstMac), 0);
  f.set(hexMac(srcMac), 6);
  f[12] = (ethertype >> 8) & 0xff;
  f[13] = ethertype & 0xff;
  f.set(payload, 14);
  return f;
}

/** Wrap a tap: inject frames via write(), collect received frames in `got`. */
function drive(tap: Awaited<ReturnType<NetworkStack["interfaces"]["createTap"]>>) {
  const writer = tap.writable.getWriter();
  const got: Uint8Array[] = [];
  // The fixture pump runs independently; unhandled failures still fail the test.
  void (async () => {
    const reader = tap.readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      got.push(value);
    }
  })();
  return { inject: (f: Uint8Array) => writer.write(f), got };
}

async function makeBridged() {
  const stack = await createStack();
  const tapA = await stack.interfaces.createTap({ mac: MAC_A });
  const tapB = await stack.interfaces.createTap({ mac: MAC_B });
  await stack.interfaces.createBridge({
    ports: [tapA, tapB],
    mac: "52:54:00:cb:00:01",
    ip: "10.0.2.1/24",
  });
  return { a: drive(tapA), b: drive(tapB) };
}

test("bridge floods a broadcast from tap A to tap B", async () => {
  const { a, b } = await makeBridged();
  await a.inject(ethFrame(BCAST, MAC_A, 0x0806));
  await waitFor(() => b.got.some((f) => dstMacOf(f) === BCAST), "the broadcast at tap B");
});

test("a unicast for a port's OWN hwaddr goes to the CPU, not out the port", async () => {
  const { a, b } = await makeBridged();

  // Announce MAC_B on tap B, as a guest answering as its tap's address would.
  await b.inject(ethFrame("52:54:00:cb:00:01", MAC_B, 0x0806));

  // Tap A sends a unicast to MAC_B, then a broadcast sentinel on the same path:
  // once the sentinel reaches B, the unicast would have too.
  await a.inject(ethFrame(MAC_B, MAC_A, 0x0800));
  await a.inject(ethFrame(BCAST, MAC_A, 0x88b5));
  await waitFor(() => b.got.some((f) => dstMacOf(f) === BCAST), "the sentinel at tap B");

  expect(b.got.some((f) => dstMacOf(f) === MAC_B)).toBe(false);
});
