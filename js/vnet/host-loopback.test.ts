// @ts-nocheck
// Host-originated connects to "this pc" must prefer the gateway IP over the
// stack's 127.0.0.1 once wan0 (a /0 TUN) exists — otherwise loopback black-holes
// and MacTCP ActiveOpen freezes the guest. Documents the netif-order quirk that
// classifyDest's loopback→gateway rewrite exists to paper over.
import { test, expect, describe, beforeAll } from "bun:test";
import { registerService, attachAll, detachAll } from "./services.ts";
import { WAN_ROUTER_IP } from "./wan/config.ts";

let createStack;
beforeAll(async () => {
  const desc = Object.getOwnPropertyDescriptor(process.versions, "node");
  delete process.versions.node;
  try {
    ({ createStack } = await import("../../vendor/tcpip/tcpip.mjs"));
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

describe("host loopback vs gateway with wan0 (production netif order)", () => {
  test("with wan0 TUN first, gateway:port accepts; 127.0.0.1:port hangs", async () => {
    const stack = await createStack();
    const taps = [];
    for (let i = 0; i < 2; i++) {
      taps.push(
        await stack.interfaces.createTap({
          mac: `52:54:00:cb:02:0${i + 1}`,
        }),
      );
    }
    // Same order as vnet.enable(): wan TUN before bridge.
    await stack.interfaces.createTun({ ip: `${WAN_ROUTER_IP}/0` });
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
    // This is the quirk: with wan0 present, stack loopback does not reach the
    // host listener. classifyDest rewrites 127.0.0.1 → gateway for this reason.
    expect(viaLoop).toBeNull();
    expect(hits).toBe(0);

    detachAll();
    svc.unregister();
  });

  test("without wan0, both gateway and 127.0.0.1 reach the listener", async () => {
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
