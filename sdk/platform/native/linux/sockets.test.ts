import { expect, test } from "bun:test";
import { connect as connectTcp, createServer } from "node:net";
import { bindSocketHost } from "../../sockets.ts";
import { linuxSocketHost, linuxSockets } from "./sockets.ts";
import { makeProgram } from "../../../system/program/internal/program.ts";
import { connect, connectUdp, listen, listenUdp } from "../../../net/socket.ts";
import {
  programActionKey,
  setPermissionsWorkerTransport,
} from "../../../system/scripting/internal/permissions.ts";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = (value: string) => new TextEncoder().encode(value);
const port = () => 20_000 + Math.floor(Math.random() * 30_000);

/** Another program's client, which reads after `pause` ms: how much it got, and
 *  how it ended. With `ask` it sends that and is done sending. */
function otherClient(at: number, pause: number, ask?: string): Promise<string> {
  return new Promise((resolve) => {
    let got = 0;
    const socket = connectTcp({ host: "127.0.0.1", port: at, allowHalfOpen: true });
    if (ask) socket.end(ask);
    socket.pause();
    setTimeout(() => socket.resume(), pause);
    socket.on("data", (data) => {
      got += data.length;
    });
    socket.on("end", () => {
      socket.end();
      resolve(`${String(got)} and the end`);
    });
    socket.on("error", (error) => {
      resolve(`${String(got)}, then ${error.message}`);
    });
  });
}

// More than the computer itself holds for a connection, and a reader who starts
// after the time the other end has to hang up.
const LONG = 8_000_000;
const LATE_MS = 2500;

test("all that was sent before closing arrives, also at a slow reader", async () => {
  const at = port();
  const stop = linuxSocketHost.listen(at, (socket) => {
    socket.send(new Uint8Array(LONG));
    socket.close();
  });
  try {
    expect(await otherClient(at, LATE_MS)).toBe(`${String(LONG)} and the end`);
  } finally {
    stop();
  }
}, 20_000);

test("a client that is done sending gets its whole answer", async () => {
  const at = port();
  const closes: boolean[] = [];
  const stop = linuxSocketHost.listen(at, (socket) => {
    socket.onData = () => {
      socket.send(new Uint8Array(LONG));
    };
    socket.onClose = (error) => {
      closes.push(error);
      // Too late: it is not sent
      socket.send(bytes("more"));
    };
  });
  try {
    expect(await otherClient(at, LATE_MS, "ask")).toBe(`${String(LONG)} and the end`);
    expect(closes).toEqual([false]);
  } finally {
    stop();
  }
}, 20_000);

test("a reader who takes some all the time gets all, however long it takes", async () => {
  const at = port();
  const limit = 2000;
  const stop = linuxSockets(limit).listen(at, (socket) => {
    socket.onData = () => {
      socket.send(new Uint8Array(40_000_000));
    };
  });
  let got = 0;
  let burst = 0;
  const socket = connectTcp({ host: "127.0.0.1", port: at, allowHalfOpen: true });
  // At most 400 KB in 50 ms
  const reading = setInterval(() => {
    burst = 0;
    socket.resume();
  }, 50);
  try {
    socket.end("ask");
    const start = performance.now();
    socket.on("data", (data) => {
      got += data.length;
      burst += data.length;
      if (burst >= 400_000) socket.pause();
    });
    await new Promise<void>((resolve, reject) => {
      socket.on("end", resolve);
      socket.on("error", reject);
    });
    expect(got).toBe(40_000_000);
    expect(performance.now() - start).toBeGreaterThan(limit);
  } finally {
    clearInterval(reading);
    socket.destroy();
    stop();
  }
}, 60_000);

test("who takes nothing for too long is told that bytes are missing", async () => {
  const at = port();
  const stop = linuxSockets(200).listen(at, (socket) => {
    socket.send(new Uint8Array(LONG));
    socket.close();
  });
  try {
    expect(await otherClient(at, 1500)).toContain("ECONNRESET");
  } finally {
    stop();
  }
}, 20_000);

test("bytes and an end that came before anybody listened are heard", async () => {
  const at = port();
  const server = createServer((socket) => {
    socket.resume();
    socket.end("early");
  });
  await new Promise<void>((resolve) => {
    server.listen(at, "127.0.0.1", resolve);
  });
  try {
    const socket = await linuxSocketHost.connect("127.0.0.1", at);
    await Bun.sleep(100);
    const heard: string[] = [];
    socket.onData = (data) => {
      heard.push(text(data));
    };
    socket.onClose = (error) => {
      heard.push(`closed, error: ${String(error)}`);
    };
    expect(heard).toEqual(["early", "closed, error: false"]);
  } finally {
    server.close();
  }
});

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
