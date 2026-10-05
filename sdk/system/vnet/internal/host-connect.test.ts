// host-connect.test.ts — coverage for the vnet host-socket seam's wiring that
// needs the heavy singleton module (kept apart from host-socket.test.ts's pure
// byte-duplex adapter coverage).
//
// Live gateway round-trip: enable() → hostConnect("10.0.2.1", port) → a
// normal lwIP registerService listener. The off-LAN half is covered in
// sdk/system/vnet/internal/wan/integration.test.ts.

import { test, expect, beforeAll, afterEach } from "bun:test";
import type * as Vnet from "../../vnet.ts";
import type * as Sockets from "../../../net/socket.ts";

// The vendored-bundle node-loader dodge (identical to pool-exhaustion.test.ts /
// tap-pool.test.ts): index.ts statically imports vendor/tcpip/tcpip.mjs, which
// picks its Node-vs-browser code path off `process.versions.node`. Under bun
// that's set, so a naked import loads tcpip in NODE mode — and because the
// bundle is a module singleton, that poisons the browser-mode real-stack tests
// (services/tap-pool/wan0) that run later in the same process. Deleting the key
// before the (dynamic, never top-level) import keeps tcpip in browser mode.
let vnet: typeof Vnet;
let sockets: typeof Sockets;
beforeAll(async () => {
  const desc = Object.getOwnPropertyDescriptor(process.versions, "node");
  delete (process.versions as { node?: string }).node;
  try {
    vnet = await import("../../vnet.ts");
    sockets = await import("../../../net/socket.ts");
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
  await expect(sockets.hostConnect("10.0.2.1", 7788)).rejects.toThrow(/network is down/);
});

async function expectServiceBanner(host: string, port: number, banner: Uint8Array) {
  const sock = await sockets.hostConnect(host, port);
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
    const handle = sockets.registerService({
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
  "hostConnect reaches a wildcard local service through real IPv4/IPv6 loopback",
  async () => {
    await vnet.enable({ persist: false });
    const port = 17924;
    const banner = new TextEncoder().encode("hello-via-loopback");
    const handle = sockets.registerService({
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
      await expectServiceBanner("::1", port, banner);
    } finally {
      handle.unregister();
    }
  },
  { timeout: 30000 },
);

test(
  "canceling responses keeps later local TCP connections usable",
  async () => {
    await vnet.enable({ persist: false });
    let accepted = 0;
    const port = 17925;
    const handle = sockets.registerService({
      port,
      label: "canceled response regression",
      onConnection(conn) {
        accepted++;
        const writer = conn.writable.getWriter();
        // Larger than the TCP receive window: the client abandons the response
        // after its first chunk, as a browser does when navigating away.
        void writer
          .write(new Uint8Array(128 * 1024))
          .catch(() => {})
          .finally(() => {
            void writer.close().catch(() => {});
          });
      },
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      for (let i = 0; i < 8; i++) {
        const socket = await sockets.hostConnect("10.0.2.1", port);
        try {
          await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error("response timeout")), 3000);
            socket.onData = () => {
              socket.close();
              clearTimeout(timeout);
              resolve();
            };
          });
        } finally {
          socket.close();
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(accepted).toBe(8);
    } finally {
      handle.unregister();
    }
  },
  { timeout: 30000 },
);
