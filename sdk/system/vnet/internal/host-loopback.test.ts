import { required } from "../../../std/testing/required.ts";
import { loadTcpipTestModule, type TcpipTestModule, type NetworkStack } from "./tcpip-test.ts";
// A default route is an ordinary /0 entry and must not disturb connected or
// loopback routes.
import { test, expect, describe, beforeAll } from "bun:test";
import { registerService, attachAll, detachAll, trackOpener } from "./services.ts";
import { WAN_ROUTER_IP } from "../wan/config.ts";

let createStack: TcpipTestModule["createStack"];
beforeAll(async () => {
  ({ createStack } = await loadTcpipTestModule());
});

async function connectTimed(stack: NetworkStack, host: string, port: number, ms = 2500) {
  const p = stack.tcp.connect({ host, port });
  trackOpener(stack, "program", p);
  const timed = await Promise.race([
    p.then((d) => ({ ok: true as const, d })),
    new Promise<{ ok: false }>((r) => {
      setTimeout(() => {
        r({ ok: false });
      }, ms);
    }),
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
          mac: `52:54:00:cb:02:0${String(i + 1)}`,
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
      service: "program",
      label: "probe",
      onConnection(conn) {
        hits++;
        try {
          void conn.readable.cancel();
        } catch {
          /* */
        }
        try {
          void conn.writable.getWriter().close();
        } catch {
          /* */
        }
      },
    });
    await attachAll(stack, () => true);

    hits = 0;
    const viaGw = await connectTimed(stack, "10.0.2.1", 2323);
    expect(viaGw).not.toBeNull();
    expect(hits).toBe(1);
    try {
      void required(viaGw, "Gateway connection succeeded").readable.cancel();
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
      service: "program",
      label: "probe-nowan",
      onConnection(conn) {
        hits++;
        try {
          void conn.readable.cancel();
        } catch {
          /* */
        }
        try {
          void conn.writable.getWriter().close();
        } catch {
          /* */
        }
      },
    });
    await attachAll(stack, () => true);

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
