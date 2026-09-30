// The program-facing Socket over the real (headless) stack: a listener and a
// connection on this desktop's own loopback, bytes both ways, the early-bytes
// and late-onClose guarantees, and the program's lifetime closing both.

import { test, expect, beforeAll, afterEach } from "bun:test";
import type * as Vnet from "../system/vnet.ts";
import type * as Socket from "./socket.ts";

// The vendored-bundle node-loader dodge (see sdk/system/vnet/internal/
// host-connect.test.ts): import the stack with `process.versions.node` unset
// so tcpip.mjs stays in browser mode.
let vnet: typeof Vnet;
let socket: typeof Socket;
beforeAll(async () => {
  const desc = Object.getOwnPropertyDescriptor(process.versions, "node");
  delete (process.versions as { node?: string }).node;
  try {
    vnet = await import("../system/vnet.ts");
    socket = await import("./socket.ts");
  } finally {
    if (desc) Object.defineProperty(process.versions, "node", desc);
  }
});

afterEach(async () => {
  if (vnet.isEnabled()) await vnet.disable({ persist: false });
});

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const bytes = (s: string) => new TextEncoder().encode(s);
function within<T>(ms: number, p: Promise<T>): Promise<T> {
  return Promise.race([p, new Promise<T>((_, r) => setTimeout(() => r(new Error("timeout")), ms))]);
}

test("connect fails while the network is down", async () => {
  await expect(socket.connect("127.0.0.1", 7788)).rejects.toThrow(/network is down/);
});

test(
  "a connection to our own listener echoes, keeps early bytes, and reports its close",
  async () => {
    await vnet.enable({ persist: false });
    const server = socket.listen(17941, { label: "socket.test echo" });
    const serverSides: Socket.Connection[] = [];
    server.onConnection(({ connection }) => {
      serverSides.push(connection);
      // Attached late on purpose: the client's first bytes are already in.
      setTimeout(
        () => connection.onData(({ bytes: b }) => connection.send(bytes("echo: " + text(b)))),
        50,
      );
    });
    await new Promise((r) => setTimeout(r, 50));
    const client = await socket.connect("127.0.0.1", 17941);
    const reply = new Promise<string>((r) => client.onData(({ bytes: b }) => r(text(b))));
    client.send(bytes("hi"));
    expect(await within(5000, reply)).toBe("echo: hi");

    const closed = new Promise<boolean>((r) => client.onClose(({ error }) => r(error)));
    serverSides[0]!.close();
    expect(await within(5000, closed)).toBe(false);
    expect(client.open).toBe(false);
    // A handler given after the close still hears it.
    let late: boolean | null = null;
    client.onClose(({ error }) => (late = error));
    expect(late as boolean | null).toBe(false);
    server.close();
    expect(server.listening).toBe(false);
  },
  { timeout: 30000 },
);

test(
  "the program's lifetime closes what it opened",
  async () => {
    await vnet.enable({ persist: false });
    const life = new AbortController();
    const server = socket.listen(17942, { signal: life.signal });
    await new Promise((r) => setTimeout(r, 50));
    const client = await socket.connect("127.0.0.1", 17942, { signal: life.signal });
    life.abort();
    expect(client.open).toBe(false);
    expect(server.listening).toBe(false);
  },
  { timeout: 30000 },
);
