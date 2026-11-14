import { loadTcpipTestModule, type TcpipTestModule, type NetworkStack } from "./tcpip-test.ts";
// bridge-unicast.test.ts — does the vendored tcpip.js bridge SWITCH a unicast
// frame from one tap port to ANOTHER tap port? It does NOT: a tap can reach the
// bridge's own gateway interface but not a sibling tap (proven below). This was
// the #710 root-cause finding for the original wan design (a slirp on a bridged
// tap the guest unicast to), and it stays a documented limitation.
//
// It is NO LONGER on the guest internet-egress path, though (pc#714): egress was
// re-architected to terminate at the lwIP GATEWAY, not a sibling tap. The wan0
// uplink is an L3 TUN (a /0 catch-all default route); the guest's off-LAN frame
// goes to the gateway MAC and lwIP FORWARDS it out the TUN — a tap→CPU→L3 path,
// never tap→tap. The return direction (TUN→bridge→guest tap) is CPU→tap, which
// works (see sdk/system/vnet/internal/wan/integration.test.ts) once the TUN-forward headroom fix
// lands (vendor/tcpip/wasm-patches/0003 — a headroom-less PBUF_REF couldn't
// prepend the Ethernet header on forward). So tap→tap unicast is still broken
// and this assertion stays `false`; nothing on the egress path depends on it.
import { test, expect, beforeAll } from "bun:test";

const MAC_A = "52:54:00:cb:02:01"; // "guest" tap
const MAC_B = "52:54:00:cb:00:03"; // "wan" tap (== WAN_ROUTER_MAC)
const hexMac = (m: string) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));

let createStack: TcpipTestModule["createStack"];
beforeAll(async () => {
  ({ createStack } = await loadTcpipTestModule());
});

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

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const dstMacOf = (f: Uint8Array) =>
  Array.from(f.subarray(0, 6), (b) => b.toString(16).padStart(2, "0")).join(":");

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

test("bridge FLOODS a broadcast from tap A to tap B", async () => {
  const { a, b } = await makeBridged();
  await a.inject(ethFrame("ff:ff:ff:ff:ff:ff", MAC_A, 0x0806)); // broadcast ARP
  await sleep(200);
  console.log(
    `broadcast → tap B got ${String(b.got.length)}: ${b.got.map(dstMacOf).join(", ") || "(none)"}`,
  );
  expect(b.got.length).toBeGreaterThan(0); // baseline: taps ARE bridged for broadcast
});

// KNOWN LIMITATION — the tcpip.js bridge does NOT switch a unicast frame from
// one tap port to another tap port, even after the destination MAC was announced
// on that port. A tap can only reach the bridge's OWN interface (the gateway
// MAC); frames to any other tap's MAC are delivered up to the lwIP stack instead.
// This was #710's root-cause finding for the ORIGINAL wan design (a slirp on a
// bridged tap the guest unicast to). The egress path no longer relies on it —
// pc#714 re-architected egress onto the lwIP gateway (guest → gateway MAC → lwIP
// forwards out an L3 TUN; return is CPU→tap, not tap→tap). So this limitation is
// still real but off the critical path; the assertion stays `false` as a live
// record. (Fixing tap→tap unicast — needed for direct guest↔guest traffic — is a
// separate bridge/FDB change to the vendored wasm, not required for #714.)
test("bridge does NOT switch tap→tap unicast (documented bridge limitation)", async () => {
  const { a, b } = await makeBridged();

  // Announce MAC_B on tap B (as a guest would with its own ARP reply).
  await b.inject(ethFrame("52:54:00:cb:00:01", MAC_B, 0x0806)); // src MAC_B
  await sleep(100);

  // tap A sends a unicast frame TO MAC_B — the tap→tap switching path.
  await a.inject(ethFrame(MAC_B, MAC_A, 0x0800)); // dst MAC_B
  await sleep(200);

  const reachedB = b.got.some((f) => dstMacOf(f) === MAC_B.toLowerCase());
  console.log(
    `unicast → tap B got ${String(b.got.length)}: ${b.got.map(dstMacOf).join(", ") || "(none)"}`,
  );
  expect(reachedB).toBe(false); // still broken; egress no longer depends on it (pc#714)
});
