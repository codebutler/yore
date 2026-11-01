import { expect, test } from "bun:test";

// A fresh process is essential: a leaking poller must prevent natural exit,
// and mocking the transport must not replace another test's real Trystero.
test("leaving every YoreNet room releases polling and a later join can be closed too", async () => {
  const fabric = new URL("./yorenet/internal/fabric.ts", import.meta.url).href;
  const host = new URL("../platform/network-host.ts", import.meta.url).href;
  const vendor = new URL("../../vendor/trystero/trystero.mjs", import.meta.url).href;
  const script = `
    import { mock } from "bun:test";
    import assert from "node:assert/strict";
    globalThis.location = { search: "?mocknet=1" };
    mock.module(${JSON.stringify(vendor)}, () => ({
      selfId: "local", getRelaySockets: () => ({}), disconnectRelays: async () => {},
      joinRoom: () => ({getPeers: () => ({}), leave: async () => {}}),
    }));
    const { bindNetworkHost } = await import(${JSON.stringify(host)});
    const release = bindNetworkHost({ peerConnection: () => null });
    const { ensureOnline, getTrystero, peerStats, disconnect } = await import(${JSON.stringify(fabric)});
    await ensureOnline();
    const a = getTrystero().joinRoom({appId: "lifetime"}, "first");
    const b = getTrystero().joinRoom({appId: "lifetime"}, "second");
    await a.leave();
    assert.equal(peerStats.get().roomCount, 1);
    await b.leave();
    assert.equal(peerStats.get().roomCount, 0);
    const c = getTrystero().joinRoom({appId: "lifetime"}, "again");
    await Promise.resolve();
    assert.equal(peerStats.get().roomCount, 1);
    await c.leave();
    await disconnect();
    release();
    console.log("ROOMS_CLOSED");
  `;
  const child = Bun.spawn([process.execPath, "--eval", script], { stdout: "pipe", stderr: "pipe" });
  const watchdog = setTimeout(() => child.kill(), 5000);
  try {
    const [exit, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(err).toBe("");
    expect(out).toContain("ROOMS_CLOSED");
    expect(exit).toBe(0);
  } finally {
    clearTimeout(watchdog);
    child.kill();
  }
}, 10_000);
