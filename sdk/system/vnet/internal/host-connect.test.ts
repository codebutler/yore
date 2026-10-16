// host-connect.test.ts — coverage for the vnet host-socket seam's wiring that
// needs the heavy singleton module (kept apart from host-socket.test.ts's pure
// byte-duplex adapter coverage).
//
// Live gateway round-trip: enable() → hostConnect("10.0.2.1", port) → a
// normal lwIP registerService listener. The off-LAN half is covered in
// sdk/system/vnet/internal/wan/integration.test.ts.

import { test, expect, beforeAll, afterEach } from "bun:test";
import type * as Vnet from "../../vnet.ts";
import type * as Services from "./services.ts";

let vnet: typeof Vnet;
let sockets: typeof Vnet & typeof Services;
beforeAll(async () => {
  vnet = await import("../../vnet.ts");
  sockets = { ...(await import("../../vnet.ts")), ...(await import("./services.ts")) };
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

test("hostResolve routes classic OSCAR names to the gateway", async () => {
  await vnet.enable({ persist: false });
  expect(await vnet.hostResolve("login.oscar.aol.com")).toBe("10.0.2.1");
  expect(await vnet.hostResolve("BOS.OSCAR.AOL.COM.")).toBe("10.0.2.1");
});

async function expectServiceBanner(
  host: string,
  port: number,
  banner: Uint8Array,
  scopeIndex?: number,
) {
  const sock = await sockets.hostConnect(host, port, scopeIndex);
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
  "hostConnect selects the LAN L3 interface and rejects the same destination on YoreNet",
  async () => {
    await vnet.enable({ persist: false });
    const scopes = vnet.getHostScopes();
    const lan = scopes.find((scope) => scope.name === "lan");
    const yorenet = scopes.find((scope) => scope.name === "yorenet");
    const gateway6 = vnet.getStatus().gateway6;
    if (!lan || !yorenet || !gateway6) throw new Error("missing L3 scope or gateway IPv6");
    expect(lan.index).not.toBe(yorenet.index);

    const port = 17926;
    const banner = new TextEncoder().encode("hello-scoped-lan");
    const handle = sockets.registerService({
      port,
      label: "scoped hostConnect probe",
      onConnection(conn) {
        const writer = conn.writable.getWriter();
        void writer.write(banner).finally(() => writer.releaseLock());
      },
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const socket = await sockets.hostConnect(gateway6, port, lan.index);
      const got = await new Promise<Uint8Array>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("scoped banner timeout")), 5000);
        socket.onData = (bytes) => {
          clearTimeout(timeout);
          resolve(bytes);
        };
      });
      socket.close();
      expect([...got]).toEqual([...banner]);
      await expect(sockets.hostConnect(gateway6, port, yorenet.index)).rejects.toThrow(
        /no route.*scope/,
      );
      await expect(sockets.hostConnect(gateway6, port, yorenet.index)).rejects.toMatchObject({
        code: "ENODEV",
      });
      await expect(sockets.hostConnect(gateway6, port, 0)).rejects.toMatchObject({
        code: "EINVAL",
      });
      await expect(sockets.hostConnect(gateway6, port, 1.5)).rejects.toMatchObject({
        code: "EINVAL",
      });
      await expect(sockets.hostConnect("127.0.0.1", port, lan.index)).rejects.toThrow(
        /scope requires an IPv6/,
      );
      await expect(sockets.hostConnect("127.0.0.1", port, lan.index)).rejects.toMatchObject({
        code: "EINVAL",
      });
      await expect(sockets.hostConnect("fe80::2", port)).rejects.toMatchObject({
        code: "EINVAL",
        message: expect.stringMatching(/link-local.*requires a scope/),
      });
    } finally {
      handle.unregister();
    }
  },
  { timeout: 30000 },
);

test(
  "scoped hostConnect reaches the bridge link-local address only on LAN",
  async () => {
    await vnet.enable({ persist: false });
    const scopes = vnet.getHostScopes();
    const lan = scopes.find((scope) => scope.name === "lan");
    const yorenet = scopes.find((scope) => scope.name === "yorenet");
    if (!lan || !yorenet) throw new Error("missing L3 scopes");

    // EUI-64 address generated by tcpip.js from the bridge MAC 52:54:00:cb:00:01.
    const linkLocal = "fe80::5054:ff:fecb:1";
    const port = 17927;
    const banner = new TextEncoder().encode("hello-link-local-lan");
    const handle = sockets.registerService({
      port,
      label: "link-local scope probe",
      onConnection(conn) {
        const writer = conn.writable.getWriter();
        void writer.write(banner).finally(() => writer.releaseLock());
      },
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await expectServiceBanner(linkLocal, port, banner, lan.index);
      await expect(sockets.hostConnect(linkLocal, port, yorenet.index)).rejects.toMatchObject({
        code: "ENODEV",
      });
      await expect(sockets.hostConnect(linkLocal, port)).rejects.toMatchObject({
        code: "EINVAL",
      });
    } finally {
      handle.unregister();
    }
  },
  { timeout: 30000 },
);

test("scope indexes are retired when VNet is rebuilt", async () => {
  await vnet.enable({ persist: false });
  const oldLan = vnet.getHostScopes().find((scope) => scope.name === "lan");
  if (!oldLan) throw new Error("missing LAN scope");
  await vnet.disable({ persist: false });
  expect(vnet.getHostScopes()).toEqual([]);
  await vnet.enable({ persist: false });
  const newLan = vnet.getHostScopes().find((scope) => scope.name === "lan");
  const gateway6 = vnet.getStatus().gateway6;
  if (!newLan || !gateway6) throw new Error("missing rebuilt LAN scope");
  expect(newLan.index).not.toBe(oldLan.index);
  await expect(sockets.hostConnect(gateway6, 17926, oldLan.index)).rejects.toThrow(
    /unknown or stale scope/,
  );
  await expect(sockets.hostConnect(gateway6, 17926, oldLan.index)).rejects.toMatchObject({
    code: "ENODEV",
  });
});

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
