import { expect, test } from "bun:test";

// A fresh process is essential: a leaking poller must prevent natural exit,
// and mocking the transport must not replace another test's real Trystero.
test("leaving every YoreNet room releases polling and a later join can be closed too", async () => {
  const fabric = new URL("./yorenet/internal/fabric.ts", import.meta.url).href;
  const host = new URL("../platform/webrtc-host.ts", import.meta.url).href;
  const vendor = new URL("../../vendor/trystero/trystero.mjs", import.meta.url).href;
  const script = `
    import { mock } from "bun:test";
    import assert from "node:assert/strict";
    globalThis.location = { search: "?mocknet=1" };
    mock.module(${JSON.stringify(vendor)}, () => ({
      selfId: "local", getRelaySockets: () => ({}), disconnectRelays: async () => {},
      joinRoom: () => ({getPeers: () => ({}), leave: async () => {}}),
    }));
    const { bindPeerConnectionProvider } = await import(${JSON.stringify(host)});
    const release = bindPeerConnectionProvider(() => null);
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
  const watchdog = setTimeout(() => {
    child.kill();
  }, 5000);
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

// Trystero caches a room by id until its leave runs, so a leave that waits a
// microtask hands an immediate rejoin (Buzz's rejoinLobby) the cached room and
// then tears that room down underneath it.
test("leaving a room releases Trystero's cached room before an immediate rejoin", async () => {
  const fabric = new URL("./yorenet/internal/fabric.ts", import.meta.url).href;
  const host = new URL("../platform/webrtc-host.ts", import.meta.url).href;
  const vendor = new URL("../../vendor/trystero/trystero.mjs", import.meta.url).href;
  const script = `
    import { mock } from "bun:test";
    import assert from "node:assert/strict";
    globalThis.location = { search: "?mocknet=1" };
    const cached = new Map();
    let made = 0;
    mock.module(${JSON.stringify(vendor)}, () => ({
      selfId: "local", getRelaySockets: () => ({}), disconnectRelays: async () => {},
      joinRoom: (_config, id) => {
        if (!cached.has(id)) {
          const native = { serial: ++made, left: false, getPeers: () => ({}),
            leave() { native.left = true; cached.delete(id); return Promise.resolve(); } };
          cached.set(id, native);
        }
        return cached.get(id);
      },
    }));
    const { bindPeerConnectionProvider } = await import(${JSON.stringify(host)});
    const release = bindPeerConnectionProvider(() => null);
    const { ensureOnline, getTrystero, disconnect } = await import(${JSON.stringify(fabric)});
    await ensureOnline();
    const first = getTrystero().joinRoom({appId: "rejoin"}, "lobby");
    first.leave();
    const second = getTrystero().joinRoom({appId: "rejoin"}, "lobby");
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(made, 2, "the rejoin got the old cached room");
    assert.equal(cached.get("lobby")?.left, false, "the rejoined room was torn down");
    await second.leave();
    await disconnect();
    release();
    console.log("REJOINED");
  `;
  const child = Bun.spawn([process.execPath, "--eval", script], { stdout: "pipe", stderr: "pipe" });
  const watchdog = setTimeout(() => {
    child.kill();
  }, 5000);
  try {
    const [exit, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(err).toBe("");
    expect(out).toContain("REJOINED");
    expect(exit).toBe(0);
  } finally {
    clearTimeout(watchdog);
    child.kill();
  }
}, 10_000);

// With no relay named, a test's desktop is online and its rooms are its own:
// what Trystero is given has no relay, no STUN and no TURN server in it.
test("mocknet=1 alone joins rooms that reach nothing outside this computer", async () => {
  const fabric = new URL("./yorenet/internal/fabric.ts", import.meta.url).href;
  const host = new URL("../platform/webrtc-host.ts", import.meta.url).href;
  const vendor = new URL("../../vendor/trystero/trystero.mjs", import.meta.url).href;
  const script = `
    import { mock } from "bun:test";
    import assert from "node:assert/strict";
    globalThis.location = { search: "?mocknet=1" };
    globalThis.WebSocket = class { constructor(url) { throw new Error("socket to " + url); } };
    const given = [];
    mock.module(${JSON.stringify(vendor)}, () => ({
      selfId: "local", getRelaySockets: () => ({}), disconnectRelays: async () => {},
      joinRoom: (config) => { given.push(config); return {getPeers: () => ({}), leave: async () => {}}; },
    }));
    const { bindPeerConnectionProvider } = await import(${JSON.stringify(host)});
    const release = bindPeerConnectionProvider(() => null);
    const { ensureOnline, getTrystero, networkState, disconnect } = await import(${JSON.stringify(fabric)});
    await ensureOnline();
    assert.equal(networkState.get(), "online");
    const elsewhere = { urls: ["wss://example.org"] };
    const rooms = [{appId: "plain"}, {appId: "own", relayConfig: elsewhere}].map((config) =>
      getTrystero().joinRoom(config, "room"));
    assert.deepEqual(given.map((c) => [c.relayConfig.urls, c.rtcConfig.iceServers, c.turnConfig]),
      [[[], [], []], [[], [], []]]);
    for (const room of rooms) await room.leave();
    await disconnect();
    release();
    console.log("STAYED_HOME");
  `;
  const child = Bun.spawn([process.execPath, "--eval", script], {
    env: { ...process.env, YORE_NET_TEST_RELAY: "" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const watchdog = setTimeout(() => {
    child.kill();
  }, 5000);
  try {
    const [exit, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(err).toBe("");
    expect(out).toContain("STAYED_HOME");
    expect(exit).toBe(0);
  } finally {
    clearTimeout(watchdog);
    child.kill();
  }
}, 10_000);

// A host without a network probe (a standalone app binds one that throws
// "Network status is not available …") fails the attempt: ensureOnline
// rejects with that error, instead of leaving its caller waiting forever.
test("a connect attempt whose probe throws rejects ensureOnline with that error", async () => {
  const fabric = new URL("./yorenet/internal/fabric.ts", import.meta.url).href;
  const network = new URL("../platform/network-host.ts", import.meta.url).href;
  const script = `
    import assert from "node:assert/strict";
    const { bindNetworkHost } = await import(${JSON.stringify(network)});
    const unavailable = () => Object.assign(new Error("Network status is not available here"), { code: "ENOTSUP" });
    const release = bindNetworkHost({
      read: () => { throw unavailable(); },
      subscribe: () => { throw unavailable(); },
      probe: () => Promise.reject(unavailable()),
    });
    const { ensureOnline, getLastError, networkState } = await import(${JSON.stringify(fabric)});
    const error = await ensureOnline().then(() => null, (e) => e);
    assert.ok(error, "ensureOnline resolved");
    assert.equal(error.message, "Network status is not available here");
    assert.equal(error.code, "ENOTSUP");
    assert.equal(networkState.get(), "offline");
    assert.equal(getLastError()?.code, "ENOTSUP");
    release();
    console.log("REJECTED");
  `;
  const child = Bun.spawn([process.execPath, "--eval", script], { stdout: "pipe", stderr: "pipe" });
  const watchdog = setTimeout(() => {
    child.kill();
  }, 5000);
  try {
    const [exit, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    // The thrown error's stack is on the console, once, as well.
    expect(err).toStartWith("[network] connect threw:");
    expect(err).toContain("Network status is not available here");
    expect(err.split("[network]")).toHaveLength(2);
    expect(out).toContain("REJECTED");
    expect(exit).toBe(0);
  } finally {
    clearTimeout(watchdog);
    child.kill();
  }
}, 10_000);
