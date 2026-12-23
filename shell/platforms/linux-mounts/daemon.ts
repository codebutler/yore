// `yore-mounts`: the folders of other computers (smb.ts) as folders of this
// one, for every program. A process of its own, because a program that works in
// such a folder waits for whoever serves it: a server that does not answer must
// hold up nothing else of Yore's. The bus starts it with the first server that
// is connected, and it ends when there is none.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  connectDBus,
  sessionBusAddress,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  keptServersFile,
  parseKeptServers,
  serveFileServers,
  writeKeptServers,
} from "../../../sdk/platform/native/linux/file-servers-bus.ts";
import { mountFuse } from "../../../sdk/platform/native/linux/fuse/mount.ts";
import { readText } from "../../../sdk/platform/native/linux/kept-file.ts";
import {
  openSecretService,
  type SecretService,
} from "../../../sdk/platform/native/linux/secret-service.ts";
import type { XdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import { serversFolder } from "../linux-app/folders.ts";
import { keyringPasswords } from "./passwords.ts";
import { createServers, type Protocol } from "./servers.ts";
import { openSmbShare, smbShares } from "./smb.ts";
import { connectTcp } from "./tcp.ts";

/** How long it stays with nothing to do: whoever asked for a server's folders
 *  opens one next. */
const IDLE_MS = 60_000;

/** An address's own computer; one of numbers stands in brackets there. */
const hostOf = (host: string) => host.replace(/^\[(.*)\]$/, "$1");

const smb: Protocol = {
  open: ({ host, port, folder }, login) =>
    openSmbShare({ host: hostOf(host), port, login }, folder, connectTcp),
  folders: ({ host, port }, login) => smbShares({ host: hostOf(host), port, login }, connectTcp),
};

/** Runs until `ended` aborts, or nothing is left to do. */
export async function runMounts(options: {
  readonly folders: XdgFolders;
  /** What reads the mounts' requests (fuse/reader.c). */
  readonly library: string;
  readonly ended: AbortSignal;
}): Promise<void> {
  const { folders, ended } = options;
  const folder = serversFolder(folders);
  if (!folder) throw new Error("XDG_RUNTIME_DIR is not set: there is no session");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // What one that was killed left behind.
  for (const name of readdirSync(folder))
    spawnSync("fusermount3", ["-u", "-z", "-q", "--", join(folder, name)], { stdio: "ignore" });

  const bus = await connectDBus(sessionBusAddress());
  const file = keptServersFile(folders.config);
  let secrets: SecretService | null = null;
  let served: Awaited<ReturnType<typeof serveFileServers>> = null;
  let over = () => {};
  const isOver = new Promise<void>((done) => {
    over = done;
  });
  let idle: ReturnType<typeof setTimeout> | null = null;
  let calls = 0;
  const rest = () => {
    if (idle) clearTimeout(idle);
    idle = calls || !servers.isIdle() ? null : setTimeout(over, IDLE_MS);
  };
  const servers = createServers({
    protocols: { smb },
    passwords: keyringPasswords(() => Promise.resolve((secrets ??= openSecretService(bus)))),
    folder,
    mount: (path, name, serve) => mountFuse(path, name, serve, options.library),
    readKept: () => parseKeptServers(readText(file)),
    writeKept: (kept) => {
      writeKeptServers(file, kept);
    },
    changed: () => {
      served?.changed();
      rest();
    },
  });
  const counted = async <T>(work: Promise<T>): Promise<T> => {
    calls++;
    rest();
    try {
      return await work;
    } finally {
      calls--;
      rest();
    }
  };
  try {
    served = await serveFileServers(bus, {
      read: () => servers.read(),
      folders: (address, login) => counted(servers.folders(address, login)),
      connect: (address, login) => counted(servers.connect(address, login)),
      disconnect: (id) => counted(servers.disconnect(id)),
      forget: (id) => counted(servers.forget(id)),
    });
    if (!served) throw new Error("Another yore-mounts runs in this session");
    rest();
    if (ended.aborted) over();
    ended.addEventListener("abort", over);
    await isOver;
  } finally {
    if (idle) clearTimeout(idle);
    served?.stop();
    await servers.dispose();
    (secrets as SecretService | null)?.dispose();
    bus.close();
  }
}

/** `yore-mounts`, run by the shared Bun beside its libraries. */
export async function main(folders: XdgFolders, lib: string): Promise<void> {
  const ended = new AbortController();
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(signal, () => {
      ended.abort();
    });
  let status = 0;
  try {
    await runMounts({ folders, library: join(lib, "libyore-fuse.so"), ended: ended.signal });
  } catch (error) {
    console.error("[yore-mounts]", error instanceof Error ? error.message : error);
    status = 1;
  }
  // A connection still winding down does not keep it.
  process.exit(status);
}
