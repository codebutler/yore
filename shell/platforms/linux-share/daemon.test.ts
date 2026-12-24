// The file server as systemd starts it: with a socket that listens already, the
// description Yore writes, and a computer that comes over TCP.
import { afterEach, beforeEach, expect, test as anywhere } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writePrivately } from "../../../sdk/platform/native/linux/folder-sharing.ts";
import { openedElsewhere } from "../../../sdk/platform/native/linux/listening-fixture.ts";
import type { ListeningWorker } from "../../../sdk/platform/native/linux/listening.ts";
import { ntPasswordHash } from "../../../sdk/system/smb/internal/ntlm.ts";
import {
  connectSmbClient,
  type SmbByteStream,
} from "../../../sdk/system/smb/internal/smb-client.ts";
import { serveShares } from "./daemon.ts";
import type { SharingDescription } from "./description.ts";

const test = anywhere.skipIf(process.platform !== "linux");

let root = "";
let file = "";
let stop: () => Promise<void> = () => Promise.resolve();
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "yore-daemon-")));
  file = join(root, "run/yore/sharing.json");
  mkdirSync(join(root, "Papers"));
  writeFileSync(join(root, "Papers/note.txt"), "a note");
  mkdirSync(join(root, ".keys/Papers"), { recursive: true });
  writeFileSync(join(root, ".keys/Papers/id"), "secret");
});
afterEach(async () => {
  await stop();
  rmSync(root, { recursive: true, force: true });
});

/** Shares what is at these names in `root`, each by its own name. */
function share(...names: string[]): void {
  writePrivately(file, {
    computer: "Yore",
    folders: names.map((name) => ({ name, path: join(root, name), change: true })),
    network: {
      user: "Ada",
      password: Buffer.from(ntPasswordHash("correct horse")).toString("hex"),
    },
    machines: false,
  } satisfies SharingDescription);
}

/** Starts the server, and comes to it with the password. */
async function visit() {
  const listening = openedElsewhere();
  const ended = new AbortController();
  const served = serveShares({
    kind: "network",
    sockets: [listening.socket],
    worker: new Worker(
      new URL("../../../sdk/platform/native/linux/listening-worker.ts", import.meta.url),
      { type: "module" },
    ) as unknown as ListeningWorker,
    file,
    ended: ended.signal,
  });
  stop = async () => {
    ended.abort();
    await served;
    listening.close();
  };
  return connectSmbClient({
    host: "127.0.0.1",
    serverName: "YORE",
    credentials: { kind: "user", user: "Ada", password: "correct horse" },
    forceDialect: "smb2",
    connectTcp: () =>
      new Promise((resolve, reject) => {
        const socket = connect(listening.port, "127.0.0.1");
        const stream: SmbByteStream = {
          onData: null,
          onClose: null,
          send: (bytes) => void socket.write(bytes),
          close: () => void socket.end(),
        };
        socket.on("connect", () => {
          resolve(stream);
        });
        socket.on("data", (bytes: Buffer) => stream.onData?.(new Uint8Array(bytes)));
        socket.on("close", (hadError) => stream.onClose?.(hadError));
        socket.on("error", reject);
      }),
  });
}

const isRefused = (asked: Promise<unknown>) =>
  asked.then(
    () => false,
    () => true,
  );

test("a hidden folder is not served, also when a link leads to it", async () => {
  symlinkSync(join(root, "Papers"), join(root, "given"));
  symlinkSync(join(root, ".keys/Papers"), join(root, "taken"));
  share("given", "taken", ".keys");
  const session = await visit();
  expect((await session.listShares()).map(({ name }) => name)).toEqual(["given", "IPC$"]);
  expect(await isRefused(session.connectShare("taken"))).toBe(true);
  expect(await isRefused(session.connectShare(".keys"))).toBe(true);
  const given = await session.connectShare("given");
  expect(new TextDecoder().decode(await given.readAll("note.txt"))).toBe("a note");
});

test("a shared folder that leads to a hidden one later is served no more", async () => {
  mkdirSync(join(root, "Work"));
  renameSync(join(root, "Papers"), join(root, "Work/Papers"));
  symlinkSync(join(root, "Work/Papers"), join(root, "given"));
  share("given");
  const session = await visit();
  const given = await session.connectShare("given");
  expect((await given.listDir("")).map(({ name }) => name)).toContain("note.txt");

  // Without a word to the server: the folder above it becomes a link.
  renameSync(join(root, "Work"), join(root, "Old Work"));
  symlinkSync(join(root, ".keys"), join(root, "Work"));
  expect(await isRefused(given.listDir(""))).toBe(true);
  expect(await isRefused(given.readAll("id"))).toBe(true);

  // It looks again when what is shared is written anew.
  share("given");
  let names: string[] = ["given"];
  for (let i = 0; i < 200 && names.includes("given"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    names = (await session.listShares()).map(({ name }) => name);
  }
  expect(names).toEqual(["IPC$"]);
});
