// The program-facing Socket over the real (headless) stack: a listener and a
// connection on this desktop's own loopback, bytes both ways, the early-bytes
// and late-onClose guarantees, and the program's lifetime closing both.

import { test, expect, beforeAll, afterEach } from "bun:test";
import type * as Vnet from "../system/vnet.ts";
import type * as Socket from "./socket.ts";

let vnet: typeof Vnet;
let socket: typeof Socket;
beforeAll(async () => {
  vnet = await import("../system/vnet.ts");
  socket = await import("./socket.ts");
});

afterEach(async () => {
  if (vnet.isEnabled()) await vnet.disable({ persist: false });
});

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const bytes = (s: string) => new TextEncoder().encode(s);
function within<T>(ms: number, p: Promise<T>): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, r) =>
      setTimeout(() => {
        r(new Error("timeout"));
      }, ms),
    ),
  ]);
}

test("connect fails while the network is down", async () => {
  {
    expect(socket.connect("127.0.0.1", 7788)).rejects.toThrow(/network is down/);
    await Promise.resolve();
  }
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
      setTimeout(() => {
        connection.onData(({ bytes: b }) => {
          connection.send(bytes("echo: " + text(b)));
        });
      }, 50);
    });
    await new Promise((r) => setTimeout(r, 50));
    const client = await socket.connect("127.0.0.1", 17941);
    const reply = new Promise<string>((r) => {
      client.onData(({ bytes: b }) => {
        r(text(b));
      });
    });
    client.send(bytes("hi"));
    expect(await within(5000, reply)).toBe("echo: hi");

    const closed = new Promise<boolean>((r) => {
      client.onClose(({ error }) => {
        r(error);
      });
    });
    serverSides[0].close();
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
  "a port that is closed can be listened on again, beside the connections it had",
  async () => {
    await vnet.enable({ persist: false });
    const echo = (name: string) => {
      const listener = socket.listen(17943);
      listener.onConnection(({ connection }) => {
        connection.onData(({ bytes: b }) => {
          connection.send(bytes(`${name}: ${text(b)}`));
        });
      });
      return listener;
    };
    const ask = async (connection: Socket.Connection, question: string) => {
      const reply = new Promise<string>((r) => {
        connection.onData(({ bytes: b }) => {
          r(text(b));
        });
      });
      connection.send(bytes(question));
      return within(5000, reply);
    };
    const first = echo("first");
    await new Promise((r) => setTimeout(r, 50));
    const old = await socket.connect("127.0.0.1", 17943);
    expect(await ask(old, "one")).toBe("first: one");

    first.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(await socket.connect("127.0.0.1", 17943).catch(String)).toContain("connection refused");

    const second = echo("second");
    await new Promise((r) => setTimeout(r, 50));
    const fresh = await socket.connect("127.0.0.1", 17943);
    expect(await ask(fresh, "two")).toBe("second: two");
    expect(await ask(old, "three")).toBe("first: three");
    second.close();

    // UDP likewise, also without a pause in between
    const heard: string[] = [];
    socket.listenUdp(17943).close();
    const udp = socket.listenUdp(17943);
    udp.onDatagram((d) => heard.push(text(d.bytes)));
    await new Promise((r) => setTimeout(r, 50));
    const sender = await socket.connectUdp("127.0.0.1", 17943);
    sender.send(bytes("datagram"));
    await new Promise((r) => setTimeout(r, 50));
    expect(heard).toEqual(["datagram"]);
    udp.close();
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

test(
  "this computer's shell answers a program that came with Yore, its files none",
  async () => {
    await vnet.enable({ persist: false });
    const { registerService } = await import("../system/vnet/internal/services.ts");
    const { makeProgram } = await import("../system/program/internal/program.ts");
    const { programActionKey, setPermissionsWorkerTransport } =
      await import("../system/scripting/internal/permissions.ts");
    const services = [
      { port: 17951, service: "shell" as const },
      { port: 17952, service: "9p" as const },
    ].map(({ port, service }) =>
      registerService({
        port,
        service,
        label: service,
        onConnection(conn) {
          void conn.writable.getWriter().write(bytes(`${service} here`));
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 50));
    const spec = { title: "Telnet", path: "/Apps/Internet", end() {} };
    // The user lets both use the network: that opens none of these services.
    const release = setPermissionsWorkerTransport({
      loadPermissions: () =>
        Promise.resolve([{ appId: programActionKey("internet", spec), value: "always" }]),
      setPermission: () => Promise.resolve(),
    });
    const hello = async (port: number, options: Socket.SocketOptions) => {
      const connection = await socket.connect("localhost", port, options);
      const heard = await within(
        2000,
        new Promise<string>((r) => {
          connection.onData((d) => {
            r(text(d.bytes));
          });
        }),
      );
      connection.close();
      return heard;
    };
    const shipped = { program: makeProgram({ ...spec, shipped: true }) };
    expect(await hello(17951, shipped)).toBe("shell here");
    // Its name is no help to another program, and neither is having none.
    for (const options of [{ program: makeProgram(spec) }, {}])
      expect(await hello(17951, options).catch(String)).toContain("connection refused");
    for (const options of [shipped, { program: makeProgram(spec) }])
      expect(await hello(17952, options).catch(String)).toContain("connection refused");
    release();
    for (const service of services) service.unregister();
  },
  { timeout: 30000 },
);
