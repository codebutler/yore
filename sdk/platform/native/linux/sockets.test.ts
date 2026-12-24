import { expect, test } from "bun:test";
import { bindSocketHost } from "../../sockets.ts";
import { linuxSocketHost } from "./sockets.ts";
import { makeProgram } from "../../../system/program/internal/program.ts";
import { connect, connectUdp, listen, listenUdp } from "../../../net/socket.ts";
import {
  programActionKey,
  setPermissionsWorkerTransport,
} from "../../../system/scripting/internal/permissions.ts";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = (value: string) => new TextEncoder().encode(value);
const port = () => 20_000 + Math.floor(Math.random() * 30_000);

test("a program's sockets are the computer's where it has them", async () => {
  const release = bindSocketHost(linuxSocketHost);
  const lifetime = new AbortController();
  const { signal } = lifetime;
  try {
    const at = port();
    const server = listen(at, { signal });
    server.onConnection(({ connection }) => {
      // Sent before the client listens: it must not be lost.
      connection.send(bytes("hello "));
      connection.onData((data) => {
        connection.send(bytes(text(data.bytes).toUpperCase()));
        connection.close();
      });
    });
    const client = await connect("127.0.0.1", at, { signal });
    await Bun.sleep(30);
    let heard = "";
    client.onData((data) => {
      heard += text(data.bytes);
    });
    client.send(bytes("there"));
    const closed = await new Promise<boolean>((resolve) => {
      client.onClose((close) => {
        resolve(close.error);
      });
    });
    expect([heard, closed]).toEqual(["hello THERE", false]);
    expect(() => listen(at)).toThrow();
    server.close();
    await Bun.sleep(20);
    expect(
      await connect("127.0.0.1", at).then(
        () => "open",
        () => "refused",
      ),
    ).toBe("refused");
  } finally {
    lifetime.abort();
    release();
  }
});

test("a datagram is answered through the port it was sent to", async () => {
  const release = bindSocketHost(linuxSocketHost);
  const lifetime = new AbortController();
  const { signal } = lifetime;
  try {
    const at = port();
    const server = listenUdp(at, { signal });
    server.onDatagram((d) => void server.send(d.host, d.port, bytes(`${text(d.bytes)}!`)));
    await Bun.sleep(30);
    const client = await connectUdp("127.0.0.1", at, { signal });
    const answer = new Promise<string>((resolve) => {
      client.onData((data) => {
        resolve(text(data.bytes));
      });
    });
    client.send(bytes("ping"));
    expect(await answer).toBe("ping!");
  } finally {
    lifetime.abort();
    release();
  }
});

test("a program is asked before it reaches this computer, and refused stays out", async () => {
  const release = bindSocketHost(linuxSocketHost);
  // It may use the network, which is another question, and this computer not.
  const caller = { title: "Caller", path: "/Home/Scripts" };
  const forget = setPermissionsWorkerTransport({
    loadPermissions: () =>
      Promise.resolve([
        { appId: programActionKey("internet", caller), value: "always" },
        { appId: programActionKey("local-network", caller), value: "never" },
      ]),
    setPermission: () => Promise.resolve(),
  });
  const lifetime = new AbortController();
  try {
    const at = port();
    let reached = 0;
    listen(at, { signal: lifetime.signal }).onConnection(() => {
      reached += 1;
    });
    const refused = makeProgram(caller);
    for (const host of ["127.0.0.1", "localhost"]) {
      const answer = await connect(host, at, { program: refused }).then(
        () => "connected",
        (error: unknown) => String(error),
      );
      expect(answer).toContain("is not allowed to connect to programs on this computer");
    }
    await Bun.sleep(30);
    expect(reached).toBe(0);
    const shipped = makeProgram({ title: "Telnet", path: "", shipped: true });
    (await connect("127.0.0.1", at, { program: shipped })).close();
    await Bun.sleep(30);
    expect(reached).toBe(1);
  } finally {
    lifetime.abort();
    forget();
    release();
  }
});
