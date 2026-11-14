import { loadTcpipTestModule, type TcpipTestModule, type DnsRequest } from "../tcpip-test.ts";
// dns-delivery.test.ts — DECISIVE repro for nix-wasm#82's last hop: does the
// vnet lwIP DNS server actually DELIVER a response back to a tap-connected
// guest when the request handler is ASYNC (as the wan-forward path is — it
// awaits a Wisp round-trip before returning the answer)?
//
// The live symptom: the guest's `nslookup google.com` times out even though
// the `[vnet-wan]` trace shows the resolver produced the right answer
// (`dns answer google.com → 142.251.218.238`). So the break is DOWNSTREAM of
// the handler return: tcpip.js DNS server → guest tap. This test reproduces
// that hop over the REAL vendored stack with a tap+bridge+DNS server, injecting
// a raw DNS-over-UDP query frame and watching for the reply frame — no Wisp
// relay, so it runs headless in CI.
//
// Two handler shapes, same query:
//   • SYNC handler (like a local `.internal` record)  → control: reply MUST arrive.
//   • ASYNC handler (like the wan forward path)  → the suspect: does it arrive?
import { test, expect, describe, beforeAll } from "bun:test";
import { encodeQuery, parseFirstA } from "./dns.ts";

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

// ARP who-has 10.0.2.1 from the guest (teaches the bridge the guest MAC so the
// DNS reply can be framed back to it — same frame the tap-pool test uses).
const ARP_REQ = hex(
  "ffffffffffff00221538b03d08060001080006040001" +
    "00221538b03d" +
    "0a000264" +
    "000000000000" +
    "0a000201",
);

let createStack: TcpipTestModule["createStack"], createDns: TcpipTestModule["createDns"];
beforeAll(async () => {
  ({ createStack, createDns } = await loadTcpipTestModule());
});

/** One's-complement checksum over a byte range (IPv4 header). */
function checksum16(bytes: Uint8Array) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 2) {
    sum += (bytes[i] << 8) | (bytes[i + 1] || 0);
  }
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
  return ~sum & 0xffff;
}

/** Build an Ethernet+IPv4+UDP frame carrying `payload` from guest → gateway. */
function udpFrame(srcPort: number, dstPort: number, payload: Uint8Array) {
  const udp = new Uint8Array(8 + payload.length);
  const uv = new DataView(udp.buffer);
  uv.setUint16(0, srcPort);
  uv.setUint16(2, dstPort);
  uv.setUint16(4, udp.length);
  uv.setUint16(6, 0); // UDP checksum 0 = disabled (legal for IPv4)
  udp.set(payload, 8);

  const ip = new Uint8Array(20 + udp.length);
  const iv = new DataView(ip.buffer);
  ip[0] = 0x45; // ver 4, ihl 5
  iv.setUint16(2, ip.length); // total length
  iv.setUint16(4, 0); // id
  iv.setUint16(6, 0x4000); // don't fragment
  ip[8] = 64; // ttl
  ip[9] = 17; // proto UDP
  ip.set(GUEST_IP, 12);
  ip.set(GW_IP, 16);
  iv.setUint16(10, checksum16(ip.subarray(0, 20)));
  ip.set(udp, 20);

  const eth = new Uint8Array(14 + ip.length);
  eth.set(GW_MAC, 0);
  eth.set(GUEST_MAC, 6);
  eth[12] = 0x08;
  eth[13] = 0x00; // IPv4
  eth.set(ip, 14);
  return eth;
}

/** Extract a UDP payload from a reply frame addressed to the guest, or null. */
function udpPayloadToGuest(frame: Uint8Array, wantSrcPort?: number) {
  if (frame.length < 42) return null;
  // dst mac == guest, ethertype IPv4, proto UDP, src IP == gateway
  for (let i = 0; i < 6; i++) if (frame[i] !== GUEST_MAC[i]) return null;
  if (frame[12] !== 0x08 || frame[13] !== 0x00) return null;
  const ihl = (frame[14] & 0x0f) * 4;
  if (frame[14 + 9] !== 17) return null;
  for (let i = 0; i < 4; i++) if (frame[14 + 12 + i] !== GW_IP[i]) return null;
  const udpOff = 14 + ihl;
  const dv = new DataView(frame.buffer, frame.byteOffset);
  const srcPort = dv.getUint16(udpOff);
  if (wantSrcPort != null && srcPort !== wantSrcPort) return null;
  const len = dv.getUint16(udpOff + 4);
  return frame.subarray(udpOff + 8, udpOff + len);
}

/** Gateway rig with a DNS server driven by `request`, plus a live tap for the guest. */
async function makeDnsRig(request: DnsRequest) {
  const stack = await createStack();
  const tap = await stack.interfaces.createTap({ mac: "52:54:00:cb:02:01" });
  await stack.interfaces.createBridge({
    ports: [tap],
    mac: "52:54:00:cb:00:01",
    ip: "10.0.2.1/24",
  });
  const dns = await createDns(stack.udp);
  await dns.serve({ request });

  // Guest side of the tap: inject frames, collect replies.
  const got: Uint8Array[] = [];
  const writer = tap.writable.getWriter();
  // The fixture pump runs independently; unhandled failures still fail the test.
  void (async () => {
    const reader = tap.readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      got.push(value);
    }
  })();
  const inject = (f: Uint8Array) => writer.write(f);
  return { stack, inject, got };
}

/** Inject an A query for `name` and wait up to `ms` for the reply IP, or null. */
async function askGuest(
  rig: Awaited<ReturnType<typeof makeDnsRig>>,
  name: string,
  srcPort = 5000,
  ms = 3000,
) {
  await rig.inject(ARP_REQ);
  await sleep(120);
  await rig.inject(udpFrame(srcPort, 53, encodeQuery(name, 0x1234)));
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    for (const f of rig.got) {
      const payload = udpPayloadToGuest(f, 53);
      if (payload) {
        const a = parseFirstA(payload);
        if (a) return a.ip;
      }
    }
    await sleep(50);
  }
  return null;
}

describe("vnet DNS server → tap delivery (nix-wasm#82 last hop)", () => {
  test("SYNC handler reply reaches the guest tap (control)", async () => {
    const rig = await makeDnsRig(({ name, type }) => {
      if (type !== "A") return undefined;
      if (name.toLowerCase() === "sync.cb") return { type: "A", ip: "10.0.2.55", ttl: 300 };
      return undefined;
    });
    expect(await askGuest(rig, "sync.cb", 5001)).toBe("10.0.2.55");
  });

  test("ASYNC handler reply reaches the guest tap (the wan-forward shape)", async () => {
    const rig = await makeDnsRig(async ({ name, type }) => {
      if (type !== "A") return undefined;
      if (name.toLowerCase() === "google.com") {
        // Mimic the Wisp DNS-over-TCP round-trip latency before returning.
        await sleep(200);
        return { type: "A", ip: "142.251.218.238", ttl: 60 };
      }
      return undefined;
    });
    expect(await askGuest(rig, "google.com", 5002)).toBe("142.251.218.238");
  });
});
