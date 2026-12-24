// Each connection keeps its own number in the stack: one that was refused or
// reset hears so, and never has to do with the connection made after it.
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { required } from "../../../std/testing/required.ts";
import { adaptByteStream } from "./host-socket.ts";
import { heldAddress } from "./own-side.ts";
import type { Opener } from "./reach.ts";
import {
  attachAll,
  connSurface,
  detachAll,
  registerService,
  trackOpener,
  type TcpConn,
} from "./services.ts";
import { loadTcpipTestModule, type NetworkStack, type TcpipTestModule } from "./tcpip-test.ts";

const HOST = "127.0.0.1";
/** `shell` answers the terminal and not a program. */
const SHELL = 2023;
const NOBODY = 2001;

const text = (data: Uint8Array) => new TextDecoder().decode(data);
const bytes = (value: string) => new TextEncoder().encode(value);
const soon = () => new Promise((resolve) => setTimeout(resolve, 100));

let createStack: TcpipTestModule["createStack"];
let stack: NetworkStack;
let accepted: { conn: TcpConn; opener: Opener }[];
let service: { unregister(): void };

beforeAll(async () => {
  ({ createStack } = await loadTcpipTestModule());
});

beforeEach(async () => {
  stack = await createStack();
  accepted = [];
  service = registerService({
    port: SHELL,
    label: "shell",
    service: "shell",
    onConnection: (conn, opener) => accepted.push({ conn, opener }),
  });
  await attachAll(
    stack,
    heldAddress(() => []),
  );
});

afterEach(async () => {
  detachAll();
  service.unregister();
  await stack.dispose();
});

/** A connection of this computer's own, opened for `opener`. */
function connect(opener: Opener, port: number) {
  const connecting = stack.tcp.connect({ host: HOST, port });
  trackOpener(stack, opener, connecting);
  return connecting.then(
    (conn) => ({ conn, code: "" }),
    (error: unknown) => ({ conn: null, code: (error as { code?: string }).code }),
  );
}

/** One the shell answered: this end of it, and the shell's. */
async function connected() {
  const { conn } = await connect("terminal", SHELL);
  await soon();
  const served = required(accepted.at(-1), "The shell has the connection");
  return { client: required(conn, "The connection was made"), server: served.conn };
}

/** What `conn` receives from now on. */
function listen(conn: TcpConn) {
  const heard = { data: "", ended: false };
  const socket = adaptByteStream(conn);
  socket.onData = (data) => {
    heard.data += text(data);
  };
  socket.onClose = () => {
    heard.ended = true;
  };
  return { heard, socket };
}

describe("a refused connection", () => {
  test("hears that it was refused, and nothing of the next one", async () => {
    const refused = connect("program", NOBODY);
    await soon();
    const next = await connected();
    expect(await Promise.race([refused, soon()])).toEqual({ conn: null, code: "ECONNREFUSED" });

    const { heard } = listen(next.client);
    listen(next.server).socket.send(bytes("for the terminal"));
    await soon();
    expect(heard).toEqual({ data: "for the terminal", ended: false });
  });

  test("is not taken for the opener of the next one", async () => {
    const refused = connect("program", NOBODY);
    await soon();
    await connect("terminal", SHELL);
    await soon();
    expect(accepted.map(({ opener }) => opener)).toEqual(["terminal"]);
    expect((await refused).conn).toBeNull();
  });

  test("does not lend its rights to the next one", async () => {
    const refused = connect("terminal", NOBODY);
    await soon();
    const program = await connect("program", SHELL);
    await soon();
    // The shell does not answer a program, whoever was refused before it.
    expect(accepted).toEqual([]);
    expect((await refused).conn).toBeNull();
    if (program.conn) {
      const { heard } = listen(program.conn);
      await soon();
      expect(heard).toEqual({ data: "", ended: true });
    }
  });
});

describe("a reset connection", () => {
  test("ends, and neither writes into the next one nor closes it", async () => {
    const old = await connected();
    const oldClient = listen(old.client);
    // The shell closes with data it never read: the stack resets the connection.
    for (let i = 0; i < 3; i++) oldClient.socket.send(new Uint8Array(1448));
    await soon();
    const oldServer = adaptByteStream(old.server);
    oldServer.close();
    await soon();
    expect(oldClient.heard.ended).toBe(true);

    const next = await connected();
    const [client, server] = [listen(next.client), listen(next.server)];
    for (const socket of [oldClient.socket, oldServer]) {
      socket.send(bytes("stray"));
      socket.close();
    }
    await soon();
    client.socket.send(bytes("its own"));
    await soon();
    expect(server.heard).toEqual({ data: "its own", ended: false });
    expect(client.heard).toEqual({ data: "", ended: false });
  });
});

test("attempts that nobody answers leave room for other connections", async () => {
  const giveUp = new AbortController();
  // The loopback network takes what is sent there, and nobody has this address.
  const attempts = Array.from({ length: 100 }, () =>
    stack.tcp
      .connect({ host: "127.0.0.2", port: SHELL, signal: giveUp.signal })
      .then(() => "connected", String),
  );
  await soon();
  const { client, server } = await connected();
  const { heard } = listen(client);
  listen(server).socket.send(bytes("hello"));
  await soon();
  expect(heard).toEqual({ data: "hello", ended: false });

  giveUp.abort(new Error("enough"));
  expect(new Set(await Promise.all(attempts))).toEqual(new Set(["Error: enough"]));
});

describe("a service that closes", () => {
  test("keeps no connection for an answer nobody reads", async () => {
    const { client, server } = await connected();
    const surface = connSurface(server, 50);
    surface.write(new Uint8Array(1_000_000));
    await soon();
    surface.close();
    await soon();

    // The other end reads what came before that, and hears that it is over.
    const { heard } = listen(client);
    await soon();
    expect(heard.ended).toBe(true);
    expect(heard.data.length).toBeLessThan(1_000_000);
  });

  test("keeps no connection for the end of an answer nobody reads", async () => {
    const { client, server } = await connected();
    const surface = connSurface(server, 50);
    // More than the other end takes unread, and little enough for the stack to
    // hold the rest: the write is over, and the connection is not.
    surface.write(new Uint8Array(10_000));
    surface.close();
    await soon();
    await soon();

    const { heard } = listen(client);
    await soon();
    expect(heard.ended).toBe(true);
    expect(heard.data.length).toBeLessThan(10_000);
  });

  test("lets its answer go out first, however long that takes", async () => {
    const { client, server } = await connected();
    const surface = connSurface(server, 2000);
    surface.write(new Uint8Array(400_000));
    surface.close();

    // At most one segment every 10 ms: longer than the limit in all, and never
    // without anything for as long as that.
    const reader = client.readable.getReader();
    let received = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.length;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(received).toBe(400_000);
  });
});

describe("an end that is done sending", () => {
  const LENGTH = 100_000;

  /** Closes the client's sending side while an answer is on its way, and counts
   *  what of the answer arrives. */
  async function countAnswer(client: TcpConn) {
    const reader = client.readable.getReader();
    const first = required((await reader.read()).value, "The answer has begun");
    await client.writable.close();
    let received = first.length;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return received;
      received += value.length;
    }
  }

  // The answer's end is heard, too: a service that was only told that the other
  // end is done keeps no connection.
  test("gets all of a service's answer", async () => {
    const { client, server } = await connected();
    const surface = connSurface(server);
    surface.write(new Uint8Array(LENGTH));
    expect(await countAnswer(client)).toBe(LENGTH);
  });

  test("gets all that a socket sent, closed or not", async () => {
    for (const close of [false, true]) {
      const { client, server } = await connected();
      const socket = adaptByteStream(server);
      socket.send(new Uint8Array(LENGTH));
      if (close) socket.close();
      expect(await countAnswer(client)).toBe(LENGTH);
    }
  });

  test("gets an answer to what it sent last", async () => {
    const { client, server } = await connected();
    const surface = connSurface(server);
    surface.onData(() => {
      surface.write(new Uint8Array(LENGTH));
    });
    const writer = client.writable.getWriter();
    void writer.write(bytes("all of it, please"));
    void writer.close();
    writer.releaseLock();
    const { heard } = listen(client);
    for (let i = 0; i < 50 && !heard.ended; i++) await soon();
    expect(heard.data.length).toBe(LENGTH);
    expect(heard.ended).toBe(true);
  });
});

describe("a socket that closes", () => {
  test("lets what it sent go out first", async () => {
    const { client, server } = await connected();
    const { heard } = listen(client);
    const socket = adaptByteStream(server);
    socket.send(new Uint8Array(400_000).fill(97));
    socket.close();
    for (let i = 0; i < 50 && !heard.ended; i++) await soon();
    expect(heard.ended).toBe(true);
    expect(heard.data).toBe("a".repeat(400_000));
  });

  test("keeps no connection for what nobody reads", async () => {
    // Too much for the stack, and little enough for it to hold the rest
    for (const length of [1_000_000, 10_000]) {
      const { client, server } = await connected();
      const socket = adaptByteStream(server, 50);
      socket.send(new Uint8Array(length));
      socket.close();
      await soon();
      await soon();

      const { heard } = listen(client);
      await soon();
      expect(heard.ended).toBe(true);
      expect(heard.data.length).toBeLessThan(length);
    }
  });
});
