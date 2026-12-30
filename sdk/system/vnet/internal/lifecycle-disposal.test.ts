import { expect, test } from "bun:test";

// Isolate module mocks: these tests exercise the real VNet transition owner,
// while the vendored stack has its own actual-resource disposal regressions.
test("VNet retires pending startup, awaits stack disposal, preserves preferences, and rolls back errors", async () => {
  const root = new URL("../../../../", import.meta.url).pathname;
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
import { mock } from "bun:test";
import { strict as assert } from "node:assert";
const root = ${JSON.stringify(root)};
const calls = [];
let allocationGate = null;
let disposalGate = null;
let failTap = false;
let failRoute = false;
let failServices = false;
let allocations = 0;
let disposed = 0;
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const makeInterface = () => ({
  type: "tap", addresses: [], mtu: 1500,
  addAddress: async () => {}, setMtu: async () => {},
  setRouterAdvertisements: async () => {},
});
mock.module(root + "vendor/tcpip/tcpip.mjs", () => ({
  createStack: async () => {
    allocations++;
    await allocationGate?.promise;
    return {
      interfaces: {
        createTap: async () => { if (failTap) throw new Error("tap failed"); return makeInterface(); },
        createTun: async () => makeInterface(), createBridge: async () => makeInterface(),
      },
      routes: {
        add: () => ({ dispose: () => {
          calls.push("route"); if (failRoute) throw new Error("route failed");
        } }), list: () => [],
      }, udp: {},
      dispose: async () => { calls.push("stack"); await disposalGate?.promise; disposed++; },
    };
  },
  createDhcp: async () => ({ serve: async () => ({ leases: new Map() }) }),
  createDns: async () => ({ serve: async () => ({}) }),
}));
mock.module(root + "sdk/system/vnet/internal/tap-pool.ts", () => ({ makeSlot: () => ({}) }));
mock.module(root + "sdk/system/vnet/internal/yorenet-tun.ts", () => ({
  attachYoreNetTun: () => ({ close: () => calls.push("tun") }),
}));
mock.module(root + "sdk/system/vnet/internal/tailscale/tun.ts", () => ({
  createTailscaleController: () => ({
    status: () => ({
      enabled: false, phase: "off", backendState: "NoState", hostname: "yore",
      tailnetName: null, magicDNSSuffix: null, magicDNSEnabled: false,
      ipv4: null, ipv6: null, dnsName: null, authUrl: null, error: null,
      peers: [], routes: [],
    }),
    connect: () => {},
    loginWithAuthKey: () => {},
    disconnect: () => {},
    logout: () => {},
    resolveDns: () => null,
    isMagicDnsName: () => false,
    isOwnTailscaleAddress: () => false,
    dispose: () => calls.push("tailscale"),
  }),
}));
mock.module(root + "sdk/system/neighbors/internal/overlay.ts", () => ({
  clearOverlayFlowState: () => calls.push("overlay"),
}));
mock.module(root + "sdk/system/vnet/internal/services.ts", () => ({
  attachAll: async () => {}, listServices: () => [],
  registerService: () => ({ unregister: () => {} }),
  detachAll: () => { calls.push("services"); if (failServices) throw new Error("services failed"); },
}));
mock.module(root + "sdk/system/vnet/internal/guest-services.ts", () => ({ ensureGuestServices: async () => {} }));
const { bindTestStorage } = await import(root + "sdk/platform/storage-test-fixture.ts");
// The Internet uplink is on by default; these assertions are about the LAN
// stack's lifecycle, so pin it off (its TUN is not part of the mocked stack).
const prefs = new Map([
  ["yore.vnet.enabled", "1"],
  ["yore.vnet.wan", JSON.stringify({ enabled: false, provider: "demo-mercury" })],
]);
const release = bindTestStorage(prefs);
const vnet = await import(root + "sdk/system/vnet.ts");
const { on } = await import(root + "sdk/system/bus.ts");
vnet.setVnetTestIdentity(null);
const states = [];
const off = on(vnet.TOPIC_VNET_STATE, state => states.push(state.enabled));

// Stop while createStack is still pending: no late enabled event, and teardown
// does not resolve before the exact newly-created stack has been disposed.
allocationGate = deferred();
disposalGate = deferred();
const restoring = vnet.restore();
while (!allocations) await Promise.resolve();
let stopped = false;
const stopping = vnet.disable({ persist: false }).then(() => { stopped = true; });
allocationGate.resolve();
while (!calls.includes("stack")) await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(stopped, false);
assert.equal(vnet.isEnabled(), false);
assert.equal(states.includes(true), false);
disposalGate.resolve();
await Promise.all([restoring, stopping]);
assert.equal(disposed, 1);
assert.equal(prefs.get("yore.vnet.enabled"), "1");
await vnet.disable({ persist: false });
assert.equal(disposed, 1);

allocationGate = disposalGate = null;
const beforeQueued = allocations;
const queued = vnet.enable({ persist: false });
await vnet.disable({ persist: false });
await queued;
assert.equal(allocations, beforeQueued);
assert.equal(vnet.isEnabled(), false);
failTap = true;
await assert.rejects(vnet.enable({ persist: false }), /tap failed/);
assert.equal(disposed, 2);
assert.equal(vnet.isEnabled(), false);
failTap = false;
await vnet.enable({ persist: false });
assert.equal(vnet.isEnabled(), true);
calls.length = 0;
failRoute = failServices = true;
await assert.rejects(vnet.disable({ persist: false }), error => {
  assert.deepEqual(error.errors.map(e => e.message), ["route failed", "route failed", "route failed", "services failed"]);
  return true;
});
assert.deepEqual(calls, ["tun", "tailscale", "overlay", "route", "route", "route", "services", "stack"]);
assert.equal(disposed, 3);
assert.equal(vnet.isEnabled(), false);
assert.equal(prefs.get("yore.vnet.enabled"), "1");
failRoute = failServices = false;
await vnet.enable({ persist: false });
await vnet.disable();
assert.equal(disposed, 4);
assert.equal(prefs.get("yore.vnet.enabled"), "0");
off(); release();
console.log("vnet disposal assertions passed");
`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  expect(stdout).toContain("vnet disposal assertions passed");
});
