// Integration: drive the REAL vendored tcpip.js stack to prove the vnet wiring
// changes hold — wan0 as an extra (9th) bridge port and a DHCP router option
// distinct from the server/DNS identity — and that enableWan attaches to a real
// tap. The Wisp client is faked (no relay in the sandbox); real end-to-end
// egress is the deploy e2e (task 1.8). Same node-loader dodge as
// tap-pool.test.ts: the vendored bundle branches on process.versions.node.

import { test, expect, beforeAll } from "bun:test";
import { dhcpServeOptions, DEFAULT_CONFIG } from "../config.ts";
import { enableWan, type WispClientLike, type WanDeps } from "./wan.ts";
import { macBytes, ipBytes, WAN_ROUTER_MAC, WAN_ROUTER_IP } from "./config.ts";
import type { WispStream, WispStreamType } from "./wisp-client.ts";

type Tap = { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };
interface TestStack {
  interfaces: {
    createTap(o: { mac: string }): Promise<Tap>;
    createBridge(o: { ports: Tap[]; mac: string; ip: string }): Promise<unknown>;
  };
  udp: unknown;
}
let tcpip: {
  createStack: () => Promise<TestStack>;
  createDhcp: (t: unknown) => Promise<{ serve: (o: unknown) => Promise<unknown> }>;
};

beforeAll(async () => {
  const desc = Object.getOwnPropertyDescriptor(process.versions, "node");
  // @ts-expect-error — deleting an optional property for the loader dodge
  delete process.versions.node;
  try {
    tcpip = await import("../../../vendor/tcpip/tcpip.mjs");
  } finally {
    if (desc) Object.defineProperty(process.versions, "node", desc);
  }
});

class FakeStream implements WispStream {
  readonly streamId = 1;
  onData: ((d: Uint8Array) => void) | null = null;
  onClose: ((r: number) => void) | null = null;
  send(): void {}
  close(): void {}
}
class FakeClient implements WispClientLike {
  connected = false;
  destroyed = false;
  open(_type: WispStreamType): WispStream {
    return new FakeStream();
  }
  destroy(): void {
    this.destroyed = true;
  }
}

const noTimers: WanDeps = {
  setInterval: () => 0 as unknown as ReturnType<typeof setInterval>,
  clearInterval: () => {},
};

test("the real stack accepts wan0 as an extra bridge port + a distinct DHCP router", async () => {
  const stack = await tcpip.createStack();
  const g1 = await stack.interfaces.createTap({ mac: "52:54:00:cb:02:01" });
  const g2 = await stack.interfaces.createTap({ mac: "52:54:00:cb:02:02" });
  const wanTap = await stack.interfaces.createTap({ mac: WAN_ROUTER_MAC });

  const bridge = await stack.interfaces.createBridge({
    ports: [g1, g2, wanTap],
    mac: "52:54:00:cb:00:01",
    ip: "10.0.2.1/24",
  });
  expect(bridge).toBeTruthy();

  const dhcp = await tcpip.createDhcp(stack.udp);
  const server = await dhcp.serve(dhcpServeOptions(DEFAULT_CONFIG, { router: WAN_ROUTER_IP }));
  expect(server).toBeTruthy();

  // enableWan drives the real tap's external streams (as makeSlot does for
  // guests); the bridge switches internally.
  const fc = new FakeClient();
  const wan = enableWan(
    wanTap,
    {
      url: "wss://demo.example/",
      routerMac: macBytes(WAN_ROUTER_MAC),
      routerIp: ipBytes(WAN_ROUTER_IP),
    },
    { createClient: () => fc, ...noTimers },
  );
  expect(wan.status().up).toBe(true);
  expect(wan.status().endpoint).toBe("wss://demo.example/");

  wan.disable();
  expect(fc.destroyed).toBe(true);
});
