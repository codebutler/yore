// Against a real bus where the machine has one to run (`dbus-daemon`).
import { afterAll, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connectDBus,
  openBus,
  sessionBusAddress,
  socketPath,
  type DBusConnection,
} from "./connection.ts";
import {
  decodeMessage,
  encodeMessage,
  MESSAGE,
  messageSize,
  Variant,
  type DBusMessage,
  type DBusValue,
} from "./wire.ts";

test("the bus's address is read from what the session gives", () => {
  expect(socketPath("tcp:host=x;unix:path=/run/user/1000/bus,guid=ab")).toBe("/run/user/1000/bus");
  expect(socketPath("unix:abstract=/tmp/dbus%2dx")).toBe("\0/tmp/dbus-x");
  expect(sessionBusAddress({ XDG_RUNTIME_DIR: "/run/user/7" })).toBe("unix:path=/run/user/7/bus");
  expect(() => sessionBusAddress({})).toThrow();
  expect(() => socketPath("tcp:host=x")).toThrow();
});

test("who opens the session's bus where there is none is told so by the promise", async () => {
  const opened = openBus(() => sessionBusAddress({}));
  expect(await opened.catch(String)).toContain("There is no session bus here");
});

test("what a service says as soon as it is asked is heard", async () => {
  const folder = mkdtempSync(join(tmpdir(), "bus-"));
  // A bus that is busy: it answers nothing until `Go`, and then all at once,
  // with the signal behind.
  const server = createServer((socket) => {
    let bytes = Buffer.alloc(0);
    let isIn = false;
    const out: Uint8Array[] = [];
    let serial = 0;
    const say = (message: Omit<DBusMessage, "serial">) =>
      out.push(encodeMessage({ ...message, serial: ++serial }));
    socket.on("error", () => {});
    socket.on("data", (more: Buffer) => {
      bytes = Buffer.concat([bytes, more]);
      if (!isIn) {
        const begin = bytes.indexOf("BEGIN\r\n");
        if (begin < 0) {
          socket.write("OK 00\r\n");
          return;
        }
        isIn = true;
        bytes = bytes.subarray(begin + 7);
      }
      for (let size; (size = messageSize(bytes)) !== null && bytes.length >= size; ) {
        const { member, serial: asked } = decodeMessage(bytes.subarray(0, size));
        bytes = bytes.subarray(size);
        const answer = member === "Hello" ? ":1.7" : member === "GetNameOwner" ? ":1.4" : undefined;
        say({
          type: MESSAGE.reply,
          sender: "org.freedesktop.DBus",
          replySerial: asked,
          ...(answer && { signature: "s", body: [answer] }),
        });
        if (member === "Go")
          for (const sender of [":1.4", ":1.5"])
            say({
              type: MESSAGE.signal,
              path: "/",
              interface: "org.x.Service",
              member: "Came",
              sender,
              signature: "s",
              body: [sender],
            });
        if (member === "Hello" || member === "Go") socket.write(Buffer.concat(out.splice(0)));
      }
    });
  });
  const path = join(folder, "bus");
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const bus = await connectDBus(`unix:path=${path}`);
  const heard: DBusValue[] = [];
  bus.subscribe({ sender: "org.x.Service", interface: "org.x.Service" }, ({ body = [] }) => {
    heard.push(body[0] ?? "");
  });
  await bus.call({
    destination: "org.x.Service",
    path: "/",
    interface: "org.x.Service",
    member: "Go",
  });
  // And nobody else is.
  expect(heard).toEqual([":1.4"]);
  bus.close();
  server.close();
  rmSync(folder, { recursive: true });
});

test("an open file goes with the first byte of the answer it is in", async () => {
  const folder = mkdtempSync(join(tmpdir(), "bus-"));
  let bytes = Buffer.alloc(0);
  let begun = 0;
  const answered = Promise.withResolvers<{ at: number; answer: DBusMessage }>();
  const server = createServer((socket) => {
    let serial = 0;
    socket.on("error", () => {});
    socket.on("data", (more: Buffer) => {
      bytes = Buffer.concat([bytes, more]);
      if (!begun) {
        const begin = bytes.indexOf("BEGIN\r\n");
        if (begin < 0) {
          const asks = bytes.includes("NEGOTIATE_UNIX_FD");
          socket.write(asks ? "AGREE_UNIX_FD\r\n" : "OK 00\r\n");
          return;
        }
        begun = begin + 7;
      }
      for (;;) {
        const left = bytes.subarray(begun);
        const size = messageSize(left);
        if (size === null || left.length < size) return;
        const message = decodeMessage(left.subarray(0, size));
        if (message.type === MESSAGE.reply) answered.resolve({ at: begun, answer: message });
        begun += size;
        if (message.type !== MESSAGE.call) continue;
        const says: Omit<DBusMessage, "serial">[] = [
          {
            type: MESSAGE.reply,
            sender: "org.freedesktop.DBus",
            replySerial: message.serial,
            signature: "s",
            body: [":1.7"],
          },
        ];
        if (message.member === "Go")
          says.push({
            type: MESSAGE.call,
            sender: ":1.4",
            path: "/",
            interface: "org.x.Service",
            member: "Open",
          });
        for (const each of says) socket.write(encodeMessage({ ...each, serial: ++serial }));
      }
    });
  });
  const path = join(folder, "bus");
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const given: [number, number][] = [];
  const bus = await connectDBus(`unix:path=${path}`, (to) => ({
    socket: connect({ path: to }),
    take: () => null,
    give: (file, at) => void given.push([file, at]),
  }));
  bus.serve("/", [
    { name: "org.x.Service", methods: { Open: { in: "", out: "sh", call: () => ["it", 40] } } },
  ]);
  await bus.call({
    destination: "org.x.Service",
    path: "/",
    interface: "org.x.Service",
    member: "Go",
  });
  const { at, answer } = await answered.promise;
  expect(given).toEqual([[40, at]]);
  expect(answer.fileCount).toBe(1);
  expect(answer.body).toEqual(["it", 0]);
  bus.close();
  server.close();
  rmSync(folder, { recursive: true });
});

let daemon: ChildProcess | null = null;
const open: DBusConnection[] = [];
afterAll(() => {
  for (const each of open) each.close();
  daemon?.kill();
});

/** A bus of the test's own; null where none can be run. */
async function startBus(): Promise<string | null> {
  const started = spawn("dbus-daemon", [
    "--session",
    `--address=unix:path=${join(tmpdir(), `yore-bus-${String(process.pid)}`)}`,
    "--print-address",
    "--nofork",
  ]);
  daemon = started;
  return new Promise((resolve) => {
    started.once("error", () => {
      resolve(null);
    });
    started.stdout.once("data", (bytes: Buffer) => {
      resolve(bytes.toString().trim());
    });
    started.once("exit", () => {
      resolve(null);
    });
  });
}
const address = await startBus();

test.skipIf(address === null)("two programs call, answer and signal each other", async () => {
  const [server, client] = await Promise.all([
    connectDBus(address ?? ""),
    connectDBus(address ?? ""),
  ]);
  open.push(server, client);
  let volume: DBusValue = 3;
  const heard: DBusValue[] = [];
  server.serve("/org/yore/Test", [
    {
      name: "org.yore.Test",
      methods: {
        Join: { in: "as", out: "s", call: ([words]) => [(words as string[]).join(" ")] },
        Later: {
          in: "",
          out: "u",
          async call() {
            await Bun.sleep(20);
            return [7];
          },
        },
        Fail: {
          in: "",
          out: "",
          call() {
            throw new Error("not today");
          },
        },
      },
      properties: {
        Volume: {
          signature: "u",
          read: () => volume,
          write(value) {
            volume = value;
          },
        },
      },
      signals: { Rang: "s" },
    },
  ]);
  expect(await server.own("org.yore.Test")).toBe(true);
  expect(await client.own("org.yore.Test")).toBe(false);

  const at = { destination: "org.yore.Test", path: "/org/yore/Test", interface: "org.yore.Test" };
  const words = Array.from({ length: 20_000 }, (_, i) => String(i));
  const [joined, later] = await Promise.all([
    client.call({ ...at, member: "Join", signature: "as", body: [words] }),
    client.call({ ...at, member: "Later" }),
  ]);
  expect([joined, later]).toEqual([[words.join(" ")], [7]]);
  const failure = (member: string, signature = "", body: readonly DBusValue[] = []) =>
    client.call({ ...at, member, signature, body }).then(
      () => "answered",
      (error: unknown) => String(error),
    );
  const log = console.error;
  console.error = () => {};
  expect(await failure("Fail")).toContain("not today");
  console.error = log;
  expect(await failure("Missing")).toContain("No Missing at /org/yore/Test");
  expect(await failure("Join", "s", ["x"])).toContain('takes "as"');

  const properties = { ...at, interface: "org.freedesktop.DBus.Properties" };
  await client.call({
    ...properties,
    member: "Set",
    signature: "ssv",
    body: ["org.yore.Test", "Volume", new Variant("u", 9)],
  });
  expect(
    await client.call({
      ...properties,
      member: "GetAll",
      signature: "s",
      body: ["org.yore.Test"],
    }),
  ).toEqual([new Map([["Volume", new Variant("u", 9)]])]);
  const [xml] = await client.call({
    ...at,
    interface: "org.freedesktop.DBus.Introspectable",
    member: "Introspect",
  });
  expect(xml).toContain('<property name="Volume" type="u" access="readwrite"/>');

  const stop = client.subscribe({ interface: "org.yore.Test", member: "Rang" }, (message) => {
    heard.push(message.body?.[0] ?? "");
  });
  await client.call({ ...at, member: "Later" });
  server.emit("/org/yore/Test", "org.yore.Test", "Rang", { signature: "s", body: ["once"] });
  await client.call({ ...at, member: "Later" });
  stop();
  server.emit("/org/yore/Test", "org.yore.Test", "Rang", { signature: "s", body: ["twice"] });
  await client.call({ ...at, member: "Later" });
  expect(heard).toEqual(["once"]);

  // A signal said to be another's is not heard, though it reaches us.
  const stranger = await connectDBus(address ?? "");
  open.push(stranger);
  const ring = async (from: DBusConnection, word: string) => {
    from.emit("/org/yore/Test", "org.yore.Test", "Rang", { signature: "s", body: [word] });
    await from.call({ ...at, member: "Later" });
    await client.call({ ...at, member: "Later" });
  };
  const from: DBusValue[] = [];
  const all: DBusValue[] = [];
  const rang = { interface: "org.yore.Test", member: "Rang" };
  const stops = [
    client.subscribe(rang, ({ body = [] }) => void all.push(body[0] ?? "")),
    client.subscribe({ ...rang, sender: "org.yore.Test" }, ({ body = [] }) => {
      from.push(body[0] ?? "");
    }),
    client.subscribe({ ...rang, sender: "org.yore.Later" }, ({ body = [] }) => {
      if (typeof body[0] === "string") from.push(`later ${body[0]}`);
    }),
  ];
  await client.call({ ...at, member: "Later" });
  await ring(stranger, "forged");
  await ring(server, "real");
  // The name's next owner is heard from when it has it.
  await stranger.own("org.yore.Later");
  await ring(stranger, "owned");
  for (const each of stops) each();
  expect(all).toEqual(["forged", "real", "owned"]);
  expect(from).toEqual(["real", "later owned"]);

  const ended = new Promise<void>((resolve) => {
    client.onLost(resolve);
  });
  daemon?.kill();
  await ended;
  expect(await failure("Later")).toContain("closed");
});
