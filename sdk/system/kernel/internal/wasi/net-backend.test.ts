import { fixturePromise } from "../../../../std/testing/promise.ts";
// net-backend.test.ts — the terminal's NetBackend is a thin adapter over the
// vnet stack (sdk/system/vnet/internal hostConnect/hostResolve). It must: bring the stack up on
// first use, delegate connect/resolve to vnet, and open NO socket of its own
// (the wan0 terminator owns the single uplink). Driven with an injected fake
// vnet so it's headless — the real routing is proven in
// sdk/system/vnet/internal/wan/integration.test.ts.

import { describe, test, expect } from "bun:test";
import { createVnetNetProvider, type VnetSeam } from "./net-backend.ts";
import type { SockStream } from "./net-bridge.ts";

function fakeSock(): SockStream {
  return { send() {}, close() {}, onData: null, onClose: null };
}

/** A spy vnet: records calls, starts disabled, enables on demand. */
function fakeVnet(over: Partial<VnetSeam> = {}) {
  const calls = { enable: 0, connect: [] as [string, number, string][], resolve: [] as string[] };
  let on = false;
  const v: VnetSeam = {
    isEnabled: () => on,
    enable() {
      return fixturePromise(() => {
        calls.enable++;
        on = true;
      });
    },
    hostConnect(host, port, opener) {
      return fixturePromise(() => {
        calls.connect.push([host, port, opener]);
        return fakeSock();
      });
    },
    hostResolve(host) {
      return fixturePromise(() => {
        calls.resolve.push(host);
        return "93.184.216.34";
      });
    },
    ...over,
  };
  return { v, calls };
}

describe("createVnetNetProvider", () => {
  test("connect enables the stack once, then delegates to hostConnect", async () => {
    const { v, calls } = fakeVnet();
    const { backend } = createVnetNetProvider("terminal", () => fixturePromise(() => v));
    await backend.connect("example.com", 443);
    await backend.connect("10.0.2.100", 80);
    expect(calls.enable).toBe(1); // enabled on first use, not again
    expect(calls.connect).toEqual([
      ["example.com", 443, "terminal"],
      ["10.0.2.100", 80, "terminal"],
    ]);
  });

  test("resolve delegates to hostResolve (and also ensures the stack is up)", async () => {
    const { v, calls } = fakeVnet();
    const { backend } = createVnetNetProvider("terminal", () => fixturePromise(() => v));
    expect(await backend.resolve("example.com")).toBe("93.184.216.34");
    expect(calls.enable).toBe(1);
    expect(calls.resolve).toEqual(["example.com"]);
  });

  test("an already-enabled stack is not re-enabled", async () => {
    const base = fakeVnet();
    base.v.isEnabled = () => true;
    const { backend } = createVnetNetProvider("terminal", () => fixturePromise(() => base.v));
    await backend.connect("h", 80);
    expect(base.calls.enable).toBe(0);
  });

  test("a hostConnect rejection propagates (declined uplink / no route)", async () => {
    const { v } = fakeVnet({
      hostConnect() {
        return fixturePromise(() => {
          throw new Error("vnet: no internet uplink");
        });
      },
    });
    const { backend } = createVnetNetProvider("terminal", () => fixturePromise(() => v));
    {
      expect(backend.connect("example.com", 443)).rejects.toThrow(/no internet uplink/);
      await Promise.resolve();
    }
  });

  test("dispose is a no-op (the backend owns no socket)", () => {
    const { v } = fakeVnet();
    const p = createVnetNetProvider("terminal", () => fixturePromise(() => v));
    expect(() => {
      p.dispose();
    }).not.toThrow();
  });
});
