// @ts-nocheck
// A default route is an ordinary /0 entry and must not disturb connected or
// loopback routes.
import { test, expect, describe, beforeAll } from "bun:test";
import { registerService, attachAll, detachAll } from "./services.ts";
import { WAN_ROUTER_IP } from "../wan/config.ts";

let createStack;
beforeAll(async () => {
  const desc = Object.getOwnPropertyDescriptor(process.versions, "node");
  delete process.versions.node;
  try {
    ({ createStack } = await import("../../../../vendor/tcpip/tcpip.mjs"));
  } finally {
    if (desc) Object.defineProperty(process.versions, "node", desc);
  }
});

async function connectTimed(stack, host, port, ms = 2500) {
  const p = stack.tcp.connect({ host, port });
  const timed = await Promise.race([
    p.then((d) => ({ ok: true, d })),
    new Promise((r) => setTimeout(() => r({ ok: false }), ms)),
  ]);
  if (!timed.ok) {
    p.then((d) => {
      try {
        void d.readable.cancel();
      } catch {
        /* */
      }
      try {
        void d.writable.close();
      } catch {
        /* */
      }
    }).catch(() => {});
    return null;
  }
  return timed.d;
}

describe("host loopback and gateway with an ordinary default route", () => {
  test("gateway and loopback listeners still win over /0", async () => {
    const stack = await createStack();
    const taps = [];
    for (let i = 0; i < 2; i++) {
      taps.push(
        await stack.interfaces.createTap({
          mac: `52:54:00:cb:02:0${i + 1}`,
        }),
      );
    }
    const uplink = await stack.interfaces.createTun({});
    await uplink.addAddress(`${WAN_ROUTER_IP}/32`);
    stack.routes.add({ destination: "0.0.0.0/0", via: uplink });
    await stack.interfaces.createBridge({
      ports: taps,
      mac: "52:54:00:cb:00:01",
      ip: "10.0.2.1/24",
    });

    let hits = 0;
    const svc = registerService({
      port: 2323,
      label: "probe",
      onConnection(conn) {
        hits++;
        try {
          conn.readable.cancel();
        } catch {
          /* */
        }
        try {
          conn.writable.getWriter().close();
        } catch {
          /* */
        }
      },
    });
    await attachAll(stack);

    hits = 0;
    const viaGw = await connectTimed(stack, "10.0.2.1", 2323);
    expect(viaGw).not.toBeNull();
    expect(hits).toBe(1);
    try {
      viaGw.readable.cancel();
    } catch {
      /* */
    }

    hits = 0;
    const viaLoop = await connectTimed(stack, "127.0.0.1", 2323);
    expect(viaLoop).not.toBeNull();
    expect(hits).toBe(1);
    await viaLoop?.close();

    detachAll();
    svc.unregister();
  });

  test("without a default route, both gateway and loopback reach the listener", async () => {
    const stack = await createStack();
    const tap = await stack.interfaces.createTap({ mac: "52:54:00:cb:02:01" });
    await stack.interfaces.createBridge({
      ports: [tap],
      mac: "52:54:00:cb:00:01",
      ip: "10.0.2.1/24",
    });

    let hits = 0;
    const svc = registerService({
      port: 2324,
      label: "probe-nowan",
      onConnection(conn) {
        hits++;
        try {
          conn.readable.cancel();
        } catch {
          /* */
        }
        try {
          conn.writable.getWriter().close();
        } catch {
          /* */
        }
      },
    });
    await attachAll(stack);

    hits = 0;
    expect(await connectTimed(stack, "10.0.2.1", 2324)).not.toBeNull();
    expect(hits).toBe(1);

    hits = 0;
    expect(await connectTimed(stack, "127.0.0.1", 2324)).not.toBeNull();
    expect(hits).toBe(1);

    detachAll();
    svc.unregister();
  });
});
