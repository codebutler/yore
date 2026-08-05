// keyed-lan-cross-pc.mjs — plan L10, simulated two-pc half.
//
// Two isolated browser CONTEXTS (each its own storage → its own net-fs
// identity, its own live vnet/lwIP stack — the vnet module is one instance
// per page, proven singleton in js/vnet/index.ts, so a second pc MUST be a
// second context). No relays exist in the sandbox, so the Trystero lobby
// cannot carry the guest-connect action between them; instead the two pages'
// REAL guest-connect engines (createGuestConnectEngine, wired exactly like
// js/net-fs/guest-connect.ts's makeLiveEngine — including the real serving
// half, js/vnet/lan-inbound.serveGuestConnect) are glued by a node-relayed
// fake transport. Everything else is live: real keyed-prefix derivation from
// each context's real identity, real addr-learner, real reach-policy store,
// real slirp originator SYN into a guest behind pc B's real lwIP bridge.
//
// Asserts:
//   1. A guest TCP SYN on pc A to a FOREIGN keyed-LAN address is CLAIMED by
//      the live keyed-LAN divert (SYN/ACK — never Wisp/refused), resolves the
//      peer via the seeded prefix cache, reaches the openGuestStream seam,
//      and fails CLOSED (FIN) with no live lobby — the real sink → lan-divert
//      → prefix-cache → net-fs wiring, end to end up to the transport.
//   2. Over the glued engine pair: reach-policy default OFF → ECONNREFUSED.
//   3. A port allowlist not covering the dest port → ECONNREFUSED.
//   4. With the policy enabled for the guest's MAC + port: the open splices
//      through pc B's real originator/bridge into B's guest, and bytes echo
//      back to pc A. (resolveName/full P2P over real relays needs the PR
//      preview deploy — out of sandbox scope.)
//
// Run: node scripts/e2e/keyed-lan-cross-pc.mjs [port]   (dev-server.py <port>)

import { chromium } from "playwright";
import { suppressBootWindows } from "./lib/quiet-desktop.mjs";

const PORT = process.argv[2] || "8902";

let failures = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

const browser = await chromium.launch({ args: ["--no-sandbox"] });

async function bootPc(label, guestIid) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const page = await ctx.newPage();
  // See lib/quiet-desktop.mjs — boot windows eat clicks if they open late.
  await suppressBootWindows(page);
  page.on("pageerror", (e) => console.log(`[${label} pageerror]`, e.message));
  await page.goto(`http://localhost:${PORT}/?user=${label}&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.evaluate(async () => {
    await navigator.serviceWorker.register(new URL("/sw.js", location.href), {
      type: "module",
      updateViaCache: "none",
    });
    await navigator.serviceWorker.ready;
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 20_000 });
  await page.waitForTimeout(1500);

  const info = await page.evaluate(
    async ({ guestIid, label }) => {
      const reg = await import("/js/app-registry.ts");
      for (const id of ["tips", "stickies"]) {
        try {
          await reg.killApp(id);
        } catch {}
      }
      const vnet = await import("/js/vnet/index.ts");
      const addr = await import("/js/vnet/yore6-addr.ts");
      const id = await import("/js/net-fs/identity.ts");
      const g = await import("/scripts/e2e/fixtures/guest-tcp6.mjs");

      // Wait for the boot-time restore() enable to settle (real identity →
      // real keyed prefix), then attach the fake guest to the LIVE stack.
      for (const end = Date.now() + 15_000; !vnet.isEnabled() && Date.now() < end; ) {
        await new Promise((r) => setTimeout(r, 100));
      }
      const me = await id.getIdentity();
      const prefix = addr.toLanPrefix(addr.IDENTITY_NET_FS, me.pubkey);
      const prefixText = prefix.cidr.replace(/\/64$/, "");
      const mac = label === "PcA" ? "52:54:00:aa:00:0a" : "52:54:00:aa:00:0b";
      const guest = g.makeGuest({ mac, addr: `${prefixText}${guestIid}` });
      vnet.addPort(guest.stream, { mac });
      const status = vnet.getStatus();
      // NS the gateway (SLLAO) so lwIP learns the guest MAC AND the passive
      // addr-learner records the guest's global v6 behind this tap.
      guest.solicitGateway(status.gateway6);
      await new Promise((r) => setTimeout(r, 300));
      window.__pc = { vnet, addr, guest, mac, prefixText };
      return {
        pubkey: me.pubkey,
        prefixText,
        gateway6: status.gateway6,
        guestAddr: guest.addr,
        mac,
        learned: vnet.getStatus().ports.map((p) => ({ mac: p.mac, ip6: p.addrs.ip6 })),
      };
    },
    { guestIid, label },
  );
  return { ctx, page, ...info };
}

const A = await bootPc("PcA", "99");
const B = await bootPc("PcB", "42");
console.log(
  "pc A:",
  JSON.stringify({ pubkey: A.pubkey, prefix: A.prefixText, guest: A.guestAddr }),
);
console.log(
  "pc B:",
  JSON.stringify({ pubkey: B.pubkey, prefix: B.prefixText, guest: B.guestAddr }),
);

check("the two pcs derived DISJOINT keyed prefixes", A.prefixText !== B.prefixText);
check(
  "pc B's addr-learner learned its guest's global v6",
  B.learned.some((p) => p.mac === B.mac && p.ip6.includes(B.guestAddr)),
  JSON.stringify(B.learned),
);

// ── Glue the REAL guest-connect engines with a node-relayed transport ──────
// (mirrors makeLiveEngine in js/net-fs/guest-connect.ts; serveConnect on each
// side is the REAL lan-inbound serving half.)
await A.page.exposeFunction("__gcRelay", async (json) => {
  await B.page.evaluate((j) => window.__gcIn(j), json).catch(() => {});
});
await B.page.exposeFunction("__gcRelay", async (json) => {
  await A.page.evaluate((j) => window.__gcIn(j), json).catch(() => {});
});
const mkEngine = async (page, peerPubkey) => {
  await page.evaluate(async (peerPubkey) => {
    const { createGuestConnectEngine } = await import("/js/net-fs/guest-connect-engine.ts");
    const inbound = await import("/js/vnet/lan-inbound.ts");
    window.__engine = createGuestConnectEngine({
      send: (msg) => window.__gcRelay(JSON.stringify(msg)),
      pubkeyOf: (peerId) => (peerId === "peer" ? peerPubkey : null),
      serveConnect: (requester, open) => inbound.serveGuestConnect(requester, open),
      resolveLocalVmName: async () => null,
      openTimeoutMs: 10_000,
    });
    window.__gcIn = (j) => window.__engine.handleMessage(JSON.parse(j), "peer");
  }, peerPubkey);
};
await mkEngine(A.page, B.pubkey);
await mkEngine(B.page, A.pubkey);

const openFromA = (destAddr, destPort) =>
  A.page.evaluate(
    async ({ destAddr, destPort, srcAddr }) => {
      try {
        const duplex = await window.__engine.open("peer", "peer", { destAddr, destPort, srcAddr });
        window.__duplex = duplex;
        return { ok: true };
      } catch (e) {
        return { ok: false, error: String(e && e.message) };
      }
    },
    { destAddr, destPort, srcAddr: A.guestAddr },
  );

// 2. Reach-policy default OFF: no policy entry for B's guest → refused.
const refused = await openFromA(B.guestAddr, 7);
check(
  "cross-pc open is REFUSED with no reach policy (default OFF)",
  !refused.ok && refused.error === "ECONNREFUSED",
  JSON.stringify(refused),
);

// 3. Allowlist that does not cover the port → still refused.
await B.page.evaluate(async (mac) => {
  const rp = await import("/js/vnet/reach-policy.ts");
  rp.setReachPolicy(mac, { reachable: true, ports: [9] });
}, B.mac);
const wrongPort = await openFromA(B.guestAddr, 7);
check(
  "port outside the allowlist is REFUSED",
  !wrongPort.ok && wrongPort.error === "ECONNREFUSED",
  JSON.stringify(wrongPort),
);

// 4. Policy on + port allowed: real originator SYN into B's guest, echo back.
await B.page.evaluate(async (mac) => {
  const rp = await import("/js/vnet/reach-policy.ts");
  rp.setReachPolicy(mac, { reachable: true, ports: [7] });
  window.__pc.guest.listen(7); // mini echo server on the fake guest
}, B.mac);
const opened = await openFromA(B.guestAddr, 7);
check("open succeeds with the policy enabled", opened.ok, JSON.stringify(opened));
if (opened.ok) {
  const echo = await A.page.evaluate(async () => {
    const payload = new TextEncoder().encode("hello-cross-pc-echo");
    const w = window.__duplex.writable.getWriter();
    await w.write(payload);
    const r = window.__duplex.readable.getReader();
    const chunks = [];
    let got = 0;
    const deadline = Date.now() + 10_000;
    while (got < payload.length && Date.now() < deadline) {
      const race = await Promise.race([
        r.read(),
        new Promise((res) => setTimeout(() => res(null), deadline - Date.now())),
      ]);
      if (!race || race.done) break;
      chunks.push(race.value);
      got += race.value.length;
    }
    let all = new Uint8Array(got);
    let o = 0;
    for (const c of chunks) {
      all.set(c, o);
      o += c.length;
    }
    return new TextDecoder().decode(all);
  });
  check(
    "bytes echo A → B-guest → A over the spliced stream",
    echo === "hello-cross-pc-echo",
    JSON.stringify(echo),
  );
  const remote = await B.page.evaluate(() => {
    const conn = [...window.__pc.guest.conns.values()].find((c) => c.role === "server");
    return conn ? { est: conn.est } : null;
  });
  check("pc B's guest saw a real established TCP connection", !!remote && remote.est === true);
}

// 1. Live divert leg on pc A: a real guest SYN to B's guest address goes
// bridge → TUN → sink → tryHandleKeyedLanTcp. Seed A's prefix cache with B's
// full key (the DNS/hello seam); the divert claims the SYN (accept → SYN/ACK),
// verifies the key, then fails CLOSED at openGuestStream (no live lobby in
// the sandbox) → FIN. Full cross-pc splice over real Trystero is a PR-preview
// deploy check.
const divert = await A.page.evaluate(
  async ({ bGuestAddr, bPubkey }) => {
    const { vnet, addr, guest } = window.__pc;
    const cache = await import("/js/vnet/proxy/prefix-cache.ts");
    cache.lanPrefixCache.seed(addr.toLanPrefix(addr.IDENTITY_NET_FS, bPubkey).bytes, bPubkey);
    guest.solicitGateway(vnet.getStatus().gateway6);
    await new Promise((r) => setTimeout(r, 200));
    const conn = guest.connect({ dst: bGuestAddr, dport: 7 });
    const opened = await Promise.race([
      conn.opened.then(() => "open"),
      conn.closed.then((why) => `closed:${why}`),
      new Promise((r) => setTimeout(() => r("timeout"), 8000)),
    ]);
    const ended = await Promise.race([
      conn.closed,
      new Promise((r) => setTimeout(() => r("still-open"), 8000)),
    ]);
    return { opened, ended, events: conn.state.events };
  },
  { bGuestAddr: B.guestAddr, bPubkey: B.pubkey },
);
check(
  "live sink CLAIMS the foreign keyed-LAN SYN (SYN/ACK, not refused/Wisp)",
  divert.opened === "open",
  JSON.stringify(divert),
);
check(
  "divert fails CLOSED at the transport seam (FIN/RST, lobby offline)",
  divert.ended === "fin" || divert.ended === "rst",
  String(divert.ended),
);

await browser.close();
console.log(
  failures
    ? `\n${failures} check(s) FAILED`
    : "\nE2E PASS: keyed-LAN cross-pc (simulated transport)",
);
process.exit(failures ? 1 : 0);
