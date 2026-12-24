// `yore-share`: gives the folders the user shares to other computers, as Windows
// does (SMB). systemd listens for it, starts it when somebody comes, and it
// leaves again when nobody has been there for a while.
//
// It runs twice, each a process of its own. `network` is for the computers on
// the network: SMB2 and newer, with a name and a password. `machines` is for
// the machines this computer runs, on their bridge alone: also SMB1, and the
// names old Windows looks for, without a password.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { networkInterfaces, userInfo } from "node:os";
import type { Socket } from "node:net";
import { keepOutOfDumps } from "../../../sdk/platform/native/linux/core-dumps.ts";
import {
  connectDBus,
  systemBusAddress,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  connectedFile,
  watchFile,
  writePrivately,
} from "../../../sdk/platform/native/linux/folder-sharing.ts";
import {
  givenSockets,
  isDatagram,
  listenOn,
  ownPlace,
  sendTo,
  type Connection,
  type Ends,
  type ListeningWorker,
} from "../../../sdk/platform/native/linux/listening.ts";
import { BRIDGE, isOwnBridge } from "../../../sdk/platform/native/linux/qemu/network.ts";
import { StillSaving } from "../../../sdk/platform/native/linux/still-saving.ts";
import { bunRenameNew } from "../../../sdk/platform/native/real-file-rename.ts";
import { toNetBiosName } from "../../../sdk/system/smb/internal/netbios.ts";
import { MOST_CONNECTIONS, MOST_FROM_ONE } from "../../../sdk/system/smb/internal/limits.ts";
import {
  buildAllBrowserAnnouncements,
  handleBrowserDatagram,
  handleNbnsDatagram,
  SmbConnectionMux,
  type SmbServerIdentity,
} from "../../../sdk/system/smb/internal/server-dispatch.ts";
import type { SmbDoor } from "../../../sdk/system/smb/internal/smb2.ts";
import {
  descriptionFile,
  NOTHING_SHARED,
  readDescription,
  type SharedFolder,
} from "./description.ts";
import { realShares, type RealShare } from "./real-shares.ts";
import { isNear, refusals } from "./who.ts";
import { RealFolders } from "./within.ts";

export type ShareKind = "network" | "machines";

const WORKGROUP = "WORKGROUP";
const [NAMES, BROWSING, SESSIONS] = [137, 138, 139];
/** Of its connections, those who have not said yet who they are. */
const MOST_STRANGERS = 32;
const STRANGERS_FROM_ONE = 8;
/** How long one may take to say who it is. */
const LOGIN_MS = 30_000;
/** How long the last answer has to go out, and the other side to hang up. */
const LAST_MS = 5000;
const IDLE_MS = 10 * 60_000;
const ANNOUNCE_MS = 60_000;
/** How long nobody is let in while it is looked up where the folders are. One on a
 *  disk that takes longer is shared from when it answers. */
const LOOK_MS = 3000;
/** How much waits to be sent before no more is answered: to a stranger, and to
 *  one who is in, who reads a megabyte at a time. */
const [LITTLE, FULL] = [64 * 1024, 2 * 1024 * 1024];

/** The same server at each start, told apart from others of this computer. */
function serverGuid(kind: ShareKind): Uint8Array {
  let machine = "";
  try {
    machine = readFileSync("/etc/machine-id", "utf8");
  } catch {
    // A container has none.
  }
  const of = `yore-share ${kind} ${String(userInfo().uid)} ${machine}`;
  return createHash("sha256").update(of).digest().subarray(0, 16);
}

/** This computer's address in the machines' network, and the one all of it hears. */
function bridgePlace(): { address: string; everybody: string } | null {
  const own = networkInterfaces()[BRIDGE]?.find(({ family }) => family === "IPv4");
  if (!own) return null;
  const mask = own.netmask.split(".").map(Number);
  const everybody = own.address
    .split(".")
    .map((part, i) => Number(part) | (~(mask[i] ?? 255) & 255));
  return { address: own.address, everybody: everybody.join(".") };
}

/** Serves what comes to `sockets` until nobody has for a while. */
export async function serveShares(options: {
  readonly kind: ShareKind;
  readonly sockets: readonly number[];
  readonly worker: ListeningWorker;
  /** What is shared, and with whom (description.ts). */
  readonly file: string;
  /** Hears who is in, each time that changes. */
  readonly tell?: (addresses: readonly string[]) => void;
  /** Hears what is being saved. */
  readonly saves?: StillSaving;
  readonly ended: AbortSignal;
  readonly idleMs?: number;
}): Promise<void> {
  const { kind, sockets, ended } = options;
  const isMachines = kind === "machines";
  let said = NOTHING_SHARED;
  let given: readonly SharedFolder[] = [];
  let folders: readonly RealShare[] = [];
  const places = new RealFolders(() => {
    folders = places.of(given);
  });
  let looked: Promise<void> = Promise.resolve();
  /** With the address each is from. */
  const connections = new Map<Socket, string>();
  const read = () => {
    const before = JSON.stringify(said.network);
    said = readDescription(options.file);
    const isOn = isMachines ? said.machines : said.network !== null;
    given = isOn ? said.folders : [];
    looked = places.look(given.map(({ path }) => path));
    folders = places.of(given);
    // Who came in with the old password, or before it was switched off, goes.
    if (!isOn || (!isMachines && JSON.stringify(said.network) !== before))
      for (const socket of connections.keys()) socket.destroy();
    return isOn;
  };
  let isOn = read();
  const unwatch = watchFile(options.file, () => {
    isOn = read();
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    looked,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LOOK_MS);
    }),
  ]);
  clearTimeout(timer);

  const name = () => toNetBiosName(said.computer, "YORE");
  const backend = realShares({
    get serverName() {
      return name();
    },
    workgroup: WORKGROUP,
    serverGuid: serverGuid(kind),
    get comment() {
      return said.computer;
    },
    shares: () => folders,
    hidden: !isMachines,
    renameNew: bunRenameNew(),
    ...(options.saves && { whileSaving: options.saves.during }),
  });
  const wrong = refusals();
  const doorFor = (address: string): SmbDoor => ({
    // (Asked at each try: one computer can have many connections.)
    passwordOf: (user) =>
      said.network?.user.toLowerCase() === user.toLowerCase() && !wrong.isTurnedAway(address)
        ? Uint8Array.from(Buffer.from(said.network.password, "hex"))
        : null,
    refused: () => {
      console.warn(`[yore-share] a wrong name or password from ${address}`);
      return wrong.refused(address);
    },
  });

  const inside = new Map<Socket, string>();
  const tell = () => {
    options.tell?.([...new Set(inside.values())].sort());
  };
  tell();
  let count = 0;
  const admits = ({ from: { address }, to }: Ends): boolean => {
    if (!isOn) return false;
    // Strangers, however many, leave room for who was in lately.
    const room = wrong.isKnown(address) ? MOST_FROM_ONE : 0;
    const same = Array.from(connections).filter(([, from]) => from === address);
    if (same.length >= MOST_FROM_ONE || connections.size >= MOST_CONNECTIONS + room) return false;
    const bridge = bridgePlace()?.address;
    // (Of the machines nobody says who they are.)
    if (isMachines) return to.address === bridge;
    return (
      connections.size - inside.size < MOST_STRANGERS + room &&
      same.filter(([socket]) => !inside.has(socket)).length < STRANGERS_FROM_ONE &&
      to.address !== bridge &&
      isNear(address, networkInterfaces()) &&
      !wrong.isTurnedAway(address)
    );
  };
  const welcome = ({ socket, from, to }: Connection) => {
    connections.set(socket, from.address);
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 60_000);
    const mux = new SmbConnectionMux({
      directTcp: to.port !== SESSIONS,
      backend,
      connId: String(++count),
      send: (bytes) => {
        if (socket.destroyed) return;
        socket.write(bytes);
        if (mux.isIn && !inside.has(socket)) {
          inside.set(socket, from.address);
          wrong.cameIn(from.address);
          tell();
        }
      },
      sent: () =>
        socket.destroyed || socket.writableLength <= (isMachines || mux.isIn ? FULL : LITTLE)
          ? undefined
          : new Promise((next) => {
              const go = () => {
                socket.off("drain", go);
                socket.off("close", go);
                next();
              };
              socket.on("drain", go);
              socket.on("close", go);
            }),
      // The only reason to stop reading: answers that nobody takes stop the
      // work, and then the questions pile up.
      onFull: (isFull) => {
        if (isFull) socket.pause();
        else socket.resume();
      },
      // What was said last still goes out.
      onFatal: () => {
        socket.end();
        clearTimeout(limit);
        limit = setTimeout(() => {
          socket.destroy();
        }, LAST_MS);
      },
      ...(isMachines ? {} : { door: doorFor(from.address) }),
    });
    let limit = isMachines
      ? undefined
      : setTimeout(() => {
          if (!mux.isIn) socket.destroy();
        }, LOGIN_MS);
    socket.on("data", (bytes: Buffer) => {
      mux.pushBytes(new Uint8Array(bytes));
    });
    socket.on("end", () => {
      socket.end();
    });
    socket.on("close", () => {
      connections.delete(socket);
      clearTimeout(limit);
      if (inside.delete(socket)) tell();
      lately = performance.now();
      mux.close().catch((error: unknown) => {
        console.warn("[yore-share] closing:", error);
      });
    });
  };

  const identity = (): SmbServerIdentity | null => {
    const bridge = isMachines && isOn ? bridgePlace() : null;
    return (
      bridge && {
        serverName: name(),
        workgroup: WORKGROUP,
        ip: bridge.address,
        comment: said.computer,
      }
    );
  };
  const browsing = isMachines
    ? sockets.find((socket) => isDatagram(socket) && ownPlace(socket)?.port === BROWSING)
    : undefined;
  const announce = () => {
    const self = identity();
    const everybody = bridgePlace()?.everybody;
    if (browsing === undefined || !self || !everybody) return;
    for (const bytes of buildAllBrowserAnnouncements(self))
      sendTo(browsing, bytes, { address: everybody, port: BROWSING });
  };

  let lately = performance.now();
  let resolve = () => {};
  let reject = (_why: Error) => {};
  const promise = new Promise<void>((done, failed) => {
    resolve = done;
    reject = failed;
  });
  const stop = listenOn(sockets, options.worker, {
    admits,
    connection: welcome,
    datagram: ({ bytes, from, port, reply }) => {
      const self = identity();
      if (!self || from.address === self.ip) return;
      if (port === NAMES) {
        const answer = handleNbnsDatagram(bytes, self);
        if (answer) reply(answer);
      } else if (port === BROWSING && browsing !== undefined)
        // (To who really asked: the address in it is only what it says.)
        for (const { data } of handleBrowserDatagram(bytes, self).replyTo)
          sendTo(browsing, data, { address: from.address, port: BROWSING });
    },
    failed: (reason) => {
      reject(new Error(reason));
    },
  });
  announce();
  const announcing = setInterval(announce, ANNOUNCE_MS);
  const idle = options.idleMs ?? IDLE_MS;
  const leaving = setInterval(() => {
    if (!connections.size && performance.now() - lately > idle) resolve();
  }, idle / 10);
  ended.addEventListener("abort", () => {
    resolve();
  });
  if (ended.aborted) resolve();
  try {
    await promise;
  } finally {
    clearInterval(announcing);
    clearInterval(leaving);
    unwatch();
    stop();
    for (const socket of connections.keys()) socket.destroy();
    options.tell?.([]);
    // What was being written is not cut off.
    await options.saves?.settled(LAST_MS);
  }
}

/** `yore-share network` and `yore-share machines`, run by systemd. */
export async function main(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  makeWorker: () => ListeningWorker,
): Promise<void> {
  // The hash of the share's password opens the share as the password does.
  keepOutOfDumps();
  const ended = new AbortController();
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(signal, () => {
      ended.abort();
    });
  let status = 0;
  try {
    const kind = args[0];
    if (kind !== "network" && kind !== "machines")
      throw new Error("Expected `network` or `machines`: systemd starts it (yore-share@.socket)");
    const sockets = givenSockets(env);
    if (!sockets.length) throw new Error("systemd gave it nothing to listen on");
    const { uid, username } = userInfo();
    if (kind === "machines") {
      const bus = await connectDBus(systemBusAddress());
      const isOwn = await isOwnBridge(bus, username);
      bus.close();
      if (!isOwn) throw new Error("The machines that run are somebody else's");
    }
    const runtime = env["XDG_RUNTIME_DIR"] ?? `/run/user/${String(uid)}`;
    await serveShares({
      kind,
      sockets,
      worker: makeWorker(),
      file: descriptionFile(runtime),
      saves: new StillSaving(runtime, { label: "File Sharing" }),
      ...(kind === "network" && {
        tell: (addresses) => {
          writePrivately(connectedFile(runtime), addresses);
        },
      }),
      ended: ended.signal,
    });
  } catch (error) {
    console.error("[yore-share]", error instanceof Error ? error.message : error);
    status = 1;
  }
  // The thread that listens waits in the kernel, and does not keep it.
  process.exit(status);
}
