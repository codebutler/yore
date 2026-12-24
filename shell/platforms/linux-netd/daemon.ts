// `yore-netd`: YoreNet for the whole computer, apart from every app. It
// connects when the user logs in (Settings ▸ YoreNet), offers neighbors the
// folders the user shares, and shows theirs as files under
// `$XDG_RUNTIME_DIR/yore/neighbors`. It has no window; Settings reads and
// switches it over the session bus.
import { mkdirSync } from "node:fs";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename, join, parse } from "node:path";
import {
  connectDBus,
  sessionBusAddress,
  systemBusAddress,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { bindComputerNameHost } from "../../../sdk/platform/computer-name.ts";
import { keepOutOfDumps } from "../../../sdk/platform/native/linux/core-dumps.ts";
import { linuxComputerName } from "../../../sdk/platform/native/linux/computer-name.ts";
import { hearDrivesLeave } from "../../../sdk/platform/native/linux/drives.ts";
import { createXdgTrash } from "../../../sdk/platform/native/linux/trash.ts";
import { mountedVolumes } from "../../../sdk/platform/native/linux/mounts.ts";
import { StillSaving } from "../../../sdk/platform/native/linux/still-saving.ts";
import { watchFolder } from "../../../sdk/platform/native/linux/folder-watch.ts";
import { onAwake } from "../../../sdk/platform/native/linux/login-session.ts";
import { bindFilePanelHost } from "../../../sdk/platform/file-panels.ts";
import { mountFuse } from "../../../sdk/platform/native/linux/fuse/mount.ts";
import {
  createFuseServer,
  type WrittenFile,
} from "../../../sdk/platform/native/linux/fuse/server.ts";
import { linuxInodePath } from "../../../sdk/platform/native/linux/inode-path.ts";
import type { XdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import {
  followPresence,
  readPresence,
  type Presence,
} from "../../../sdk/platform/native/linux/user-presence.ts";
import { isOnBus } from "../../../sdk/platform/native/linux/desktop-bus.ts";
import { goesOnAway } from "../../../sdk/platform/native/linux/yorenet-away.ts";
import { serveYoreNet, YORENET_BUS_NAME } from "../../../sdk/platform/native/linux/yorenet-bus.ts";
import { privateFolder } from "../../../sdk/platform/native/private-folder.ts";
import { createFileBlobs } from "../../../sdk/platform/native/real-file-blobs.ts";
import { withinFolders } from "../../../sdk/platform/native/open-folders.ts";
import { bunExchange, bunRenameNew } from "../../../sdk/platform/native/real-file-rename.ts";
import { bunRealFileOperations } from "../../../sdk/platform/native/real-files.ts";
import { nativePeerConnectionClass } from "../../../sdk/platform/native/rtc/peer-connection.ts";
import { writeAll } from "../../../sdk/platform/native/write-all.ts";
import { bindNetworkHost } from "../../../sdk/platform/network-host.ts";
import { bindRealFileOperations, nameToUser } from "../../../sdk/platform/real-files.ts";
import { createWorkContext } from "../../../sdk/platform/native/work-context.ts";
import { bindCallingContext } from "../../../sdk/system/program/internal/calling.ts";
import { bindServiceStorageHost } from "../../../sdk/platform/service-storage-host.ts";
import { bindStorageHost } from "../../../sdk/platform/storage-host.ts";
import { bindPeerConnectionProvider } from "../../../sdk/platform/webrtc-host.ts";
import { bindFileSystem } from "../../../sdk/system/files/internal/files-binding.ts";
import { bunSqliteFileHost } from "../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { createRealFileSystem } from "../../../sdk/system/files/internal/real-file-system.ts";
import { bindIdentityPersistence } from "../../../sdk/system/identity/internal/identity-persistence.ts";
import {
  getIdentitySync,
  getSharingEnabledSync,
  tellOfStoppedShares,
} from "../../../sdk/system/neighbors/identity.ts";
import { stoppedShareWords } from "../../../sdk/system/sharing/internal/reserved.ts";
import * as neighbors from "../../../sdk/system/neighbors/internal/bootstrap.ts";
import { UNPROVEN } from "../../../sdk/system/yorenet/internal/peer-proof.ts";
import * as client from "../../../sdk/system/neighbors/internal/client.ts";
import { useWhileSaving } from "../../../sdk/system/neighbors/internal/host.ts";
import { useThumbnailMaker } from "../../../sdk/system/neighbors/internal/host-thumbnails.ts";
import { getRoster, getUnproven } from "../../../sdk/system/neighbors/internal/lobby.ts";
import type { NetFsProxyEntry } from "../../../sdk/system/neighbors/internal/proxy-vfs.ts";
import {
  disconnect,
  ensureOnline,
  getAutoConnect,
  getLastError,
  getRelayCount,
  networkState,
  peerStats,
} from "../../../sdk/system/yorenet.ts";
import {
  linuxClosedFolders,
  linuxNamedFolders,
  linuxYoreFolders,
  neighborsFolder,
} from "../linux-app/folders.ts";
import { linuxNetwork } from "../linux-app/network.ts";
import { busNotices } from "../linux-app/notices.ts";
import { createNativeServiceStorage } from "../../../scripts/native/profile-records.ts";
import { followOtherProcesses, openSharedYoreStore } from "../macos-app/shared-store.ts";
import { bindSeam } from "../seams.ts";
import { startPicturesService } from "./pictures-service.ts";
import { startSyncService } from "./sync.ts";
import { startRemoteDesktop } from "./remote-desktop.ts";
import { publishSharing, withdrawShares } from "./shared-folders.ts";
import { createPictureMaker } from "./picture-maker.ts";
import { startAgain } from "./starting-again.ts";
import { neighborFolders, neighborsVolume, type NeighborFiles } from "./volume.ts";

/** How long to wait before trying again to connect: longer each time. */
const RETRY_FIRST_MS = 15_000;
const RETRY_LONGEST_MS = 5 * 60_000;
/** How long the end waits for files on their way to a neighbor. */
const LAST_FILES_MS = 5000;

/** Opens a new file in `folder` as `name`, or as the next free name like it. */
async function openNew(folder: string, name: string) {
  await mkdir(folder, { recursive: true });
  const { name: stem, ext } = parse(name);
  for (let nth = 1; ; nth++) {
    const path = join(folder, nth === 1 ? name : `${stem} ${String(nth)}${ext}`);
    try {
      return { path, out: await open(path, "wx") };
    } catch (error) {
      if ((error as { code?: string }).code !== "EEXIST" || nth > 999) throw error;
    }
  }
}

/** Copies `file` into `folder` as `name`, or as the next free name like it; the
 *  path it got. */
export async function keepIn(folder: string, name: string, file: WrittenFile): Promise<string> {
  // Hidden until it is whole: this may be the last this process does.
  const part = await openNew(folder, `.yore-part-${randomUUID()}`);
  try {
    try {
      for (let at = 0; at < file.length; ) {
        const bytes = await file.read(at, 1024 * 1024);
        if (!bytes.length) throw new Error("it ended early");
        await writeAll(part.out, bytes, at);
        at += bytes.length;
      }
    } finally {
      await part.out.close();
    }
    const { path, out } = await openNew(folder, name);
    await out.close();
    await rename(part.path, path);
    return path;
  } catch (error) {
    await unlink(part.path);
    throw error;
  }
}

const files: NeighborFiles = {
  // Looking for neighbors is what connects, as opening Neighbors does.
  ensureNetwork: neighbors.ensureNetworkForBrowse,
  // This computer is its own neighbor, where it shares anything.
  ownIdentity: () => (getSharingEnabledSync() ? getIdentitySync() : null),
  getPeers: getRoster,
  unusable: () =>
    getUnproven().map(({ hostname, pubkey, standing }) => ({
      hostname,
      pubkey,
      ...UNPROVEN[standing],
    })),
  list: async (pubkey, path) => (await client.list(pubkey, path)) as NetFsProxyEntry[],
  stat: async (pubkey, path) => (await client.stat(pubkey, path)) as NetFsProxyEntry | null,
  read: async (pubkey, path) => (await client.read(pubkey, path)) as NetFsProxyEntry | null,
  readPart: async (pubkey, path, at, count) =>
    (await client.readPart(pubkey, path, at, count))?.bytes ?? null,
  write: client.write,
  openPut: client.openPut,
  thumbnail: client.thumbnail,
};

/** Keeps the computer connected as the user has it set, or `always`: from the
 *  start, and again when it could not be (no network yet) or was lost. */
function stayConnected(always: boolean) {
  let wanted = always || getAutoConnect();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let wait = RETRY_FIRST_MS;
  const attempt = async () => {
    try {
      await ensureOnline();
      wait = RETRY_FIRST_MS;
    } catch (error) {
      console.warn("[yore-netd] not connected:", error instanceof Error ? error.message : error);
      throw error;
    }
  };
  const later = () => {
    if (!wanted || timer) return;
    timer = setTimeout(() => {
      timer = null;
      attempt().catch(() => {});
    }, wait);
    wait = Math.min(wait * 2, RETRY_LONGEST_MS);
  };
  const stop = networkState.on((state) => {
    if (state === "offline") later();
  });
  if (wanted) attempt().catch(() => {});
  const quiet = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return {
    connect() {
      wanted = true;
      quiet();
      return attempt();
    },
    disconnect() {
      wanted = false;
      quiet();
      return disconnect();
    },
    /** What it was connected to has given it up meanwhile. */
    again() {
      if (!wanted) return;
      wait = RETRY_FIRST_MS;
      disconnect()
        .then(() => {
          quiet();
          return wanted ? attempt() : undefined;
        })
        .catch(() => {});
    },
    stop() {
      wanted = false;
      quiet();
      stop();
    },
  };
}

/** What one run of it is for: everything; the same without the folders, the
 *  screen and a shell for others; the synced folders and the web site alone; or
 *  nothing at all. */
export type Duty = "whole" | "unshared" | "away" | "nothing";

/** The user's own things are given to others only while the user is there: a
 *  desktop that was killed ends no service where the user's services stay, and
 *  the bus starts this for whoever asks. */
export function dutyOf(now: {
  /** Started for when nobody is logged in. */
  readonly away: boolean;
  readonly presence: Presence;
  /** The user has the synced folders and the site go on without them. */
  readonly goesOn: boolean;
}): Duty {
  if (now.away) return "away";
  if (now.presence === "here") return "whole";
  if (now.presence === "unknown") return "unshared";
  return now.goesOn ? "away" : "nothing";
}

/** How it ended: it was told to, the user came or went and the next run is for
 *  something else, or there was nothing to run for. (The units say what systemd
 *  does then.) */
type DaemonEnd = "told" | "again" | "nothing";
const END_STATUS: Readonly<Record<DaemonEnd, number>> = { told: 0, again: 75, nothing: 76 };

const ANOTHER_RUNS = "Another yore-netd runs in this session";

/** Runs until `ended` aborts, or the user comes or goes. */
export async function runYoreNetDaemon(options: {
  readonly folders: XdgFolders;
  /** The WebRTC library. */
  readonly rtc: string;
  /** What reads the mount's requests (fuse/reader.c). */
  readonly fuse: string;
  /** What starts it, which also draws files for neighbors (drawer.ts). */
  readonly program: string;
  /** Nobody is logged in: the synced folders and the web site go on, and
   *  nothing else does. */
  readonly away: boolean;
  readonly ended: AbortSignal;
}): Promise<DaemonEnd> {
  const { folders, ended } = options;
  const own = linuxYoreFolders(folders);
  const releases: (() => void | Promise<void>)[] = [];
  const push = (release: () => void | Promise<void>) => releases.push(release);
  try {
    // One that is started by hand beside the session's ends here, before it
    // clears anything away.
    const connected = connectDBus(sessionBusAddress());
    const another = async () => isOnBus(await connected, YORENET_BUS_NAME);
    const alone = folders.runtime
      ? await withdrawShares(folders.runtime, another)
      : !(await another());
    const bus = await connected;
    push(() => {
      bus.close();
    });
    if (!alone) throw new Error(ANOTHER_RUNS);
    push(hearDrivesLeave(bus));
    const store = openSharedYoreStore(own.appData, bunSqliteFileHost, own.settings);
    push(() => {
      store.dispose();
    });
    push(bindSeam("bindStorageHost", () => bindStorageHost(followOtherProcesses(store))));
    // It may begin before any desktop has.
    privateFolder(own.records);
    const services = createNativeServiceStorage(own.records);
    push(() => services.dispose());
    push(bindSeam("bindServiceStorageHost", () => bindServiceStorageHost(services)));
    push(bindSeam("bindIdentityPersistence", () => bindIdentityPersistence(store.identity)));
    const system = connectDBus(systemBusAddress());
    const login = await system.catch(() => null);
    const uid = process.getuid?.() ?? -1;
    const presence = login ? await readPresence(login, uid) : "unknown";
    const duty = dutyOf({
      away: options.away,
      presence,
      goesOn: presence === "gone" && (await goesOnAway(bus)),
    });
    const [whole, away] = [duty === "whole", duty === "away"];
    // Nobody becomes somebody while the user is not there.
    if (duty === "nothing" || (away && !(await store.identity.getIdentity()))) {
      console.log("[yore-netd] nobody is logged in, and nothing goes on");
      return "nothing";
    }
    if (duty === "unshared")
      console.warn("[yore-netd] nobody says whether the user is there: nothing of theirs is given");
    push(
      bindSeam("bindComputerNameHost", () => bindComputerNameHost(linuxComputerName(() => system))),
    );
    const ops = bunRealFileOperations(linuxInodePath, {
      renameNew: bunRenameNew(),
      exchange: bunExchange(),
      within: withinFolders,
      blobs: createFileBlobs(),
      watchPath: watchFolder,
    });
    push(bindSeam("bindRealFileOperations", () => bindRealFileOperations(ops)));
    // No program runs in here (a page's script has no files, pages.ts): the work
    // is Yore's own, which only a bound context can say.
    push(bindSeam("bindCallingContext", () => bindCallingContext(createWorkContext())));
    const real = createRealFileSystem({
      ops,
      appDataRoot: own.appData,
      closed: linuxClosedFolders(folders),
      folders: linuxNamedFolders(folders),
    });
    push(bindSeam("bindFileSystem", () => bindFileSystem(real)));
    // What was deleted on another computer goes to the Trash here.
    const trash = createXdgTrash({
      home: join(folders.data, "Trash"),
      uid,
      volumes: mountedVolumes,
    });
    push(
      bindSeam("bindFilePanelHost", () =>
        bindFilePanelHost({
          embeddable: false,
          pick: () => Promise.reject(new Error("yore-netd has no windows")),
          trash: (path, at) => (at === undefined ? trash.trash(path) : trash.trash(at, path)),
        }),
      ),
    );
    let peers: typeof RTCPeerConnection | null = null;
    const peerConnection = () => (peers ??= nativePeerConnectionClass(options.rtc));
    push(bindSeam("bindNetworkHost", () => bindNetworkHost(linuxNetwork(peerConnection))));
    push(bindSeam("bindPeerConnectionProvider", () => bindPeerConnectionProvider(peerConnection)));

    // Of two that were started at once, one ends here.
    let begun!: (connection: ReturnType<typeof stayConnected>) => void;
    const connecting = new Promise<ReturnType<typeof stayConnected>>((done) => {
      begun = done;
    });
    const served = await serveYoreNet(bus, {
      read: () => {
        const { peerCount, roomCount, txBytes, rxBytes } = peerStats.get();
        return {
          state: networkState.get(),
          error: getLastError()?.message ?? "",
          relays: getRelayCount(),
          peerCount,
          roomCount,
          txBytes,
          rxBytes,
        };
      },
      connect: async () => (await connecting).connect(),
      disconnect: async () => (await connecting).disconnect(),
    });
    if (!served) throw new Error(ANOTHER_RUNS);
    push(() => {
      served.stop();
    });
    const changed = () => {
      served.changed();
    };
    const quiet = [networkState.on(changed), peerStats.on(changed)];
    push(() => {
      for (const stop of quiet) stop();
    });

    const pictures = createPictureMaker([options.program, "draw"]);
    push(() => {
      pictures.dispose();
    });
    push(useThumbnailMaker(pictures.source));
    const saves = folders.runtime ? new StillSaving(folders.runtime, { label: "YoreNet" }) : null;
    // The site has its name from here, so also when no file is shared.
    await neighbors.startNeighbors({ files: whole });
    if (saves) {
      push(useWhileSaving(saves.during));
      push(() => saves.settled(LAST_FILES_MS));
    }
    push(neighbors.stop);
    push(() => disconnect());
    const unpublish =
      folders.runtime && whole
        ? publishSharing({
            home: folders.home,
            settings: own.settings,
            runtime: folders.runtime,
          })
        : () => {};
    push(unpublish);
    const connection = stayConnected(away);
    begun(connection);
    push(() => {
      connection.stop();
    });
    const runtime = process.env["XDG_RUNTIME_DIR"];
    const desktop = runtime && whole ? await startRemoteDesktop({ runtime, bus }) : null;
    let closed: Promise<void> | null = null;
    const screen = () => (closed ??= desktop?.stop() ?? Promise.resolve());
    push(screen);
    // It reads what was set as it is loaded.
    const { startSharingService } = await import("./sharing.ts");
    const sharing = await startSharingService(bus, desktop?.user ?? null);
    push(sharing.stop);
    push(startSyncService(bus));
    if (login)
      push(
        onAwake(login, () => {
          connection.again();
        }),
      );

    const over = new Promise<DaemonEnd>((done) => {
      const told = () => {
        done("told");
      };
      if (ended.aborted) told();
      ended.addEventListener("abort", told);
      // The one for when nobody is there gives way as systemd has it.
      if (login && !options.away)
        push(
          followPresence(login, uid, presence, (now) => {
            console.log(`[yore-netd] the user was ${presence} and is ${now}: starting again`);
            startAgain(now, {
              given: {
                networkShares: unpublish,
                neighborShares: neighbors.withholdFiles,
                screen,
                shells: sharing.hangUp,
              },
              end() {
                done("again");
              },
              exit: () => process.exit(END_STATUS.again),
            });
          }),
        );
    });
    if (away) {
      console.log("[yore-netd] nobody is logged in: the synced folders and the web site go on");
      return await over;
    }
    const folder = neighborsFolder(folders);
    if (!folder) throw new Error("XDG_RUNTIME_DIR is not set: there is no session");
    const { startComputersService } = await import("./computers.ts");
    push(startComputersService(bus, { root: folder, folders: () => neighborFolders(files) }));
    const volume = neighborsVolume(files);
    push(startPicturesService(bus, { root: folder, picture: volume.picture }));
    // What one that was killed left behind. (Nothing is mounted: it says so.)
    spawnSync("fusermount3", ["-u", "-z", "-q", "--", folder], { stdio: "ignore" });
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const notices = busNotices(() => Promise.resolve(bus), { id: "filer", name: "Neighbors" });
    push(
      tellOfStoppedShares((path) => {
        const { title, text } = stoppedShareWords(path);
        notices.show(text, { title, timeout: 0 });
      }),
    );
    // A program was told its file is there, and may have deleted its own.
    const unsent = async (path: string, file: WrittenFile, error: unknown) => {
      console.warn("[yore-netd] a file was not taken:", path, error);
      const name = nameToUser(basename(path));
      const kept = await keepIn(folders.user.downloads, name, file);
      notices.show(`A copy is in ${basename(folders.user.downloads)}, as “${basename(kept)}”.`, {
        title: `Couldn’t copy “${name}” to the other computer`,
        timeout: 0,
      });
    };
    const mount = await mountFuse(
      folder,
      "yore-neighbors",
      (host) =>
        createFuseServer(volume, {
          ...host,
          unsent,
          ...(saves && { whileSaving: saves.during }),
          scratch: join(folders.cache, "yore/to-neighbors"),
        }),
      options.fuse,
    );
    push(() => mount.unmount(true));
    push(() => mount.finish(LAST_FILES_MS));
    console.log(`[yore-netd] neighbors are in ${folder}`);
    return await Promise.race([
      mount.ended.then((): never => {
        throw new Error(`${folder} was unmounted`);
      }),
      over,
    ]);
  } finally {
    for (const release of releases.reverse()) {
      try {
        await release();
      } catch (error) {
        console.warn("[yore-netd] ending:", error);
      }
    }
  }
}

/** `yore-netd`, run by the shared Bun beside its libraries. */
export async function main(folders: XdgFolders, lib: string): Promise<void> {
  // It has the user's key, and the passwords of what they share.
  keepOutOfDumps();
  const ended = new AbortController();
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(signal, () => {
      ended.abort();
    });
  let status = 0;
  try {
    const end = await runYoreNetDaemon({
      folders,
      rtc: join(lib, "libyore-rtc.so"),
      fuse: join(lib, "libyore-fuse.so"),
      program: join(lib, "../../bin/yore-netd"),
      away: process.argv.includes("--away"),
      ended: ended.signal,
    });
    status = END_STATUS[end];
  } catch (error) {
    console.error("[yore-netd]", error instanceof Error ? error.message : error);
    status = 1;
  }
  // A socket still winding down does not keep it.
  process.exit(status);
}
