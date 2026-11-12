// @ts-nocheck
// Guest↔guest L2 through the REAL vnet service (enable + addPort + the tap
// pool + the address learner), not just the bare tcpip.js bridge. Two
// Basilisk II-shaped guests (b2:… MACs, as its ether_init makes) exchange an
// AppleTalk multicast and an 802.3+SNAP EtherTalk DDP unicast. See
// bridge-switching.test.ts for the frame classes on the bare bridge.
import { test, expect, beforeAll, afterEach } from "bun:test";

let vnet;
beforeAll(async () => {
  vnet = await import("../../vnet.ts");
});
afterEach(async () => {
  try {
    await vnet?.disable?.({ persist: false });
  } catch {}
  try {
    const { resetGuestServicesForTests } = await import("./guest-services.ts");
    await resetGuestServicesForTests();
  } catch {}
});

const hex = (m) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));
const dstOf = (f) => Array.from(f.subarray(0, 6), (b) => b.toString(16).padStart(2, "0")).join(":");

async function waitFor(pred, what, ms = 3000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

function guest() {
  let push;
  const got = [];
  return {
    got,
    send: (f) => push(f),
    to: (mac) => got.filter((f) => dstOf(f) === mac),
    stream: {
      readable: new ReadableStream({
        start(c) {
          push = (f) => c.enqueue(f);
        },
      }),
      writable: new WritableStream({
        write(f) {
          got.push(new Uint8Array(f));
        },
      }),
    },
  };
}
function snap(dst, src, oui, type) {
  const f = new Uint8Array(60);
  f.set(hex(dst), 0);
  f.set(hex(src), 6);
  f[12] = 0;
  f[13] = 46;
  f.set([0xaa, 0xaa, 0x03, ...oui, type >> 8, type & 0xff], 14);
  return f;
}

test("two vnet ports exchange EtherTalk unicast + multicast", async () => {
  await vnet.enable({ persist: false });
  const A = "b2:11:22:33:44:01";
  const B = "b2:11:22:33:44:02";
  const ga = guest();
  const gb = guest();
  const pa = vnet.addPort(ga.stream, { mac: "52:54:00:cb:b2:b0" });
  const pb = vnet.addPort(gb.stream, { mac: "52:54:00:cb:b2:b1" });
  // B announces itself with an AARP probe to the AppleTalk multicast.
  gb.send(snap("09:00:07:ff:ff:ff", B, [0, 0, 0], 0x80f3));
  await waitFor(() => ga.to("09:00:07:ff:ff:ff").length > 0, "the AARP multicast at A");
  ga.send(snap(B, A, [0x08, 0x00, 0x07], 0x809b));
  await waitFor(() => gb.to(B).length > 0, "the DDP unicast at B");
  expect(ga.to("09:00:07:ff:ff:ff").length).toBe(1);
  expect(gb.to(B).length).toBe(1);
  pa.detach();
  pb.detach();
});
