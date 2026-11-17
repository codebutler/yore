// keyed-prefix-slaac.mjs — plan L10, single-pc half. Boots the real app
// headless, pins a fixed vnet test identity, attaches a fake guest NIC
// (scripts/e2e/fixtures/guest-tcp6.mjs) to the LIVE vnet bridge, and asserts:
//
//   (a) the initial RA burst a guest receives advertises the KEY-DERIVED /64
//       (toLanPrefix of the pinned key) with non-zero lifetimes PLUS the
//       legacy fdcb:0:0:2::/64 with preferred+valid lifetime 0 (wasm patch
//       0008's active deprecation), and an RS is answered with a keyed RA;
//   (b) getStatus().prefix6 / gateway6 / identityAddress match the pure
//       yore6-addr derivations for the pinned key;
//   (c) local delivery end to end: the guest opens a real TCP connection to
//       the pinned identity /128 assigned to the YoreNet TUN and an HTTP GET
//       over that stream gets a response back through lwIP, zero peers online.
//
// Run: node scripts/e2e/keyed-prefix-slaac.mjs [port]   (dev-server.py <port>)

import { chromium } from "playwright";
import { suppressBootWindows } from "./lib/quiet-desktop.mjs";

const PORT = process.argv[2] || "8902";
const TEST_KEY = "a1b2c3d4e5f6789012345678abcdef01fedcba9876543210abcdef0123456789";

let failures = 0;
/** @param {string} name @param {boolean} ok @param {string} [detail] */
const check = (name, ok, detail) => {
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
// Boot windows (Tips / welcome sticky) composite above app windows and eat
// clicks; sweep them continuously instead of once (see lib/quiet-desktop.mjs).
await suppressBootWindows(page);
page.on("pageerror", (e) => {
  console.log("[pageerror]", e.message);
});
await page.goto(`http://localhost:${PORT}/?user=Test&mocknet=1&saver=0&welcome=0`, {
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

// ── Phase 1: pinned identity, fake guest attached BEFORE enable, RA burst ──
const phase1 = await page.evaluate(async (TEST_KEY) => {
  const reg = await import("/sdk/system/apps.ts");
  for (const id of ["tips", "stickies"]) {
    try {
      reg.killApp(id);
      await Promise.resolve();
    } catch {}
  }
  const vnet = await import("/sdk/system/vnet.ts");
  const addr = await import("/sdk/system/vnet/internal/yore6-addr.ts");
  const g = await import("/scripts/e2e/fixtures/guest-tcp6.mjs");

  // Boot-time restore() may still be enabling the stack — let it settle
  // before cycling, or our addPort races the in-flight enable's attach loop.
  for (const end = Date.now() + 10_000; !vnet.isEnabled() && Date.now() < end; ) {
    await new Promise((r) => setTimeout(r, 100));
  }
  vnet.setVnetTestIdentity(TEST_KEY);
  await vnet.disable({ persist: false });

  const expected = addr.toLanPrefix(addr.IDENTITY_YORE, TEST_KEY);
  const prefixText = expected.cidr.replace(/\/64$/, ""); // "fdcb:a2a1:…::"
  const guest = g.makeGuest({ mac: "52:54:00:aa:00:99", addr: `${prefixText}100` });
  vnet.addPort(guest.stream, { mac: "52:54:00:aa:00:99" });
  window.__e2e = { vnet, addr, guest, prefixText };

  await vnet.enable({ persist: false });

  // The initial burst = immediate RA (fired before our slot leased — lost)
  // + 2 burst RAs over ~2s, which land after attachPort. Wait for one that
  // carries BOTH prefix-info options (keyed + legacy lifetime-0).
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (guest.ras.some((r) => r.prefixes.length >= 2)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  // Then a Router Solicitation → steady-state RA (keyed prefix only).
  const rasBeforeRs = guest.ras.length;
  guest.solicitRouters();
  const rsDeadline = Date.now() + 3000;
  while (Date.now() < rsDeadline && guest.ras.length === rasBeforeRs) {
    await new Promise((r) => setTimeout(r, 50));
  }

  const status = vnet.getStatus();
  return {
    expectedCidr: expected.cidr,
    expectedIdentityAddr: addr.toIpv6(addr.IDENTITY_YORE, TEST_KEY),
    ras: guest.ras.map((r) => ({ routerLifetime: r.routerLifetime, prefixes: r.prefixes })),
    rasBeforeRs,
    status: {
      enabled: status.enabled,
      prefix6: status.prefix6,
      gateway6: status.gateway6,
      gateway6Auto: status.gateway6Auto,
      identityAddress: status.identityAddress,
      yore6Bindings: status.yore6.bindings.map((b) => ({ port: b.port, appId: b.appId })),
    },
  };
}, TEST_KEY);

console.log("RAs seen:", JSON.stringify(phase1.ras, null, 1));
console.log("status:", JSON.stringify(phase1.status));

const prefixText = phase1.expectedCidr.replace(/\/64$/, "");
const burstRa = phase1.ras.find((r) => r.prefixes.length >= 2);
check("burst RA carries two Prefix Info options (keyed + legacy)", !!burstRa);
if (burstRa) {
  const keyed = burstRa.prefixes.find((p) => p.prefix === prefixText);
  const legacy = burstRa.prefixes.find((p) => p.prefix === "fdcb:0:0:2::");
  check(
    "keyed /64 advertised with non-zero lifetimes",
    !!keyed && keyed.prefixLen === 64 && keyed.valid > 0 && keyed.preferred > 0,
    keyed
      ? `${keyed.prefix}/64 valid=${String(keyed.valid)} pref=${String(keyed.preferred)}`
      : "missing",
  );
  check(
    "legacy fdcb:0:0:2::/64 deprecated (valid=0, preferred=0)",
    !!legacy && legacy.valid === 0 && legacy.preferred === 0,
    legacy ? `valid=${String(legacy.valid)} pref=${String(legacy.preferred)}` : "missing",
  );
}
const rsRas = phase1.ras.slice(phase1.rasBeforeRs);
check(
  "Router Solicitation answered with a keyed-prefix RA",
  rsRas.some((r) => r.prefixes.some((p) => p.prefix === prefixText && p.valid > 0)),
  `${String(rsRas.length)} RA(s) after RS`,
);
check(
  "getStatus().prefix6 is the key-derived /64",
  phase1.status.prefix6 === phase1.expectedCidr,
  phase1.status.prefix6,
);
check(
  "getStatus().gateway6 is <prefix>::1",
  phase1.status.gateway6 === `${prefixText}1`,
  phase1.status.gateway6,
);
check(
  "getStatus().identityAddress matches toIpv6(yore, key)",
  phase1.status.identityAddress === phase1.expectedIdentityAddr,
  phase1.status.identityAddress,
);
check("gateway6Auto (identity-derived) is on", phase1.status.gateway6Auto);
check(
  "yore6 proxy binding for port 80 exists (sink TUN is up)",
  phase1.status.yore6Bindings.some((b) => b.port === 80),
  JSON.stringify(phase1.status.yore6Bindings),
);

// ── Phase 2: local delivery — guest HTTP GET to the pinned identity /128 ──
// The test identity is the address assigned to the YoreNet TUN. Dial that
// exact local address so this exercises ordinary lwIP local delivery.
const phase2 = await page.evaluate(async (myV6) => {
  const fixture = window.__e2e;
  if (!fixture) throw new Error("Keyed-prefix fixture was not initialized");
  const { guest, vnet } = fixture;

  // Bring the network state machine online (?mocknet=1 short-circuits the
  // probes) so the net-web lobby starts and the SELF loopback answers —
  // no real peers/relays involved, the request loops back in-process.
  const net = await import("/sdk/system/yorenet.ts");
  await net.ensureOnline();
  const nwLobby = await import("/sdk/system/web/internal/lobby.ts");
  for (const end = Date.now() + 15_000; !nwLobby.getActions() && Date.now() < end; ) {
    await new Promise((r) => setTimeout(r, 200));
  }

  // Teach lwIP our MAC (NS with SLLAO), then TCP to [identity]:80.
  guest.solicitGateway(vnet.getStatus().gateway6);
  await new Promise((r) => setTimeout(r, 200));
  const conn = guest.connect({ dst: myV6, dport: 80 });
  const opened = await Promise.race([
    conn.opened.then(() => "open"),
    new Promise((r) =>
      setTimeout(() => {
        r("timeout");
      }, 8000),
    ),
  ]);
  if (opened !== "open") return { myV6, opened, response: "" };
  conn.send(
    new TextEncoder().encode(`GET / HTTP/1.1\r\nHost: [${myV6}]\r\nConnection: close\r\n\r\n`),
  );
  // Wait for the response (FIN via Connection: close, or 6s of quiet).
  await Promise.race([conn.closed, new Promise((r) => setTimeout(r, 6000))]);
  return { myV6, opened, response: conn.text() };
}, phase1.expectedIdentityAddr);

check(
  "guest TCP connect to local identity /128 established",
  phase2.opened === "open",
  phase2.myV6,
);
const statusLine = phase2.response.split("\r\n")[0] || "";
check(
  "HTTP 200 (own site) received over the local lwIP stream",
  /^HTTP\/1\.[01] 200 /.test(statusLine),
  statusLine || "(no bytes)",
);
check("response has a body", phase2.response.includes("\r\n\r\n") && phase2.response.length > 40);
console.log("response head:", phase2.response.slice(0, 300).replace(/\r\n/g, " | "));

await browser.close();
console.log(
  failures
    ? `\n${String(failures)} check(s) FAILED`
    : "\nE2E PASS: keyed-prefix SLAAC + local delivery",
);
process.exit(failures ? 1 : 0);
