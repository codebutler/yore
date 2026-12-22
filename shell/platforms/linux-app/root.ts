// The Linux app root: one packaged app as a Wayland client, in a process of
// its own. It is the macOS app's composition (../macos-app/run.ts) with what
// a Linux session has instead: the XDG folders and Trash, Yore's own file
// picker, and a compositor that moves, resizes and places the windows from
// the frame's hit regions. Yore draws the frame itself, as on every platform.
import { linuxProcessHost } from "../../../sdk/platform/native/linux/processes.ts";
import { linuxSocketHost } from "../../../sdk/platform/native/linux/sockets.ts";
import { openLinuxVolume } from "../../../sdk/platform/native/linux/volume.ts";
import {
  connectDBus,
  sessionBusAddress,
  systemBusAddress,
  type DBusConnection,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { openDrives } from "../../../sdk/platform/native/linux/drives.ts";
import { bindDriveHost } from "../../../sdk/platform/drives.ts";
import { announceDrives } from "../../../sdk/system/files/internal/drives.ts";
import { openNetworkManager } from "../../../sdk/platform/native/linux/network-manager.ts";
import {
  bindSystemNetworkHost,
  type SystemNetworkHost,
} from "../../../sdk/platform/system-network.ts";
import { setNotifyWorkerTransport } from "../../../sdk/system/notify/internal/transport.ts";
import { busNotices } from "./notices.ts";
import { showStatusIcons } from "./status-icons.ts";
import { linuxPtyHost } from "../../../sdk/platform/native/linux/pty.ts";
import { createXdgTrash } from "../../../sdk/platform/native/linux/trash.ts";
import type { XdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import { mkdirSync } from "node:fs";
import { networkInterfaces, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { createNativeServiceStorage } from "../../../scripts/native/profile-records.ts";
import { providePickerBrowseView } from "../../../sdk/system/dialog/internal/file-picker-browse.ts";
import { yoreFilePanelHost } from "../../../sdk/system/dialog/internal/file-picker.ts";
import { useComputerCalendar } from "../../../sdk/std/internal/calendar.ts";
import { bindProcessHost } from "../../../sdk/platform/processes.ts";
import { bindPtyHost } from "../../../sdk/platform/pty.ts";
import { bindNetworkHost, type NetworkHost } from "../../../sdk/platform/network-host.ts";
import { createNativeNetwork } from "../../../sdk/platform/native/network.ts";
import { nativePeerConnectionClass } from "../../../sdk/platform/native/rtc/peer-connection.ts";
import { bindServiceStorageHost } from "../../../sdk/platform/service-storage-host.ts";
import { bindPeerConnectionProvider } from "../../../sdk/platform/webrtc-host.ts";
import { bindSocketHost } from "../../../sdk/platform/sockets.ts";
import { bindSystemVolumeHost } from "../../../sdk/platform/system-volume.ts";
import { restoreAudioPreferences } from "../../../sdk/system/audio/internal/volume.ts";
import { bindSeam } from "../seams.ts";
import type { StandaloneRoot } from "../macos-app/presentation.ts";
import type { PackagedAppRoot } from "../macos-app/run.ts";

/** The computer's network, and whether YoreNet's peers can be reached on it.
 *  The WebRTC library loads with the first probe. */
export function linuxNetwork(peerConnection: () => typeof RTCPeerConnection): NetworkHost {
  const online = () =>
    Object.values(networkInterfaces()).some((addresses) =>
      addresses?.some((address) => !address.internal),
    );
  return {
    ...createNativeNetwork(online),
    probe: (...args) => createNativeNetwork(online, peerConnection()).probe(...args),
  };
}

/** NetworkManager, asked by the first that reads the network: the Network
 *  panel, and no other app. */
function lazyNetwork(
  system: () => Promise<DBusConnection>,
): SystemNetworkHost & { dispose(): void } {
  type Manager = ReturnType<typeof openNetworkManager>;
  const listeners = new Set<() => void>();
  let opened: Promise<Manager> | null = null;
  let manager: Manager | null = null;
  const open = () =>
    (opened ??= system().then((made) => {
      manager = openNetworkManager(made);
      manager.subscribe(() => {
        for (const listener of listeners) listener();
      });
      return manager;
    }));
  return {
    read() {
      open().catch((error: unknown) => {
        console.warn("[network] NetworkManager cannot be reached:", String(error));
      });
      return manager?.read() ?? null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    scan() {
      manager?.scan();
    },
    setWifi: async (on) => (await open()).setWifi(on),
    join: async (network, password) => (await open()).join(network, password),
    setConnected: async (device, connected) => (await open()).setConnected(device, connected),
    forget: async (network) => (await open()).forget(network),
    dispose() {
      listeners.clear();
      manager?.dispose();
    },
  };
}

/** What a Linux app has that no other standalone app does. */
export function bindLinuxAppSeams(options: {
  /** The folder of the records services keep, which every app shares. */
  readonly records: string;
  /** The bundle's WebRTC library. */
  readonly rtc: string;
  /** Who its notifications and tray icons say it is. */
  readonly app: { readonly id: string; readonly name: string };
}): () => void {
  const volume = openLinuxVolume({ follow: false });
  // Opened by the first that needs it: most apps never do.
  let systemBus: Promise<DBusConnection> | null = null;
  const system = () => (systemBus ??= connectDBus(systemBusAddress()));
  const network = lazyNetwork(system);
  const drives = openDrives({ bus: system, uid: userInfo().uid, automount: false });
  // Opened by the first service that keeps a record, not by every app.
  let storage: ReturnType<typeof createNativeServiceStorage> | null = null;
  let peers: typeof RTCPeerConnection | null = null;
  const peerConnection = () => (peers ??= nativePeerConnectionClass(options.rtc));
  let session: Promise<DBusConnection> | null = null;
  const releases = [
    useComputerCalendar(),
    setNotifyWorkerTransport(
      busNotices(() => (session ??= connectDBus(sessionBusAddress())), options.app),
    ),
    showStatusIcons(sessionBusAddress, options.app.id),
    () => {
      for (const opened of [session, systemBus])
        opened?.then(
          (bus) => {
            bus.close();
          },
          () => {},
        );
    },
    bindSeam("bindDriveHost", () => bindDriveHost(drives)),
    announceDrives(drives),
    () => {
      drives.dispose();
    },
    bindSeam("bindSystemNetworkHost", () => bindSystemNetworkHost(network)),
    () => {
      network.dispose();
    },
    bindSeam("bindNetworkHost", () => bindNetworkHost(linuxNetwork(peerConnection))),
    bindSeam("bindPeerConnectionProvider", () => bindPeerConnectionProvider(peerConnection)),
    bindSeam("bindServiceStorageHost", () =>
      bindServiceStorageHost({
        transaction(...args) {
          mkdirSync(options.records, { recursive: true });
          return (storage ??= createNativeServiceStorage(options.records)).transaction(...args);
        },
      }),
    ),
    () => {
      void storage?.dispose();
    },
    bindSeam("bindPtyHost", () => bindPtyHost(linuxPtyHost)),
    bindSeam("bindSocketHost", () => bindSocketHost(linuxSocketHost)),
    bindSeam("bindProcessHost", () => bindProcessHost(linuxProcessHost(process.getuid?.() ?? 0))),
    bindSeam("bindSystemVolumeHost", () => bindSystemVolumeHost(volume)),
    volume.subscribe(restoreAudioPreferences),
    () => {
      volume.dispose();
    },
  ];
  return () => {
    for (const release of releases.reverse()) release();
  };
}

export function linuxAppRoot(
  folders: XdgFolders,
  uid: number,
  attach?: StandaloneRoot["attach"],
): PackagedAppRoot {
  const trash = createXdgTrash({ home: join(folders.data, "Trash"), uid });
  return {
    platformName: "linux-app",
    appData: join(folders.data, "yore/apps"),
    settings: join(folders.config, "yore"),
    bind: (app) =>
      bindLinuxAppSeams({
        app,
        records: join(folders.data, "yore/services"),
        rtc: join(dirname(process.execPath), "libyore-rtc.so"),
      }),
    present: {
      platformName: "linux-app",
      isApple: false,
      menuBar: false,
      osFrameGestures: true,
      inputWakes: true,
      // The compositor does not say when a window is covered or minimized:
      // an app here never counts as hidden, so it stays in touch.
      visibility: { hidden: () => false, onChange: () => () => {} },
      filePanels: () => {
        providePickerBrowseView(() =>
          import("../../file-manager/file-browse-view.ts").then(
            (module) => module.createPickerBrowseView,
          ),
        );
        return { ...yoreFilePanelHost, trash: (path) => trash.trash(path) };
      },
      files: {
        folders: {
          desktop: folders.user.desktop,
          documents: folders.user.documents,
          music: folders.user.music,
          movies: folders.user.movies,
          pictures: folders.user.pictures,
          games: join(folders.home, "Games"),
          trash: join(folders.data, "Trash/files"),
          shared: folders.user.shared,
          site: join(folders.home, "Site"),
          sync: join(folders.home, "Sync"),
        },
        trash,
      },
      ...(attach ? { attach } : {}),
    },
  };
}
