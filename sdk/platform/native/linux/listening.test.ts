// The way of a connection from a listening socket that was opened by somebody
// else, through the thread that takes it, to one that reads and writes.
import { dlopen } from "bun:ffi";
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { connect } from "node:net";
import { type Connection, listenOn, type ListeningWorker, ownPlace } from "./listening.ts";

const LOOPBACK = [127, 0, 0, 1];
const [AF_INET, SOCK_STREAM, SHUT_RDWR] = [2, 1, 2];

/** A listening socket by its number, as systemd gives one. */
function openedElsewhere(): { socket: number; port: number; close(): void } {
  const { symbols } = dlopen("libc.so.6", {
    socket: { args: ["i32", "i32", "i32"], returns: "i32" },
    bind: { args: ["i32", "ptr", "u32"], returns: "i32" },
    listen: { args: ["i32", "i32"], returns: "i32" },
    shutdown: { args: ["i32", "i32"], returns: "i32" },
    close: { args: ["i32"], returns: "i32" },
  });
  const socket = symbols.socket(AF_INET, SOCK_STREAM, 0);
  const address = new Uint8Array(16);
  address[0] = AF_INET;
  address.set(LOOPBACK, 4);
  expect(symbols.bind(socket, address, address.length)).toBe(0);
  expect(symbols.listen(socket, 8)).toBe(0);
  const close = (): void => {
    // The thread that waits at it is told: a wait has no end of its own.
    symbols.shutdown(socket, SHUT_RDWR);
    symbols.close(socket);
  };
  return { socket, port: ownPlace(socket)?.port ?? 0, close };
}

test.skipIf(process.platform !== "linux")(
  "what waits at a socket somebody else opened is read, and answered",
  async () => {
    const listening = openedElsewhere();
    const worker = new Worker(new URL("./listening-worker.ts", import.meta.url), {
      type: "module",
    }) as unknown as ListeningWorker;
    const taken: Connection[] = [];
    const failed: string[] = [];
    const stop = listenOn([listening.socket], worker, {
      connection(connection) {
        taken.push(connection);
        connection.socket.on("data", (bytes) => {
          connection.socket.end(`${bytes.toString()} yourself`);
        });
      },
      datagram() {},
      failed: (reason) => void failed.push(reason),
    });
    try {
      const answer = await new Promise<string>((resolve, reject) => {
        let said = "";
        const client = connect(listening.port, "127.0.0.1");
        client.on("data", (bytes) => {
          said += bytes.toString();
        });
        client.on("end", () => {
          resolve(said);
        });
        client.on("error", reject);
        client.write("hello");
      });
      expect(answer).toBe("hello yourself");
      expect(failed).toEqual([]);
      expect(taken.map(({ from, to }) => [from.address, to])).toEqual([
        ["127.0.0.1", { address: "127.0.0.1", port: listening.port }],
      ]);
    } finally {
      stop();
      listening.close();
    }
  },
);

test.skipIf(process.platform !== "linux")(
  "who may not in is hung up on at once, and leaves nothing open",
  async () => {
    const listening = openedElsewhere();
    const worker = new Worker(new URL("./listening-worker.ts", import.meta.url), {
      type: "module",
    }) as unknown as ListeningWorker;
    let taken = 0;
    const stop = listenOn([listening.socket], worker, {
      admits: () => false,
      connection: () => void taken++,
      datagram() {},
      failed() {},
    });
    const turnedAway = () =>
      new Promise<void>((resolve) => {
        const client = connect(listening.port, "127.0.0.1");
        client.on("error", () => {});
        client.on("close", () => {
          resolve();
        });
        client.resume();
      });
    const open = () => readdirSync("/proc/self/fd").length;
    try {
      await turnedAway();
      const before = open();
      for (let i = 0; i < 50; i++) await turnedAway();
      // (A few of anything else in this process.)
      expect(open()).toBeLessThan(before + 10);
      expect(taken).toBe(0);
    } finally {
      stop();
      listening.close();
    }
  },
);
