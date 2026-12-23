import { z } from "zod";
// Two isolated browser contexts, each with a real pc lwIP stack and fake IPv6
// guest. Node relays only unchanged nfs6 packet bytes between the contexts;
// routing, ICMP/UDP/TCP, source checks, and guest policy run in the pages.
//
// Run after `python3 dev-server.py 8902`:
//   node scripts/e2e/keyed-lan-cross-pc.mjs 8902

import { chromium } from "playwright";

const port = process.argv[2] || "8902";
const base = `http://localhost:${port}/?mocknet=1&saver=0&welcome=0`;
let failures = 0;
// A trace of the relay and both transports (drops with their reason, and every
// ICMPv6 echo crossing the relay), printed only when a check fails, so a
// failure says whether a packet was lost, dropped, or merely late.
const T0 = Date.now();
/** @type {string[]} */
const trace = [];
/** @param {string} line */
const note = (line) => trace.push(`[+${String(Date.now() - T0)}ms] ${line}`);
/** @param {readonly number[]} packet */
function describe(packet) {
  // IPv6 next header 58 = ICMPv6; its type is the first payload byte (offset 40).
  if (packet[6] !== 58) return null;
  const type = packet[40];
  if (type === 128) return "echo request";
  if (type === 129) return "echo reply";
  return `icmp6 type ${String(type)}`;
}
/** @param {string} label @param {boolean} ok @param {string} [detail] */
function check(label, ok, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
  note(`check ${ok ? "passed" : "FAILED"}: ${label}`);
}

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

/** @param {string} label @param {string} iid */
async function boot(label, iid) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    console.log(`[${label}]`, error.message);
  });
  page.on("console", (m) => {
    if (m.text().startsWith("[mesh-transport]")) note(`${label} ${m.text()}`);
  });
  await page.goto(`${base}&user=${label}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => navigator.serviceWorker.controller, { timeout: 20_000 });
  // Await real desktop startup: SW control alone does not bind host services.
  await page.evaluate(() => import("/shell/main.ts"));
  await page.waitForFunction(async () => (await import("/sdk/system/vnet.ts")).isEnabled(), {
    timeout: 20_000,
  });
  const info = await page.evaluate(
    async ({ label, iid }) => {
      const vnet = await import("/sdk/system/vnet.ts");
      const addr = await import("/sdk/system/vnet/internal/yore6-addr.ts");
      const identity = await import("/sdk/system/neighbors/identity.ts");
      const fixture = await import("/scripts/e2e/fixtures/guest-tcp6.mjs");
      const me = await identity.getIdentity();
      const prefix = addr.toLanPrefix(addr.IDENTITY_YORE, me.pubkey).cidr.replace(/\/64$/, "");
      const mac = label === "mesh-a" ? "52:54:00:aa:00:0a" : "52:54:00:aa:00:0b";
      const guest = fixture.makeGuest({ mac, addr: `${prefix}${iid}` });
      vnet.addPort(guest.stream, { mac });
      guest.solicitGateway(vnet.getStatus().gateway6);
      await new Promise((resolve) => setTimeout(resolve, 250));
      const reach = await import("/sdk/system/vnet/internal/reach-policy.ts");
      reach.setReachPolicy(mac, null);
      const sockets = {
        // The stack itself: these probes test it, below the program-facing Socket.
        ...(await import("/sdk/system/vnet.ts")),
        ...(await import("/sdk/system/vnet/internal/services.ts")),
      };
      window.__meshPc = { vnet, sockets, addr, guest, reach, pubkey: me.pubkey, mac };
      return {
        pubkey: me.pubkey,
        node: addr.toIpv6(addr.IDENTITY_YORE, me.pubkey),
        gateway: vnet.getStatus().gateway6,
        guest: guest.addr,
        mac,
      };
    },
    { label, iid },
  );
  return { context, page, ...info };
}

const a = await boot("mesh-a", "99");
const b = await boot("mesh-b", "42");
check("contexts have distinct keyed LANs", a.guest.split("::")[0] !== b.guest.split("::")[0]);

// A node owns its identity address locally; no overlay transport is needed to
// reach it. Prove this before replacing the live transport with the relay.
await Promise.all(
  [a, b].map((pc) =>
    pc.page.evaluate(async () => {
      (await import("/sdk/system/neighbors/internal/overlay.ts")).stop();
    }),
  ),
);
const selfPing = await a.page.evaluate(
  (host) => window.__meshPc.vnet.pingEcho(host, { timeoutMs: 1000 }),
  a.node,
);
check(
  "own identity is reachable while overlay transport is stopped",
  !!selfPing,
  JSON.stringify(selfPing),
);

let aToBPackets = 0;
let dropNextATcpSyn = false;
let droppedATcpSyns = 0;
const packetSchema = z.array(z.number().int().min(0).max(255));
await a.page.exposeFunction("__meshRelay", (/** @type {unknown} */ value) => {
  const packet = packetSchema.parse(value);
  // One deliberate loss proves TCP is lwIP TCP, not a reliable stream splice.
  const isTcpSyn = packet[6] === 6 && packet.length > 53 && (packet[53] & 0x02) !== 0;
  if (dropNextATcpSyn && isTcpSyn) {
    dropNextATcpSyn = false;
    droppedATcpSyns++;
    return;
  }
  aToBPackets++;
  const kind = describe(packet);
  if (kind) note(`relay a→b ${kind}`);
  return b.page.evaluate((bytes) => {
    window.__meshInbound(bytes);
  }, packet);
});
await b.page.exposeFunction("__meshRelay", (/** @type {unknown} */ value) => {
  const packet = packetSchema.parse(value);
  const kind = describe(packet);
  if (kind) note(`relay b→a ${kind}`);
  return a.page.evaluate((bytes) => {
    window.__meshInbound(bytes);
  }, packet);
});

/** @param {Awaited<ReturnType<typeof boot>>} pc @param {{pubkey:string}} peer */
async function installTransport(pc, peer) {
  await pc.page.evaluate(
    async (peer) => {
      const live = await import("/sdk/system/neighbors/internal/overlay.ts");
      const { createOverlayTransport } =
        await import("/sdk/system/vnet/internal/overlay/transport.ts");
      const tun = await import("/sdk/system/vnet/internal/yorenet-tun.ts");
      const { formatIp } = await import("/sdk/system/vnet/internal/wan/codecs.ts");
      live.stop();
      const mesh = window.__meshPc;
      if (!mesh) throw new Error("Mesh fixture was not installed");
      const { vnet, sockets, reach, pubkey } = mesh;
      const transport = createOverlayTransport({
        ownPubkey: () => pubkey,
        peers: () => [{ peerId: "peer", pubkey: peer.pubkey }],
        send: (packet) => window.__meshRelay([...packet]),
        inject: tun.injectYoreNetPacket,
        findGuest: (address) => vnet.findGuestPortByIp6(formatIp(address)),
        policy: reach.getReachPolicy,
        openPort: sockets.neighborsMayReach,
        debug: (message, ...details) => {
          console.log("[mesh-transport]", message, ...details.map((d) => JSON.stringify(d)));
        },
      });
      tun.setYoreNetOutbound((packet) => transport.outbound(packet));
      window.__meshInbound = (packet) => {
        transport.inbound(new Uint8Array(packet), "peer");
      };
      window.__meshTransport = transport;
    },
    { pubkey: peer.pubkey },
  );
}

await installTransport(a, b);
await installTransport(b, a);

const unknownBefore = aToBPackets;
const unknownPing = await a.page.evaluate(async () => {
  const mesh = window.__meshPc;
  if (!mesh) throw new Error("Mesh fixture was not installed");
  const { vnet, addr } = mesh;
  const unknown = addr.toIpv6(addr.IDENTITY_YORE, "ff".repeat(32));
  return vnet.pingEcho(unknown, { timeoutMs: 300 });
});
check("unknown overlay identity times out", unknownPing === null);
check(
  "unknown overlay identity is dropped before any relay/default route",
  aToBPackets === unknownBefore,
);

const nodePing = await a.page.evaluate(
  (host) => window.__meshPc.vnet.pingEcho(host, { timeoutMs: 2000 }),
  b.node,
);
check(
  "host ICMPv6 reaches peer identity through raw packets",
  !!nodePing,
  JSON.stringify(nodePing),
);

const gatewayPing = await a.page.evaluate(
  (host) => window.__meshPc.vnet.pingEcho(host, { timeoutMs: 2000 }),
  b.gateway,
);
check("host ICMPv6 reaches peer keyed gateway", !!gatewayPing, JSON.stringify(gatewayPing));

await b.page.evaluate(() => {
  const mesh = window.__meshPc;
  if (!mesh) throw new Error("Mesh fixture was not installed");
  const { sockets } = mesh;
  sockets.registerService({
    port: 18081,
    label: "mesh echo",
    // The site's row is the one that answers neighbors (vnet/internal/reach.ts).
    service: "http",
    onConnection(conn) {
      void (async () => {
        const reader = conn.readable.getReader();
        const writer = conn.writable.getWriter();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          await writer.write(value);
        }
      })();
    },
  });
  sockets.registerUdpService({
    port: 18082,
    label: "mesh UDP echo",
    service: "http",
    onDatagram(datagram) {
      return datagram.reply(datagram.data);
    },
  });
});
await b.page.waitForTimeout(100);

dropNextATcpSyn = true;
const nodeTcp = await a.page.evaluate(async (host) => {
  const socket = await window.__meshPc.sockets.hostConnect(host, 18081, "desktop");
  /** @type {Promise<string>} */
  const reply = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("timeout"));
    }, 5000);
    socket.onData = (bytes) => {
      clearTimeout(timer);
      resolve(new TextDecoder().decode(bytes));
    };
  });
  socket.send(new TextEncoder().encode("node-tcp"));
  return reply;
}, b.node);
check("host TCP reaches peer lwIP listener", nodeTcp === "node-tcp", JSON.stringify(nodeTcp));
check("lwIP retransmits after a dropped overlay TCP SYN", droppedATcpSyns === 1);

const gatewayTcp = await a.page.evaluate(async (host) => {
  const socket = await window.__meshPc.sockets.hostConnect(host, 18081, "desktop");
  /** @type {Promise<string>} */
  const reply = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("timeout"));
    }, 3000);
    socket.onData = (bytes) => {
      clearTimeout(timer);
      resolve(new TextDecoder().decode(bytes));
    };
  });
  socket.send(new TextEncoder().encode("gateway-tcp"));
  const text = await reply;
  socket.close();
  return text;
}, b.gateway);
check("host TCP reaches peer keyed gateway", gatewayTcp === "gateway-tcp", gatewayTcp);

const nodeUdp = await a.page.evaluate(async (host) => {
  const socket = await window.__meshPc.sockets.hostUdpConnect(host, 18082, "desktop");
  /** @type {Promise<string>} */
  const reply = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("timeout"));
    }, 3000);
    socket.onData = (bytes) => {
      clearTimeout(timer);
      resolve(new TextDecoder().decode(bytes));
    };
  });
  socket.send(new TextEncoder().encode("node-udp"));
  const text = await reply;
  socket.close();
  return text;
}, b.node);
check("host UDP reaches peer lwIP listener", nodeUdp === "node-udp", JSON.stringify(nodeUdp));

const gatewayUdp = await a.page.evaluate(async (host) => {
  const socket = await window.__meshPc.sockets.hostUdpConnect(host, 18082, "desktop");
  /** @type {Promise<string>} */
  const reply = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("timeout"));
    }, 3000);
    socket.onData = (bytes) => {
      clearTimeout(timer);
      resolve(new TextDecoder().decode(bytes));
    };
  });
  socket.send(new TextEncoder().encode("gateway-udp"));
  const text = await reply;
  socket.close();
  return text;
}, b.gateway);
check("host UDP reaches peer keyed gateway", gatewayUdp === "gateway-udp", gatewayUdp);

const guestToNode = await a.page.evaluate(async (host) => {
  const conn = window.__meshPc.guest.connect({ dst: host, dport: 18081 });
  await conn.opened;
  conn.send(new TextEncoder().encode("guest-return"));
  const end = Date.now() + 3000;
  while (Date.now() < end && conn.text() !== "guest-return") {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return conn.text();
}, b.node);
check(
  "guest-initiated TCP return works while its reach policy is off",
  guestToNode === "guest-return",
);

const guestNodePing = await a.page.evaluate(
  (host) => window.__meshPc.guest.ping({ dst: host }),
  b.node,
);
check("guest ICMPv6 reaches peer node with return traffic allowed", guestNodePing === true);

const guestUdpToNode = await a.page.evaluate(async (host) => {
  /** @type {Promise<null>} */
  const expired = new Promise((resolve) =>
    setTimeout(() => {
      resolve(null);
    }, 3000),
  );
  const bytes = await Promise.race([
    window.__meshPc.guest.udpEcho({ dst: host, dport: 18082 }),
    expired,
  ]);
  return bytes ? new TextDecoder().decode(bytes) : null;
}, b.node);
check(
  "guest UDP reaches peer node while unsolicited guest reachability is off",
  guestUdpToNode === "udp-echo",
  String(guestUdpToNode),
);

const blocked = await a.page.evaluate(async (host) => {
  const conn = window.__meshPc.guest.connect({ dst: host, dport: 7 });
  return Promise.race([
    conn.opened.then(() => false),
    new Promise((resolve) =>
      setTimeout(() => {
        resolve(true);
      }, 750),
    ),
  ]);
}, b.guest);
check("unsolicited guest TCP is blocked by default", blocked === true);

await b.page.evaluate(() => {
  const mesh = window.__meshPc;
  if (!mesh) throw new Error("Mesh fixture was not installed");
  const { guest, reach, mac } = mesh;
  reach.setReachPolicy(mac, { reachable: true, ports: [7, 9] });
  guest.listen(7);
  guest.listenUdp(9);
});

const guestTcp = await a.page.evaluate(async (host) => {
  const conn = window.__meshPc.guest.connect({ dst: host, dport: 7 });
  await conn.opened;
  conn.send(new TextEncoder().encode("guest-tcp"));
  const end = Date.now() + 3000;
  while (Date.now() < end && conn.text() !== "guest-tcp") {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return conn.text();
}, b.guest);
check("opted-in guest TCP crosses the packet mesh", guestTcp === "guest-tcp");

const guestUdp = await a.page.evaluate(async (host) => {
  /** @type {Promise<null>} */
  const expired = new Promise((resolve) =>
    setTimeout(() => {
      resolve(null);
    }, 3000),
  );
  const bytes = await Promise.race([
    window.__meshPc.guest.udpEcho({ dst: host, dport: 9 }),
    expired,
  ]);
  return bytes ? new TextDecoder().decode(bytes) : null;
}, b.guest);
check("opted-in guest UDP crosses the packet mesh", guestUdp === "udp-echo", String(guestUdp));

const guestPing = await a.page.evaluate(
  (host) => window.__meshPc.vnet.pingEcho(host, { timeoutMs: 2000 }),
  b.guest,
);
check("opted-in guest answers real ICMPv6", !!guestPing, JSON.stringify(guestPing));

await browser.close();
if (failures) console.log(`\ntrace:\n${trace.join("\n")}`);
console.log(
  failures ? `\n${String(failures)} mesh check(s) failed` : "\nE2E PASS: raw IPv6 two-context mesh",
);
process.exit(failures ? 1 : 0);
