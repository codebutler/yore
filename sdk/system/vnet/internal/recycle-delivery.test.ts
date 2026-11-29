import type * as Vnet from "../../vnet.ts";
import { required } from "../../../std/testing/required.ts";
// recycle-delivery.test.ts — does the consent-driven stack RE-CYCLE
// (disable()+enable(), how maybeOfferUplinkOnEgress brings wan0 up) break
// server→guest UDP delivery for a port that stays attached across it?
//
// The live #82 symptom is that a guest's DNS lookup times out AFTER the uplink
// comes up, even though the resolver produced the answer. The uplink is brought
// up by re-cycling the whole lwIP stack while the guest's virtio-net port is
// re-leased onto the new stack. This test drives the REAL vnet service against
// the real tcpip.js stack, keeps ONE guest port attached across a re-cycle, and
// checks a local `.internal` DNS lookup (synchronous handler — isolates DELIVERY from
// the wan forward path) still round-trips afterward.
import { test, expect, beforeAll, afterEach } from "bun:test";
import { encodeQuery, parseFirstA } from "./wan/dns.ts";

let loadedVnet: typeof Vnet | undefined;
beforeAll(async () => {
  loadedVnet = await import("../../vnet.ts");
});

afterEach(async () => {
  try {
    await loadedVnet?.disable({ persist: false });
  } catch {
    /* ignore */
  }
  try {
    const { resetGuestServicesForTests } = await import("./guest-services.ts");
    await resetGuestServicesForTests();
  } catch {
    /* guest-services may be unloadable headless */
  }
});

const hex = (s: string) => {
  const bytes = s.match(/../g);
  if (!bytes) throw new Error("Expected hexadecimal fixture bytes");
  return Uint8Array.from(bytes.map((b) => parseInt(b, 16)));
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const GUEST_MAC = hex("00221538b03d");
const GW_MAC = hex("525400cb0001");
const GUEST_IP = [10, 0, 2, 100];
const GW_IP = [10, 0, 2, 1];
const ARP_REQ = hex(
  "ffffffffffff00221538b03d08060001080006040001" +
    "00221538b03d" +
    "0a000264" +
    "000000000000" +
    "0a000201",
);

function checksum16(bytes: Uint8Array) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 2) sum += (bytes[i] << 8) | (bytes[i + 1] || 0);
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
  return ~sum & 0xffff;
}
function udpFrame(srcPort: number, dstPort: number, payload: Uint8Array) {
  const udp = new Uint8Array(8 + payload.length);
  const uv = new DataView(udp.buffer);
  uv.setUint16(0, srcPort);
  uv.setUint16(2, dstPort);
  uv.setUint16(4, udp.length);
  uv.setUint16(6, 0);
  udp.set(payload, 8);
  const ip = new Uint8Array(20 + udp.length);
  const iv = new DataView(ip.buffer);
  ip[0] = 0x45;
  iv.setUint16(2, ip.length);
  iv.setUint16(6, 0x4000);
  ip[8] = 64;
  ip[9] = 17;
  ip.set(GUEST_IP, 12);
  ip.set(GW_IP, 16);
  iv.setUint16(10, checksum16(ip.subarray(0, 20)));
  ip.set(udp, 20);
  const eth = new Uint8Array(14 + ip.length);
  eth.set(GW_MAC, 0);
  eth.set(GUEST_MAC, 6);
  eth[12] = 0x08;
  eth[13] = 0x00;
  eth.set(ip, 14);
  return eth;
}
function udpPayloadToGuest(frame: Uint8Array) {
  if (frame.length < 42) return null;
  for (let i = 0; i < 6; i++) if (frame[i] !== GUEST_MAC[i]) return null;
  if (frame[12] !== 0x08 || frame[13] !== 0x00) return null;
  const ihl = (frame[14] & 0x0f) * 4;
  if (frame[14 + 9] !== 17) return null;
  for (let i = 0; i < 4; i++) if (frame[14 + 12 + i] !== GW_IP[i]) return null;
  const udpOff = 14 + ihl;
  const dv = new DataView(frame.buffer, frame.byteOffset);
  if (dv.getUint16(udpOff) !== 53) return null;
  const len = dv.getUint16(udpOff + 4);
  return frame.subarray(udpOff + 8, udpOff + len);
}

/** A persistent guest port: a controllable readable (inject) + a collecting writable. */
function makePersistentGuest() {
  let push: ReadableStreamDefaultController<Uint8Array> | undefined;
  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      push = c;
    },
  });
  const got: Uint8Array[] = [];
  const writable = new WritableStream<Uint8Array>({
    write(f) {
      got.push(f);
    },
  });
  return {
    stream: { readable, writable },
    inject: (f: Uint8Array) => {
      required(push, "Guest stream starts synchronously").enqueue(f);
    },
    got,
  };
}

/** Fire an A query for `name` and wait for the answered IP through `got`, or null. */
async function askGuest(
  guest: ReturnType<typeof makePersistentGuest>,
  name: string,
  srcPort: number,
  ms = 3000,
) {
  const before = guest.got.length;
  guest.inject(ARP_REQ);
  await sleep(80);
  guest.inject(udpFrame(srcPort, 53, encodeQuery(name, 0x2222)));
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    for (let i = before; i < guest.got.length; i++) {
      const payload = udpPayloadToGuest(guest.got[i]);
      if (payload) {
        const a = parseFirstA(payload);
        if (a) return a.ip;
      }
    }
    await sleep(50);
  }
  return null;
}

test("a local .internal lookup still reaches the guest after a stack re-cycle", async () => {
  const vnet = required(loadedVnet, "beforeAll loads virtual networking");
  await vnet.enable({ persist: false });
  const guest = makePersistentGuest();
  const port = vnet.addPort(guest.stream, { mac: "00:22:15:38:b0:3d" });

  // Baseline: the default `gateway.internal → 10.0.2.1` record resolves to the guest.
  expect(await askGuest(guest, "gateway.internal", 6001)).toBe("10.0.2.1");

  // The re-cycle: exactly what saveWan / a config change does — disable() then
  // enable() back-to-back with the guest's port re-leased onto a fresh stack.
  // This is the TIGHT timing (no gap, guest idle across it) that used to throw
  // `ReadableStream is locked` in attachPort→lease and half-attach the port; the
  // synchronous reader/writer release in makeSlot must make it survive.
  await vnet.disable({ persist: false });
  await vnet.enable({ persist: false });
  await sleep(50);

  // The SAME port is now re-attached on the fresh stack. Does delivery survive?
  expect(await askGuest(guest, "gateway.internal", 6002)).toBe("10.0.2.1");

  port.detach();
  await vnet.disable({ persist: false });
});
