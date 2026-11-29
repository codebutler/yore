import { fixturePromise } from "../../../std/testing/promise.ts";
import { required } from "../../../std/testing/required.ts";
import { loadTcpipTestModule, type TcpipTestModule, type NetworkStack } from "./tcpip-test.ts";
// dns-no-hijack.test.ts — the vnet DNS server must answer ONLY queries a guest
// addresses to the gateway itself (10.0.2.1), and must NEVER catch a query a
// guest sends to a foreign resolver (e.g. `nslookup … 1.1.1.1`) and answer it
// from 10.0.2.1. That's DNS hijacking; the fix binds the server to the gateway
// IP (sdk/system/vnet.ts `dns.serve({ host: gw, … })`). Proven against the REAL
// vendored tcpip.js stack: a query to 10.0.2.1 is answered from 10.0.2.1; a
// query to 1.1.1.1 is not answered by the gateway at all.
import { test, expect, beforeAll } from "bun:test";
import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  ETHERTYPE_IPV4,
  ETHERTYPE_ARP,
  IPV4_PROTO_UDP,
} from "./wan/codecs.ts";
import { encodeQuery } from "./wan/dns.ts";

let tcpip: TcpipTestModule;
beforeAll(async () => {
  tcpip = await loadTcpipTestModule();
});

const enc = createEthEncoderBuf();
const hexMac = (m: string) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));
const ip = (s: string) => Uint8Array.from(s.split(".").map((b) => parseInt(b, 10)));
const d4 = (a: Uint8Array) => `${String(a[0])}.${String(a[1])}.${String(a[2])}.${String(a[3])}`;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const GW_MAC = "52:54:00:cb:00:01";
const GUEST_MAC = "52:54:00:cb:02:01";
const GUEST_IP = "10.0.2.100";

/** A guest NIC that answers ARP for its own IP and collects UDP frames. */
function guestNic(tap: Awaited<ReturnType<NetworkStack["interfaces"]["createTap"]>>) {
  const w = tap.writable.getWriter();
  const got: ReturnType<typeof parseEthernet>[] = [];
  // The fixture pump runs independently; unhandled failures still fail the test.
  void (async () => {
    const r = tap.readable.getReader();
    for (;;) {
      const { value, done } = await r.read();
      if (done) break;
      const p = parseEthernet(value);
      if (p.arp && p.arp.oper === 1 && d4(p.arp.tpa) === GUEST_IP) {
        await w.write(
          makePacket(enc, {
            eth: {
              ethertype: ETHERTYPE_ARP,
              src: hexMac(GUEST_MAC),
              dest: required(p.eth, "ARP frame has an Ethernet header").src,
            },
            arp: {
              htype: 1,
              ptype: ETHERTYPE_IPV4,
              oper: 2,
              sha: hexMac(GUEST_MAC),
              spa: ip(GUEST_IP),
              tha: p.arp.sha,
              tpa: p.arp.spa,
            },
          }),
        );
      } else if (p.udp) {
        got.push(p);
      }
    }
  })();
  return { w, got };
}

async function query(dstIp: string) {
  const stack = await tcpip.createStack();
  const guestTap = await stack.interfaces.createTap({ mac: GUEST_MAC });
  await stack.interfaces.createBridge({ ports: [guestTap], mac: GW_MAC, ip: "10.0.2.1/24" });

  // The vnet DNS server, bound to the gateway IP (the fix under test). A local
  // record so no uplink is needed to answer a legitimate gateway query.
  const dns = await tcpip.createDns(stack.udp);
  await dns.serve({
    host: "10.0.2.1",
    request: ({ name, type }) =>
      fixturePromise(() =>
        type === "A" && name.toLowerCase() === "host.cb"
          ? { type: "A", ip: "10.0.2.55", ttl: 60 }
          : undefined,
      ),
  });

  const g = guestNic(guestTap);
  await sleep(50);
  await g.w.write(
    makePacket(enc, {
      eth: { ethertype: ETHERTYPE_IPV4, src: hexMac(GUEST_MAC), dest: hexMac(GW_MAC) },
      ipv4: { proto: IPV4_PROTO_UDP, src: ip(GUEST_IP), dest: ip(dstIp) },
      udp: { sport: 40000, dport: 53, data: encodeQuery("host.cb") },
    }),
  );
  await sleep(200);
  return g.got.find((p) => p.udp && p.udp.sport === 53) ?? null;
}

test("answers a query addressed TO the gateway (10.0.2.1), from 10.0.2.1", async () => {
  const reply = await query("10.0.2.1");
  expect(reply).toBeTruthy();
  expect(
    d4(required(required(reply, "Gateway DNS reply is present").ipv4, "DNS reply is IPv4").src),
  ).toBe("10.0.2.1"); // matching source — a resolver accepts it
}, 10000);

test("does NOT hijack a query addressed to a foreign resolver (1.1.1.1)", async () => {
  // No uplink is configured, so the foreign query has no route and simply gets
  // no answer — crucially, the gateway does NOT forge a reply from 10.0.2.1.
  const reply = await query("1.1.1.1");
  expect(reply).toBe(null);
}, 10000);
