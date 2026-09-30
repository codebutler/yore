// enable-reentry.test.ts — enable()/disable() must be safe to overlap.
//
// enable() is a long async sequence (create the stack, the tap pool, the TUNs,
// register the guest services, then attachAll the host-service listeners), and
// it flips `enabled` partway through. Callers overlap it all the time: the
// boot-time restore() is fire-and-forget, a VM boot calls enable({persist:false})
// transiently, and setConfig() re-cycles disable()+enable(). Under CI load the
// keyed-prefix-slaac e2e disabled the stack while boot's enable() was still in
// its tail; that tail then attached every listener to the DEAD stack and marked
// them listening, so the fresh stack's attachAll skipped them and a guest SYN
// to :80 got a RST. These tests drive the real module against the real tcpip.js
// stack and assert a registered service still answers after each overlap.

import { test, expect, beforeAll, afterEach } from "bun:test";
import type * as Vnet from "../../vnet.ts";
import type * as Services from "./services.ts";

// Same vendored-bundle node-loader dodge as host-connect.test.ts: keep tcpip.js
// in browser mode for the rest of the process.
let vnet: typeof Vnet;
let sockets: typeof Vnet & typeof Services;
beforeAll(async () => {
  const desc = Object.getOwnPropertyDescriptor(process.versions, "node");
  delete (process.versions as { node?: string }).node;
  try {
    vnet = await import("../../vnet.ts");
    sockets = { ...(await import("../../vnet.ts")), ...(await import("./services.ts")) };
  } finally {
    if (desc) Object.defineProperty(process.versions, "node", desc);
  }
});

afterEach(async () => {
  await vnet.disable({ persist: false });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function expectServiceBanner(port: number, banner: Uint8Array) {
  const sock = await sockets.hostConnect("10.0.2.1", port);
  const got = await new Promise<Uint8Array>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout waiting for service banner")), 5000);
    sock.onData = (b) => {
      clearTimeout(t);
      resolve(b);
    };
    sock.onClose = () => {
      clearTimeout(t);
      reject(new Error("closed before banner (connection refused?)"));
    };
  });
  sock.close();
  expect([...got]).toEqual([...banner]);
}

function bannerService(port: number, text: string) {
  const banner = new TextEncoder().encode(text);
  const handle = sockets.registerService({
    port,
    label: `reentry probe ${port}`,
    onConnection(conn) {
      const w = conn.writable.getWriter();
      w.write(banner).finally(() => w.releaseLock());
    },
  });
  return { banner, handle };
}

test(
  "disable()+enable() while an earlier enable() is still finishing keeps services listening",
  async () => {
    const port = 17931;
    const { banner, handle } = bannerService(port, "after-recycle");
    try {
      // The boot restore: started, not awaited.
      const boot = vnet.enable({ persist: false });
      // A caller that waits only for isEnabled() (as the e2e did) then
      // re-cycles the stack while boot's enable() is in its tail.
      while (!vnet.isEnabled()) await sleep(0);
      await vnet.disable({ persist: false });
      await vnet.enable({ persist: false });
      await boot;
      await expectServiceBanner(port, banner);
    } finally {
      handle.unregister();
    }
  },
  { timeout: 30000 },
);

test(
  "two concurrent enable() calls bring up one working stack",
  async () => {
    const port = 17932;
    const { banner, handle } = bannerService(port, "after-concurrent-enable");
    try {
      await Promise.all([vnet.enable({ persist: false }), vnet.enable({ persist: false })]);
      expect(vnet.isEnabled()).toBe(true);
      await expectServiceBanner(port, banner);
    } finally {
      handle.unregister();
    }
  },
  { timeout: 30000 },
);

test(
  "disable() during an in-flight enable() leaves the stack down",
  async () => {
    const boot = vnet.enable({ persist: false });
    await vnet.disable({ persist: false });
    await boot;
    expect(vnet.isEnabled()).toBe(false);
    await expect(sockets.hostConnect("10.0.2.1", 17933)).rejects.toThrow(/network is down/);
  },
  { timeout: 30000 },
);
