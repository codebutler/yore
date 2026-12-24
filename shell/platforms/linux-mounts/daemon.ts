// `yore-mounts`: the folders of other computers, and of phones and cameras, as
// folders of this one, for every program. A process of its own, because a
// program that works in such a folder waits for whoever serves it: a server that
// does not answer must hold up nothing else of Yore's. The bus starts it with
// the first server that is connected or the first phone that is plugged in, and
// it ends when there is none.
import { spawnSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { existsSync, mkdirSync, readdirSync, renameSync, watch, type FSWatcher } from "node:fs";
import { isIP, type Socket } from "node:net";
import { basename, join } from "node:path";
import { addressOfName } from "../../../sdk/platform/native/linux/avahi.ts";
import { keepOutOfDumps } from "../../../sdk/platform/native/linux/core-dumps.ts";
import {
  connectDBus,
  sessionBusAddress,
  systemBusAddress,
  type DBusConnection,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  keptServersFile,
  parseKeptServers,
  serveFileServers,
  writeKeptServers,
} from "../../../sdk/platform/native/linux/file-servers-bus.ts";
import { mountFuse } from "../../../sdk/platform/native/linux/fuse/mount.ts";
import { readText } from "../../../sdk/platform/native/linux/kept-file.ts";
import { reasonOf } from "../../../sdk/platform/native/linux/keyring.ts";
import { guardKeyrings, keyringFolder } from "../../../sdk/platform/native/linux/keyring-files.ts";
import {
  openSecretService,
  type SecretService,
} from "../../../sdk/platform/native/linux/secret-service.ts";
import {
  fileDevices,
  openPipes,
  type FileDevice,
} from "../../../sdk/platform/native/linux/usb/devices.ts";
import { YoreError } from "../../../sdk/std/errors.ts";
import type { Pipes } from "./mtp-client.ts";
import { openMtpDevice } from "./mtp.ts";
import type { ServerAddress } from "../../../sdk/platform/file-servers.ts";
import { nameToUser } from "../../../sdk/platform/real-files.ts";
import type { XdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import { serversFolder } from "../linux-app/folders.ts";
import { busNotices } from "../linux-app/notices.ts";
import { keyringPasswords } from "./passwords.ts";
import { createServers, type Login, type Protocol, type RemoteFolder } from "./servers.ts";
import type { SayAside } from "./replace.ts";
import { openSftpFolder, sftpFolders, type SftpServer } from "./sftp.ts";
import { openSmbShare, smbShares, type ConnectTcp } from "./smb.ts";
import { copyInto, keepLeft, leftIn, type KeepUnsent } from "./staged.ts";
import { connectTcp } from "./tcp.ts";
import { openWebFolder, webFolders, type WebServer } from "./webdav.ts";

/** How long it stays with nothing to do: whoever asked for a server's folders
 *  opens one next. */
const IDLE_MS = 60_000;

/** How long a login takes at most to have a desktop that shows notices. */
const DESKTOP_MS = 120_000;

/** An address's own computer; one of numbers stands in brackets there. */
const hostOf = (host: string) => host.replace(/^\[(.*)\]$/, "$1");

/** The address of a computer that only Avahi knows by its name; null for one
 *  that is found as every program finds it, or not at all. */
type FindName = (host: string) => Promise<string | null>;

const findName =
  (system: () => Promise<DBusConnection>): FindName =>
  async (host) => {
    // `nas` is `nas.local` where no name server knows it.
    const name = host.includes(".") ? host : `${host}.local`;
    if (isIP(host) || !name.endsWith(".local")) return null;
    try {
      await lookup(host);
      return null;
    } catch {
      return addressOfName(await system(), name).catch(() => null);
    }
  };

const smb = (sayAside: SayAside, find: FindName): Protocol => {
  const tcp: ConnectTcp = async (host, port) => connectTcp((await find(host)) ?? host, port);
  return {
    open: ({ host, port, folder }, login) =>
      openSmbShare({ host: hostOf(host), port, login }, folder, tcp, sayAside),
    folders: ({ host, port }, login) => smbShares({ host: hostOf(host), port, login }, tcp),
  };
};

/** `asks`: a folder that only this user can enter. */
const sftp = (asks: string, find: FindName): Protocol => {
  const server = ({ host, port, user }: ServerAddress, login: Login): SftpServer => ({
    host: hostOf(host),
    address: () => find(host),
    port,
    user: login?.user || user,
    // (A login may be only a yes to the server's key.)
    password: login?.password || null,
    trust: login?.trust ?? "",
  });
  return {
    hasKeys: true,
    hasTop: true,
    open: (address, login) => openSftpFolder(server(address, login), address.folder, asks),
    folders: (address, login) => sftpFolders(server(address, login), asks),
  };
};

/** `scratch`: where a file that is written to is until it is sent. */
const web = (scratch: string, unsent: KeepUnsent, sayAside: SayAside, find: FindName): Protocol => {
  const server = ({ kind, host, port }: ServerAddress, login: Login): WebServer => ({
    secure: kind === "davs",
    host: hostOf(host),
    port,
    login,
    address: () => find(host),
  });
  return {
    hasTop: true,
    open: (address, login) =>
      openWebFolder(server(address, login), address.folder, scratch, unsent, sayAside),
    folders: (address, login) => webFolders(server(address, login)),
  };
};

/** The device's pipes, as the client wants them. */
function pipesOf(socket: Socket): Pipes {
  const pipes: Pipes = {
    onData: null,
    onClose: null,
    send(piece, ends) {
      const head = new Uint8Array(4);
      new DataView(head.buffer).setUint32(0, (piece.length | (ends ? 0x80000000 : 0)) >>> 0, true);
      return new Promise((resolve, reject) => {
        socket.write(Buffer.concat([head, piece]), (error) => {
          if (error) reject(new YoreError("It was unplugged", "ENOTCONN", { cause: error }));
          else resolve();
        });
      });
    },
    close() {
      socket.destroy();
    },
  };
  socket.on("data", (bytes: Uint8Array) => pipes.onData?.(bytes));
  socket.on("error", () => {});
  socket.on("close", () => pipes.onClose?.());
  return pipes;
}

/** The phones and cameras that are plugged in; `gone` when one is no more. */
function pluggedDevices(
  library: string,
  scratch: string,
  unsent: KeepUnsent,
  sayAside: SayAside,
  gone: () => void,
) {
  let devices: readonly FileDevice[] = [];
  const watches = new Map<string, FSWatcher>();
  const forget = (node: string) => {
    watches.get(node)?.close();
    watches.delete(node);
  };
  return {
    list() {
      devices = fileDevices();
      for (const node of watches.keys())
        if (!devices.some((each) => each.node === node)) forget(node);
      for (const { node } of devices)
        if (!watches.has(node))
          try {
            // (Its file goes with it.)
            const watcher = watch(node, () => {
              if (existsSync(node)) return;
              forget(node);
              gone();
            });
            watcher.on("error", () => {});
            watches.set(node, watcher);
          } catch {
            // It went already; the next look tells.
          }
      return devices;
    },
    open(id: string): RemoteFolder {
      const device = devices.find((each) => each.id === id);
      if (!device) throw new YoreError("It was unplugged", "ENODEV");
      return openMtpDevice(() => pipesOf(openPipes(device, library)), scratch, unsent, sayAside);
    },
    dispose() {
      for (const node of watches.keys()) forget(node);
    },
  };
}

/** Resolves once `name` is somebody's on the bus. */
async function whenOnBus(bus: DBusConnection, name: string, within: number): Promise<void> {
  const [service, path] = ["org.freedesktop.DBus", "/org/freedesktop/DBus"];
  const until = Date.now() + within;
  for (;;) {
    const [is] = await bus.call({
      destination: service,
      path,
      interface: service,
      member: "NameHasOwner",
      signature: "s",
      body: [name],
    });
    if (is === true) return;
    if (Date.now() > until) throw new Error(`${name} is not there`);
    await new Promise((next) => setTimeout(next, 1000));
  }
}

/** Runs until `ended` aborts, or nothing is left to do. */
export async function runMounts(options: {
  readonly folders: XdgFolders;
  /** What reads the mounts' requests (fuse/reader.c). */
  readonly library: string;
  /** What carries a device's pipes (usb/bulk.c). */
  readonly usb: string;
  readonly ended: AbortSignal;
}): Promise<void> {
  const { folders, ended } = options;
  const folder = serversFolder(folders);
  if (!folder) throw new Error("XDG_RUNTIME_DIR is not set: there is no session");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const scratch = join(folders.cache, "yore/sending");
  mkdirSync(scratch, { recursive: true, mode: 0o700 });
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
  let idle: ReturnType<typeof setTimeout> | undefined;
  let calls = 0;
  const rest = () => {
    clearTimeout(idle);
    idle = calls || !servers.isIdle() ? undefined : setTimeout(over, IDLE_MS);
  };
  let systemBus: Promise<DBusConnection> | null = null;
  const find = findName(() => (systemBus ??= connectDBus(systemBusAddress())));
  const notices = busNotices(() => Promise.resolve(bus), { id: "filer", name: "File servers" });
  const called = (path: string) => nameToUser(basename(path));
  /** A hidden name would hide it from the user, too. */
  const keep = (path: string, name: string) =>
    copyInto(folders.user.downloads, called(path).replace(/^\.+/, "") || "File", name);
  /** Puts it into Downloads, and tells the user where it is either way. */
  const keepAndTell = async (path: string, name: string, title: string, isWhole: boolean) => {
    const doubt = isWhole ? "" : " It may be incomplete.";
    try {
      const kept = await keep(path, name);
      notices.show(
        `A copy is in ${basename(folders.user.downloads)}, as “${basename(kept)}”.${doubt}`,
        {
          title,
          timeout: 0,
        },
      );
    } catch (why) {
      const said = why instanceof Error ? why.message : String(why);
      notices.show(`A copy is in ${name}.${doubt} Couldn’t move it to Downloads: ${said}`, {
        title,
        timeout: 0,
      });
      throw why;
    }
  };
  const unsent: KeepUnsent = async (path, name, error) => {
    console.warn("[yore-mounts] a file was not taken:", path, String(error));
    // Nobody would see the notice. The next start keeps it, and says so.
    if (ended.aborted) throw new Error("the session is over");
    await keepAndTell(path, name, `Couldn’t save “${called(path)}”`, true);
  };
  const sayAside: SayAside = (path, aside) => {
    notices.show(`The earlier file is now called “${called(aside)}”.`, {
      title: `“${called(path)}” was renamed`,
      timeout: 0,
    });
  };
  const devices = pluggedDevices(options.usb, scratch, unsent, sayAside, () => {
    void servers.lookForDevices().catch(() => {});
  });
  const passwords = keyringPasswords(() =>
    Promise.resolve(
      (secrets ??= openSecretService(
        bus,
        undefined,
        guardKeyrings(keyringFolder(folders.data)).saving,
      )),
    ),
  );
  const servers = createServers({
    devices,
    protocols: {
      smb: smb(sayAside, find),
      sftp: sftp(folder, find),
      davs: web(scratch, unsent, sayAside, find),
      dav: web(scratch, unsent, sayAside, find),
    },
    passwords: {
      ...passwords,
      async keep(address, user, password) {
        try {
          await passwords.keep(address, user, password);
        } catch (error) {
          // The user wants it remembered, and the folder opens all the same.
          notices.show(reasonOf(error), { title: "Password Not Saved" });
          throw error;
        }
      },
    },
    folder,
    mount: (path, name, serve) => mountFuse(path, name, serve, options.library),
    readKept: () => {
      try {
        return parseKeptServers(readText(file));
      } catch (error) {
        // Nobody can read it. It is begun anew, and this one kept beside it.
        console.warn(`[yore-mounts] ${file} is damaged:`, String(error));
        try {
          renameSync(file, `${file}.damaged`);
        } catch (moving) {
          console.warn(`[yore-mounts] ${file} stays where it is:`, String(moving));
        }
        return [];
      }
    },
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
      lookForDevices: () => counted(servers.lookForDevices()),
      connect: (address, login) => counted(servers.connect(address, login)),
      disconnect: (id) => counted(servers.disconnect(id)),
      forget: (id) => counted(servers.forget(id)),
    });
    if (!served) throw new Error("Another yore-mounts runs in this session");
    // What one that was killed left behind. (Nobody has connected yet, so none of
    // it is ours.)
    const left = leftIn(scratch);
    if (left.length)
      void counted(
        whenOnBus(bus, "org.freedesktop.Notifications", DESKTOP_MS).then(() =>
          keepLeft(scratch, left, (path, name) =>
            keepAndTell(path, name, `Couldn’t save “${called(path)}”`, false),
          ),
        ),
      ).catch((error: unknown) => {
        console.warn("[yore-mounts] unsent files wait in", scratch, String(error));
      });
    rest();
    if (ended.aborted) over();
    ended.addEventListener("abort", over);
    await isOver;
  } finally {
    clearTimeout(idle);
    served?.stop();
    devices.dispose();
    await servers.dispose();
    (secrets as SecretService | null)?.dispose();
    bus.close();
    const system = await (systemBus as Promise<DBusConnection> | null)?.catch(() => null);
    system?.close();
  }
}

/** `yore-mounts`, run by the shared Bun beside its libraries. */
export async function main(folders: XdgFolders, lib: string): Promise<void> {
  // The servers' passwords come through here.
  keepOutOfDumps();
  const ended = new AbortController();
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(signal, () => {
      ended.abort();
    });
  let status = 0;
  try {
    await runMounts({
      folders,
      library: join(lib, "libyore-fuse.so"),
      usb: join(lib, "libyore-usb.so"),
      ended: ended.signal,
    });
  } catch (error) {
    console.error("[yore-mounts]", error instanceof Error ? error.message : error);
    status = 1;
  }
  // A connection still winding down does not keep it.
  process.exit(status);
}
