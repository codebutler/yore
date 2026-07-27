// host-connect.test.ts — coverage for the vnet host-socket seam's wiring that
// needs the heavy singleton module (kept apart from host-socket.test.ts's pure
// leaf coverage of classifyDest + adaptByteStream).
//
// Live gateway round-trip: enable() → hostConnect("10.0.2.1", port) → a
// registerService listener. That path used to hang (lwIP self-connect); it now
// short-circuits via connectLocalService. The off-LAN half — stack.tcp.connect
// out wan0 to a fake Wisp terminator — is in js/vnet/wan/integration.test.ts.

import { test, expect, beforeAll, afterEach } from "bun:test";
import type * as Vnet from "./index.ts";

// The vendored-bundle node-loader dodge (identical to pool-exhaustion.test.ts /
// tap-pool.test.ts): index.ts statically imports vendor/tcpip/tcpip.mjs, which
// picks its Node-vs-browser code path off `process.versions.node`. Under bun
// that's set, so a naked import loads tcpip in NODE mode — and because the
// bundle is a module singleton, that poisons the browser-mode real-stack tests
// (services/tap-pool/wan0) that run later in the same process. Deleting the key
// before the (dynamic, never top-level) import keeps tcpip in browser mode.
let vnet: typeof Vnet;
beforeAll(async () => {
  const desc = Object.getOwnPropertyDescriptor(process.versions, "node");
  delete (process.versions as { node?: string }).node;
  try {
    vnet = await import("./index.ts");
  } finally {
    if (desc) Object.defineProperty(process.versions, "node", desc);
  }
});

afterEach(async () => {
  if (vnet.isEnabled()) await vnet.disable({ persist: false });
});

test("hostConnect rejects when the network is down", async () => {
  // The module starts disabled; the seam must refuse rather than silently
  // no-op (a caller awaiting a dead socket would hang otherwise).
  expect(vnet.isEnabled()).toBe(false);
  await expect(vnet.hostConnect("10.0.2.1", 7788)).rejects.toThrow(/network is down/);
});

async function expectServiceBanner(host: string, port: number, banner: Uint8Array) {
  const sock = await vnet.hostConnect(host, port);
  const got = await new Promise<Uint8Array>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout waiting for service banner")), 5000);
    sock.onData = (b) => {
      clearTimeout(t);
      resolve(b);
    };
    sock.onClose = () => {
      clearTimeout(t);
      reject(new Error("closed before banner"));
    };
  });
  sock.close();
  expect([...got]).toEqual([...banner]);
}

test(
  "hostConnect to the gateway IP reaches a local registerService listener",
  async () => {
    await vnet.enable({ persist: false });
    const port = 17923;
    const banner = new TextEncoder().encode("hello-from-service");
    const handle = vnet.registerService({
      port,
      label: "hostConnect self-connect probe",
      onConnection(conn) {
        const w = conn.writable.getWriter();
        w.write(banner).finally(() => w.releaseLock());
      },
    });
    try {
      // Give the accept loop a tick after registerService's startListener.
      await new Promise((r) => setTimeout(r, 50));
      await expectServiceBanner("10.0.2.1", port, banner);
    } finally {
      handle.unregister();
    }
  },
  { timeout: 30000 },
);

test(
  "hostConnect to 127.0.0.1 / localhost reaches the same local service (loopback→gateway)",
  async () => {
    await vnet.enable({ persist: false });
    const port = 17924;
    const banner = new TextEncoder().encode("hello-via-loopback");
    const handle = vnet.registerService({
      port,
      label: "hostConnect loopback probe",
      onConnection(conn) {
        const w = conn.writable.getWriter();
        w.write(banner).finally(() => w.releaseLock());
      },
    });
    try {
      await new Promise((r) => setTimeout(r, 50));
      await expectServiceBanner("127.0.0.1", port, banner);
      await expectServiceBanner("localhost", port, banner);
    } finally {
      handle.unregister();
    }
  },
  { timeout: 30000 },
);

test(
  "hostConnect resolves irc.buzz.internal via proxy DNS to the gateway listener",
  async () => {
    // Wine winsock hands hostConnect the unresolved name (synthetic → hostForAddr).
    // Proxy-zone labels must short-circuit like a guest DNS A answer, not WAN.
    await vnet.enable({ persist: false });
    const port = 17925;
    const banner = new TextEncoder().encode("hello-via-proxy-dns");
    const { rebuildProxyTable, resetProxyRegistryForTests } = await import("./proxy/index.ts");
    resetProxyRegistryForTests();
    rebuildProxyTable({
      buzz: {
        proxy: {
          identity: "buzz",
          listen: [{ port: 6667, protocol: "irc" }],
          dns: { zone: "buzz.internal" },
          module: async () => ({ async handleConnection() {} }),
        },
      },
    });
    const handle = vnet.registerService({
      port,
      label: "hostConnect proxy-dns probe",
      onConnection(conn) {
        const w = conn.writable.getWriter();
        w.write(banner).finally(() => w.releaseLock());
      },
    });
    try {
      await new Promise((r) => setTimeout(r, 50));
      // Dial the proxy service name but hit our probe port on the gateway.
      await expectServiceBanner("irc.buzz.internal", port, banner);
    } finally {
      handle.unregister();
      resetProxyRegistryForTests();
    }
  },
  { timeout: 30000 },
);
