import { expect, test } from "bun:test";

// Exercise the actual vendored transport against a local relay. A subprocess
// makes an uncancelled retry or retained socket an observable failure to exit.
test("relay shutdown closes clients and a subsequent room gets fresh sockets", async () => {
  const module = new URL("../../../../vendor/trystero/trystero.mjs", import.meta.url).href;
  const script = `
    import assert from "node:assert/strict";
    const { joinRoom, getRelaySockets, disconnectRelays } = await import(${JSON.stringify(module)});
    let opened = 0, closed = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(request, server) { if (server.upgrade(request)) return; return new Response("upgrade", {status:400}); },
      websocket: {
        open(socket) { opened++; if (opened === 2) socket.close(); }, close() { closed++; },
        message(socket, data) {
          const message = JSON.parse(String(data));
          if (message[0] === "REQ") socket.send(JSON.stringify(["EOSE", message[1]]));
        },
      },
    });
    try {
      for (let cycle = 1; cycle <= 2; cycle++) {
        const room = joinRoom({ appId: "relay-lifetime", passive: true,
          relayConfig: { urls: ["ws://127.0.0.1:" + server.port] },
        }, "room");
        const deadline = Date.now() + 2000;
        while (opened < cycle) { assert.ok(Date.now() < deadline, "relay did not reconnect"); await Bun.sleep(5); }
        if (cycle === 2) {
          while (Object.values(getRelaySockets()).some(socket => socket.readyState !== 3)) {
            assert.ok(Date.now() < deadline, "relay did not drop before retry"); await Bun.sleep(5);
          }
        }
        await room.leave();
        await disconnectRelays();
        assert.deepEqual(getRelaySockets(), {});
        while (closed < cycle) { assert.ok(Date.now() < deadline, "relay did not close"); await Bun.sleep(5); }
      }
      console.log("RELAY_CYCLES_CLOSED");
    } finally { server.stop(true); }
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
    expect(out).toContain("RELAY_CYCLES_CLOSED");
    expect(exit).toBe(0);
  } finally {
    clearTimeout(watchdog);
    child.kill();
  }
}, 10_000);

// A relay whose close handshake never completes must not hold the disconnect
// (and so ensureOnline(), which waits on it) for the rest of the session.
test("relay shutdown drops a socket that never closes", async () => {
  const module = new URL("../../../../vendor/trystero/trystero.mjs", import.meta.url).href;
  const script = `
    import assert from "node:assert/strict";
    const sockets = [];
    globalThis.WebSocket = class StuckSocket {
      constructor(url) { this.url = url; this.readyState = 0; this.listeners = []; sockets.push(this); }
      addEventListener(type, fn) { this.listeners.push(type); }
      send() {}
      close() { this.readyState = 2; }
    };
    const { joinRoom, getRelaySockets, disconnectRelays } = await import(${JSON.stringify(module)});
    const room = joinRoom({ appId: "relay-stuck", passive: true,
      relayConfig: { urls: ["ws://stuck.invalid"] },
    }, "room");
    while (!sockets.length) await Bun.sleep(5);
    await room.leave();
    const started = performance.now();
    await disconnectRelays(200);
    const waited = performance.now() - started;
    assert.ok(waited >= 150 && waited < 1500, "waited " + waited + "ms");
    assert.deepEqual(getRelaySockets(), {});
    for (const socket of sockets) {
      assert.equal(socket.onclose, null);
      assert.equal(socket.onmessage, null);
      assert.equal(socket.onopen, null);
    }
    console.log("RELAY_STUCK_DROPPED");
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
    expect(out).toContain("RELAY_STUCK_DROPPED");
    expect(exit).toBe(0);
  } finally {
    clearTimeout(watchdog);
    child.kill();
  }
}, 10_000);

// A relay that accepts the socket and never answers the close. Bun 1.5, which the
// native desktop runs on, keeps such a socket, and so the process, open for as
// long as the relay does. (Bun 1.4 drops it, so there this passes either way.)
const SILENT_RELAY = `
  import { createHash } from "node:crypto";
  const relay = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: {
    data(socket, bytes) {
      const key = /sec-websocket-key: (.*)\\r/i.exec(bytes.toString())?.[1];
      if (!key) return;
      const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
      socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + accept + "\\r\\n\\r\\n");
    },
  } });
  console.log(relay.port);
`;

/** Runs `script` against the silent relay: did it end by itself? */
async function endsByItself(script: (url: string) => string): Promise<boolean> {
  const relay = Bun.spawn([process.execPath, "--eval", SILENT_RELAY], { stdout: "pipe" });
  try {
    const { value } = await relay.stdout.getReader().read();
    const url = `ws://127.0.0.1:${new TextDecoder().decode(value).trim()}`;
    const child = Bun.spawn([process.execPath, "--eval", script(url)], { stdout: "ignore" });
    const watchdog = setTimeout(() => {
      child.kill();
    }, 10_000);
    await child.exited;
    clearTimeout(watchdog);
    return child.exitCode === 0;
  } finally {
    relay.kill();
  }
}

test("a relay that never answers the close does not keep the process running", async () => {
  const trystero = new URL("../../../../vendor/trystero/trystero.mjs", import.meta.url).href;
  const probe = new URL("./relay-probe.ts", import.meta.url).href;
  const [room, probed] = await Promise.all([
    endsByItself(
      (url) => `
        const { joinRoom, getRelaySockets, disconnectRelays } = await import(${JSON.stringify(trystero)});
        const room = joinRoom({ appId: "silent", passive: true, relayConfig: { urls: ["${url}"] } }, "room");
        while (Object.values(getRelaySockets())[0]?.readyState !== 1) await Bun.sleep(5);
        await room.leave();
        await disconnectRelays(200);
      `,
    ),
    endsByItself(
      (url) => `
        const { probeRelayDelivery } = await import(${JSON.stringify(probe)});
        const event = JSON.stringify(["EVENT", { id: "a", kind: 1 }]);
        const { result } = await probeRelayDelivery("${url}", async () => event, (u) => new WebSocket(u), 500);
        if (result !== "timeout") throw new Error(result);
      `,
    ),
  ]);
  expect({ room, probed }).toEqual({ room: true, probed: true });
}, 20_000);
