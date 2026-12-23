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
import { IDENTITY_YORE, toIpv6 } from "./yore6-addr.ts";
import { readHttpRequest, writeHttpResponse } from "../../web/internal/proxy-http.ts";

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
  {
    expect(sockets.hostConnect("10.0.2.1", 7788, "program")).rejects.toThrow(/network is down/);
    await Promise.resolve();
  }
});

test("hostResolve routes classic OSCAR names to the gateway", async () => {
  await vnet.enable({ persist: false });
  expect(await vnet.hostResolve("login.oscar.aol.com")).toBe("10.0.2.1");
  expect(await vnet.hostResolve("BOS.OSCAR.AOL.COM.")).toBe("10.0.2.1");
});

test(
  "connections the other end closes do not use the stack up",
  async () => {
    await vnet.enable({ persist: false });
    const port = 17942;
    const handle = sockets.registerService({
      port,
      service: "program",
      label: "closes first",
      onConnection(conn) {
        const writer = conn.writable.getWriter();
        void writer.write(new Uint8Array([1])).then(() => writer.close());
      },
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      // As a web page's connections: nobody closes this end of them.
      for (let i = 0; i < 200; i++) {
        const socket = await vnet.hostConnect("10.0.2.1", port, "program");
        await new Promise<void>((resolve) => {
          socket.onClose = () => {
            resolve();
          };
        });
      }
    } finally {
      handle.unregister();
    }
  },
  { timeout: 15_000 },
);

test(
  "hostConnect promptly refuses an unbound gateway port and leaves services reachable",
  async () => {
    await vnet.enable({ persist: false });
    const { gateway, gateway6 } = vnet.getStatus();
    if (!gateway || !gateway6) throw new Error("missing gateway addresses");
    for (const address of [gateway, gateway6, "127.0.0.1", "::1"]) {
      {
        expect(vnet.hostConnect(address, 17940, "program")).rejects.toMatchObject({
          code: "ECONNREFUSED",
        });
        await Promise.resolve();
      }
    }
    const port = 17941;
    const banner = new TextEncoder().encode("after-refusal");
    const handle = sockets.registerService({
      port,
      service: "program",
      label: "after-refusal probe",
      onConnection(conn) {
        const writer = conn.writable.getWriter();
        void writer.write(banner).finally(() => {
          writer.releaseLock();
        });
      },
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await expectServiceBanner(gateway, port, banner);
    } finally {
      handle.unregister();
    }
  },
  { timeout: 5000 },
);

async function expectServiceBanner(
  host: string,
  port: number,
  banner: Uint8Array,
  scopeIndex?: number,
) {
  const sock = await sockets.hostConnect(host, port, "program", scopeIndex);
  const got = await new Promise<Uint8Array>((resolve, reject) => {
    const t = setTimeout(() => {
      reject(new Error("timeout waiting for service banner"));
    }, 5000);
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
    const writes: Promise<void>[] = [];
    const handle = sockets.registerService({
      port,
      service: "program",
      label: "hostConnect self-connect probe",
      onConnection(conn) {
        const w = conn.writable.getWriter();
        writes.push(
          w.write(banner).finally(() => {
            w.releaseLock();
          }),
        );
      },
    });
    try {
      // Give the accept loop a tick after registerService's startListener.
      await new Promise((r) => setTimeout(r, 50));
      await expectServiceBanner("10.0.2.1", port, banner);
      await Promise.all(writes);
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
      service: "program",
      label: "scoped hostConnect probe",
      onConnection(conn) {
        const writer = conn.writable.getWriter();
        void writer.write(banner).finally(() => {
          writer.releaseLock();
        });
      },
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const socket = await sockets.hostConnect(gateway6, port, "program", lan.index);
      const got = await new Promise<Uint8Array>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error("scoped banner timeout"));
        }, 5000);
        socket.onData = (bytes) => {
          clearTimeout(timeout);
          resolve(bytes);
        };
      });
      socket.close();
      expect([...got]).toEqual([...banner]);
      {
        expect(sockets.hostConnect(gateway6, port, "program", yorenet.index)).rejects.toThrow(
          /no route.*scope/,
        );
        await Promise.resolve();
      }
      {
        expect(sockets.hostConnect(gateway6, port, "program", yorenet.index)).rejects.toMatchObject(
          {
            code: "ENODEV",
          },
        );
        await Promise.resolve();
      }
      {
        expect(sockets.hostConnect(gateway6, port, "program", 0)).rejects.toMatchObject({
          code: "EINVAL",
        });
        await Promise.resolve();
      }
      {
        expect(sockets.hostConnect(gateway6, port, "program", 1.5)).rejects.toMatchObject({
          code: "EINVAL",
        });
        await Promise.resolve();
      }
      {
        expect(sockets.hostConnect("127.0.0.1", port, "program", lan.index)).rejects.toThrow(
          /scope requires an IPv6/,
        );
        await Promise.resolve();
      }
      {
        expect(sockets.hostConnect("127.0.0.1", port, "program", lan.index)).rejects.toMatchObject({
          code: "EINVAL",
        });
        await Promise.resolve();
      }
      const linkLocalError = await sockets.hostConnect("fe80::2", port, "program").then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(linkLocalError).toMatchObject({ code: "EINVAL" });
      if (!(linkLocalError instanceof Error)) throw new Error("Expected an Error rejection");
      expect(linkLocalError.message).toMatch(/link-local.*requires a scope/);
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
      service: "program",
      label: "link-local scope probe",
      onConnection(conn) {
        const writer = conn.writable.getWriter();
        void writer.write(banner).finally(() => {
          writer.releaseLock();
        });
      },
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await expectServiceBanner(linkLocal, port, banner, lan.index);
      {
        expect(
          sockets.hostConnect(linkLocal, port, "program", yorenet.index),
        ).rejects.toMatchObject({
          code: "ENODEV",
        });
        await Promise.resolve();
      }
      {
        expect(sockets.hostConnect(linkLocal, port, "program")).rejects.toMatchObject({
          code: "EINVAL",
        });
        await Promise.resolve();
      }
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
  {
    expect(sockets.hostConnect(gateway6, 17926, "program", oldLan.index)).rejects.toThrow(
      /unknown or stale scope/,
    );
    await Promise.resolve();
  }
  {
    expect(sockets.hostConnect(gateway6, 17926, "program", oldLan.index)).rejects.toMatchObject({
      code: "ENODEV",
    });
    await Promise.resolve();
  }
});

test(
  "hostConnect reaches a wildcard local service through real IPv4/IPv6 loopback",
  async () => {
    await vnet.enable({ persist: false });
    const port = 17924;
    const banner = new TextEncoder().encode("hello-via-loopback");
    const writes: Promise<void>[] = [];
    const handle = sockets.registerService({
      port,
      service: "program",
      label: "hostConnect loopback probe",
      onConnection(conn) {
        const w = conn.writable.getWriter();
        writes.push(
          w.write(banner).finally(() => {
            w.releaseLock();
          }),
        );
      },
    });
    try {
      await new Promise((r) => setTimeout(r, 50));
      await expectServiceBanner("127.0.0.1", port, banner);
      await expectServiceBanner("localhost", port, banner);
      await expectServiceBanner("::1", port, banner);
      await Promise.all(writes);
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
      service: "program",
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
        const socket = await sockets.hostConnect("10.0.2.1", port, "program");
        try {
          await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => {
              reject(new Error("response timeout"));
            }, 3000);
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

test(
  "parallel connections to our own YoreNet address finish and leave the route usable",
  async () => {
    const pubkey = "a1b2c3d4e5f67890".repeat(4);
    vnet.setVnetTestIdentity(pubkey);
    await vnet.enable({ persist: false });
    const address = toIpv6(IDENTITY_YORE, pubkey);
    const body = new Uint8Array(33_820).fill(0x61);
    const port = 17928;
    const opened: Awaited<ReturnType<typeof sockets.hostConnect>>[] = [];
    const acceptedAddresses: string[] = [];
    const handle = sockets.registerService({
      port,
      service: "program",
      label: "YoreNet self-connection regression",
      onConnection(conn) {
        acceptedAddresses.push(conn.local?.address ?? "");
        void readHttpRequest(conn.readable)
          .then(() => writeHttpResponse(conn.writable, { status: 200, body }))
          .catch(() => {});
      },
    });
    const read = async () => {
      const socket = await sockets.hostConnect(address, port, "program");
      opened.push(socket);
      try {
        return await new Promise<number>((resolve, reject) => {
          let response = "";
          const timeout = setTimeout(() => {
            reject(new Error("self-connection stalled"));
          }, 10_000);
          socket.onData = (chunk) => (response += new TextDecoder().decode(chunk));
          socket.onClose = (error) => {
            clearTimeout(timeout);
            if (error) {
              reject(new Error("self-connection failed"));
              return;
            }
            const bodyStart = response.indexOf("\r\n\r\n");
            if (bodyStart < 0) {
              reject(new Error("HTTP response has no body"));
              return;
            }
            resolve(response.length - bodyStart - 4);
          };
          socket.send(new TextEncoder().encode("GET /fixture HTTP/1.1\r\n\r\n"));
        });
      } finally {
        socket.close();
      }
    };
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await Promise.all(Array.from({ length: 4 }, read))).toEqual(
        Array.from({ length: 4 }, () => body.length),
      );
      expect(await read()).toBe(body.length);
      expect(acceptedAddresses).toEqual(Array.from({ length: 5 }, () => "::1"));
    } finally {
      for (const socket of opened) socket.close();
      handle.unregister();
      await vnet.disable({ persist: false });
      vnet.setVnetTestIdentity(null);
    }
  },
  { timeout: 30_000 },
);
