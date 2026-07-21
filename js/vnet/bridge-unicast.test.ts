// @ts-nocheck
// bridge-unicast.test.ts — does the vendored tcpip.js bridge SWITCH a unicast
// frame from one tap port to ANOTHER tap port? This is the exact wan0 path:
// the guest (a pool tap) sends an off-LAN frame to the wan router MAC, and the
// bridge must deliver it to the wan tap (where the slirp terminator lives).
//
// The live #82 trace shows it does NOT: a guest frame addressed to the wan
// router MAC (52:54:00:cb:00:03) is caught by the lwIP DNS server at 10.0.2.1
// instead of reaching the wan tap — no `wan tap rx` line ever fires for it. If
// this test reproduces that (frame written to tap A never appears on tap B),
// the wan uplink's guest-egress path is a bridge-switching gap, not a slirp bug.
import { test, expect, beforeAll } from "bun:test";

const MAC_A = "52:54:00:cb:02:01"; // "guest" tap
const MAC_B = "52:54:00:cb:00:03"; // "wan" tap (== WAN_ROUTER_MAC)
const hexMac = (m) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));

let createStack;
beforeAll(async () => {
  const desc = Object.getOwnPropertyDescriptor(process.versions, "node");
  delete process.versions.node;
  try {
    ({ createStack } = await import("../../vendor/tcpip/tcpip.mjs"));
  } finally {
    if (desc) Object.defineProperty(process.versions, "node", desc);
  }
});

/** Minimal ethernet frame: dst[6] src[6] ethertype[2] + payload. */
function ethFrame(dstMac, srcMac, ethertype, payload = new Uint8Array(46)) {
  const f = new Uint8Array(14 + payload.length);
  f.set(hexMac(dstMac), 0);
  f.set(hexMac(srcMac), 6);
  f[12] = (ethertype >> 8) & 0xff;
  f[13] = ethertype & 0xff;
  f.set(payload, 14);
  return f;
}

/** Wrap a tap: inject frames via write(), collect received frames in `got`. */
function drive(tap) {
  const writer = tap.writable.getWriter();
  const got = [];
  (async () => {
    const reader = tap.readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) got.push(value);
    }
  })();
  return { inject: (f) => writer.write(f), got };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dstMacOf = (f) =>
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
    `broadcast → tap B got ${b.got.length}: ${b.got.map(dstMacOf).join(", ") || "(none)"}`,
  );
  expect(b.got.length).toBeGreaterThan(0); // baseline: taps ARE bridged for broadcast
});

// KNOWN LIMITATION — the root cause of nix-wasm#82's dead guest internet egress.
// The tcpip.js bridge does NOT switch a unicast frame from one tap port to
// another tap port, even after the destination MAC was announced on that port.
// A tap can only reach the bridge's OWN interface (the gateway MAC); frames to
// any other tap's MAC are delivered up to the lwIP stack instead (the DNS server
// then catches guest UDP:53 to a foreign IP; guest TCP is dropped). So the wan0
// design — a slirp terminator on a SEPARATE bridged tap at 10.0.2.2, reached by
// guest unicast — cannot receive guest data frames. The uplink must instead
// terminate guest egress at the lwIP gateway (like the on-LAN DNS forwarder and
// Wine's host-socket seam already do). This test asserts the CURRENT (broken)
// behavior so it's a live record; FLIP the expectation to `true` when the wan
// egress is re-architected to terminate at the gateway.
test("bridge does NOT switch tap→tap unicast (wan-egress root cause)", async () => {
  const { a, b } = await makeBridged();

  // Announce MAC_B on tap B (as the slirp does with its ARP reply for 10.0.2.2).
  await b.inject(ethFrame("52:54:00:cb:00:01", MAC_B, 0x0806)); // src MAC_B
  await sleep(100);

  // tap A (the "guest") sends a unicast frame TO MAC_B — the wan-egress path.
  await a.inject(ethFrame(MAC_B, MAC_A, 0x0800)); // dst MAC_B
  await sleep(200);

  const reachedB = b.got.some((f) => dstMacOf(f) === MAC_B.toLowerCase());
  console.log(`unicast → tap B got ${b.got.length}: ${b.got.map(dstMacOf).join(", ") || "(none)"}`);
  expect(reachedB).toBe(false); // ← the bug: should be true once egress is re-architected
});
