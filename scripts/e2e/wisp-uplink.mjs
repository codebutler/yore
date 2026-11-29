#!/usr/bin/env bun
// Manual e2e for the wan0 Wisp uplink — drives the REAL Wisp client against a
// live public demo relay (Mercury by default) and fetches from the real
// internet: a TCP HTTP request and a UDP DNS query. Proves the wisp-client +
// dns codec + a real Wisp v1 server end-to-end.
//
// NOT a CI test: it hits a third-party server (flaky, unavailable offline), and
// CI's HTTP proxy doesn't tunnel WebSocket upgrades. Run it by hand from a host
// with direct egress:
//
//   bun scripts/e2e/wisp-uplink.mjs [--v2] [wss://wisp.mercurywork.shop/]
//
// --v2 requests the Wisp v2 handshake (Mercury is v2-capable): it asserts the
// negotiated version and prints any server MOTD, then runs the same TCP/UDP
// checks. This is the only place the v2 handshake is validated against a REAL
// server (the sandbox can't reach one) — the unit tests cover the framing.
//
// Note: a browser behind an upgrade-blocking proxy (e.g. the CI/agent sandbox)
// can't open the WebSocket — bun's WebSocket connects directly, which is why
// this runs under bun rather than Playwright.

import { WispClient } from "../../sdk/system/vnet/internal/wan/wisp-client.ts";
import { encodeQuery, parseFirstA } from "../../sdk/system/vnet/internal/wan/dns.ts";

const args = process.argv.slice(2);
const wantV2 = args.includes("--v2");
const requireIpv6 = args.includes("--require-ipv6");
const URL = args.find((a) => !a.startsWith("--")) || "wss://wisp.mercurywork.shop/";
/** @param {Uint8Array[]} arr */
const concat = (arr) => {
  const total = arr.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let i = 0;
  for (const a of arr) {
    out.set(a, i);
    i += a.length;
  }
  return out;
};
/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
/** @param {string} name @param {boolean} ok @param {string} [detail] */
const check = (name, ok, detail) => {
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

console.log(`Connecting to ${URL} ${wantV2 ? "(Wisp v2)" : "(Wisp v1)"} …`);
const client = new WispClient({ url: URL, wispVersion: wantV2 ? 2 : 1 });
for (let i = 0; i < 50 && !client.connected; i++) await sleep(100);
check("WebSocket connected to the Wisp relay", client.connected);

if (wantV2) {
  check(
    "negotiated Wisp v2",
    client.protocolVersion === 2,
    `server spoke v${String(client.protocolVersion ?? "?")}`,
  );
  if (client.serverMotd) console.log(`  MOTD: ${client.serverMotd}`);
}

// --- TCP: HTTP/1.0 GET to example.com:80 over a Wisp TCP stream ---
/** @type {Uint8Array[]} */
const tcpChunks = [];
const tcp = client.open("tcp", "example.com", 80);
tcp.onData = (d) => {
  tcpChunks.push(new Uint8Array(d));
};
tcp.send(new TextEncoder().encode("GET / HTTP/1.0\r\nHost: example.com\r\n\r\n"));
await sleep(5000);
const httpText = new TextDecoder().decode(concat(tcpChunks));
check(
  "TCP: real HTTP response received",
  /^HTTP\/1\.[01] \d{3}/.test(httpText),
  httpText.split("\r\n")[0],
);

// --- UDP: DNS A query for example.com to 1.1.1.1:53 over a Wisp UDP stream ---
/** @type {Uint8Array[]} */
const dnsChunks = [];
const udp = client.open("udp", "1.1.1.1", 53);
udp.onData = (d) => {
  dnsChunks.push(new Uint8Array(d));
};
udp.send(encodeQuery("example.com"));
await sleep(3000);
const answer = dnsChunks.length ? parseFirstA(concat(dnsChunks)) : null;
check(
  "UDP: DNS A record resolved",
  !!answer?.ip,
  answer ? `example.com → ${answer.ip}` : "no reply",
);

// --- IPv6: CONNECT to a compressed AAAA literal. Public demo relays today
// refuse with CLOSE 0x42 (unreachable) — our stack formats the host correctly
// (see sdk/system/vnet/internal/wan/integration.test.ts); dual-stack egress is a relay property.
// Pass --require-ipv6 to make a refused dial fail this script.
{
  const dest6 = "2606:4700:4700::1111";
  /** @type {{closed:number|null}} */
  const result = { closed: null };
  const s6 = client.open("tcp", dest6, 443);
  s6.onClose = (r) => {
    result.closed = r;
  };
  await sleep(2500);
  const ok = result.closed === null;
  try {
    s6.close();
  } catch {
    /* ignore */
  }
  const detail = ok ? "stream stayed open" : `CLOSE reason ${String(result.closed)}`;
  if (requireIpv6) {
    check(`TCP IPv6 CONNECT to ${dest6}`, ok, detail);
  } else {
    console.log(
      `${ok ? "✓" : "·"} TCP IPv6 CONNECT to ${dest6} — ${detail}${ok ? "" : " (relay IPv4-only egress; not a pc failure)"}`,
    );
  }
}

client.destroy();
console.log(failures ? `\n${String(failures)} check(s) failed.` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
