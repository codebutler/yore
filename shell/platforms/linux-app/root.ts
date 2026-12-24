// The Linux app root: one packaged app as a Wayland client, in a process of
// its own. It is the macOS app's composition (../macos-app/run.ts) with what
// a Linux session has instead: the XDG folders and Trash, Yore's own file
// picker, and a compositor that moves, resizes and places the windows from
// the frame's hit regions. Yore draws the frame itself, as on every platform.
import { desktopLinkText } from "../../../sdk/platform/native/linux/desktop-entry.ts";
import { linuxProcessHost } from "../../../sdk/platform/native/linux/processes.ts";
import { linuxSocketHost } from "../../../sdk/platform/native/linux/sockets.ts";
import { openLinuxSound } from "../../../sdk/platform/native/linux/sound.ts";
import {
  connectDBus,
  openBus,
  sessionBusAddress,
  systemBusAddress,
  type DBusConnection,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { hearDrivesLeave, openDrives } from "../../../sdk/platform/native/linux/drives.ts";
import { bindDriveHost } from "../../../sdk/platform/drives.ts";
import { bindFileServersHost } from "../../../sdk/platform/file-servers.ts";
import { linuxFileServers } from "../../../sdk/platform/native/linux/file-servers-bus.ts";
import { linuxTextIndex } from "../../../sdk/platform/native/linux/text-index-bus.ts";
import { bindTextIndexHost } from "../../../sdk/platform/text-index.ts";
import { announceDrives, announceServers } from "../../../sdk/system/files/internal/drives.ts";
import { bindGamepadHost } from "../../../sdk/platform/gamepads.ts";
import { clearNativeGamepads, nativeGamepadHost } from "../../../sdk/platform/native/gamepads.ts";
import { openBluez } from "../../../sdk/platform/native/linux/bluez.ts";
import { openInputDevices } from "../../../sdk/platform/native/linux/input-devices.ts";
import { bindBluetoothHost, type BluetoothHost } from "../../../sdk/platform/bluetooth.ts";
import { bindInputDevicesHost } from "../../../sdk/platform/input-devices.ts";
import { openNetworkManager } from "../../../sdk/platform/native/linux/network-manager.ts";
import {
  bindSystemNetworkHost,
  type SystemNetworkHost,
} from "../../../sdk/platform/system-network.ts";
import { setNotifyWorkerTransport } from "../../../sdk/system/notify/internal/transport.ts";
import { lastWait } from "./last-wait.ts";
import { busNotices } from "./notices.ts";
import { printFrom } from "./print.ts";
import { showStatusIcons } from "./status-icons.ts";
import { childEnvironment, linuxPtyHost } from "../../../sdk/platform/native/linux/pty.ts";
import { privateFolder } from "../../../sdk/platform/native/private-folder.ts";
import { mountedVolumes } from "../../../sdk/platform/native/linux/mounts.ts";
import { createXdgTrash } from "../../../sdk/platform/native/linux/trash.ts";
import type { XdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import { readFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { createNativeServiceStorage } from "../../../scripts/native/profile-records.ts";
import { providePickerBrowseView } from "../../../sdk/system/dialog/internal/file-picker-browse.ts";
import { yoreFilePanelHost } from "../../../sdk/system/dialog/internal/file-picker.ts";
import { useComputerFormats } from "../../../sdk/platform/native/linux/formats.ts";
import { useComputerCalendar } from "../../../sdk/std/internal/calendar.ts";
import { bindPrivateContentHost } from "../../../sdk/platform/private-content.ts";
import { linuxPrivateContent } from "./private-content.ts";
import { bindInactiveWindowHost } from "../../../sdk/platform/inactive-windows.ts";
import { bindPermissionQuestionHost } from "../../../sdk/platform/permission-questions.ts";
import { linuxInactiveWindows } from "./inactive-windows.ts";
import { linuxPermissionQuestions } from "./permission-questions.ts";
import { bindProcessHost } from "../../../sdk/platform/processes.ts";
import { bindPtyHost } from "../../../sdk/platform/pty.ts";
import { propertyAt } from "../../../sdk/std/record.ts";
import {
  APPS,
  registerAppProvider,
  registerProvidedApp,
  unregisterProvidedApp,
} from "../../../sdk/system/apps.ts";
import { bindDesktopEffectsHost } from "../../../sdk/platform/renderer/window-effects.ts";
import {
  askDesktop,
  requestActivationToken,
  type PopupRoom,
} from "../../../sdk/platform/native/linux/desktop-bus.ts";
import { bindComputerNameHost } from "../../../sdk/platform/computer-name.ts";
import { linuxComputerName } from "../../../sdk/platform/native/linux/computer-name.ts";
import { bindFileOpenersHost } from "../../../sdk/platform/file-openers.ts";
import { bindAppInstallerHost } from "../../../sdk/platform/app-installer.ts";
import { iconAsset } from "../../../sdk/platform/icon-assets.ts";
import { linuxAppInstaller } from "../../../sdk/platform/native/linux/made-apps.ts";
import { menuCategories } from "../../../sdk/platform/native/linux/desktop-entry.ts";
import { isRemotePath } from "../../../sdk/platform/native/linux/mounts.ts";
import { folderKind } from "../../../sdk/platform/native/linux/programs/wide-folder.ts";
import { launcherAt, startLinuxPrograms, type LinuxPrograms } from "../linux-desktop/programs.ts";
import { findExecutable } from "../../../sdk/platform/native/linux/scopes.ts";
import { bindNetworkHost } from "../../../sdk/platform/network-host.ts";
import { yoreNetAway } from "../../../sdk/platform/native/linux/yorenet-away.ts";
import { linuxYoreNetService } from "../../../sdk/platform/native/linux/yorenet-bus.ts";
import { bindYoreNetServiceHost } from "../../../sdk/platform/yorenet-service.ts";
import { nativePeerConnectionClass } from "../../../sdk/platform/native/rtc/peer-connection.ts";
import { bindServiceStorageHost } from "../../../sdk/platform/service-storage-host.ts";
import { storageHost } from "../../../sdk/platform/storage-host.ts";
import { bindPeerConnectionProvider } from "../../../sdk/platform/webrtc-host.ts";
import { bindSocketHost } from "../../../sdk/platform/sockets.ts";
import { bindScreenLockHost } from "../../../sdk/platform/screen-lock.ts";
import { bindPrintingHost } from "../../../sdk/platform/printing.ts";
import { openCups } from "../../../sdk/platform/native/linux/cups/cups.ts";
import { bindSystemSoundHost } from "../../../sdk/platform/system-sound.ts";
import { restoreAudioPreferences } from "../../../sdk/system/audio/internal/volume.ts";
import { bindRemoteAppsHost } from "../../../sdk/platform/remote-apps.ts";
import { linuxRemoteApps } from "../../../sdk/platform/native/linux/scripting-bus.ts";
import { provideOpenWithChooser } from "../../../sdk/system/files/internal/open-with-chooser.ts";
import {
  linuxNamedFolders,
  linuxUserPlaces,
  linuxYoreFolders,
  linuxClosedFolders,
  mountedNeighbors,
  neighborsFolder,
} from "./folders.ts";
import { neighborPictures } from "./neighbor-pictures.ts";
import { linuxNetwork } from "./network.ts";
import { onRunKey } from "../../run-key.ts";
import { answerScripts } from "./scripts.ts";
import { followPopupRoom } from "./popup-room.ts";
import { groupWindows } from "./window-groups.ts";
import { bindSeam } from "../seams.ts";
import type { StandaloneRoot } from "../macos-app/presentation.ts";
import type { PackagedAppRoot } from "../macos-app/run.ts";

/** The user's services are kept after logging out for YoreNet alone. */
const KEPT_FOR_AWAY = "yore.yorenet.kept-for-away";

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
    join: async (...asked) => (await open()).join(...asked),
    setConnected: async (device, connected) => (await open()).setConnected(device, connected),
    forget: async (network) => (await open()).forget(network),
    dispose() {
      listeners.clear();
      manager?.dispose();
    },
  };
}

/** Bluetooth, asked of BlueZ by the first that reads it. */
function lazyBluetooth(system: () => Promise<DBusConnection>): BluetoothHost & { dispose(): void } {
  type Manager = ReturnType<typeof openBluez>;
  const listeners = new Set<() => void>();
  let opened: Promise<Manager> | null = null;
  let manager: Manager | null = null;
  const open = () =>
    (opened ??= system().then((made) => {
      manager = openBluez(made);
      manager.subscribe(() => {
        for (const listener of listeners) listener();
      });
      return manager;
    }));
  const unreachable = (error: unknown) => {
    console.warn("[bluetooth] BlueZ cannot be reached:", String(error));
  };
  return {
    read() {
      open().catch(unreachable);
      return manager?.read() ?? null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    look() {
      let stopped = false;
      let stop = () => {
        stopped = true;
      };
      open().then((made) => {
        if (!stopped) stop = made.look();
      }, unreachable);
      return () => {
        stop();
      };
    },
    setOn: async (on) => (await open()).setOn(on),
    connect: async (...asked) => (await open()).connect(...asked),
    disconnect: async (device) => (await open()).disconnect(device),
    forget: async (device) => (await open()).forget(device),
    dispose() {
      listeners.clear();
      manager?.dispose();
    },
  };
}

/** Every other program of the system, as an app this one may open: a file with
 *  it, a link, or the program itself, always in a process of its own. */
function otherPrograms(
  folders: XdgFolders,
  bus: () => Promise<DBusConnection>,
  /** Told of them once they are read, and of null once they go. */
  known: (programs: LinuxPrograms | null) => void,
): () => void {
  const id = "linux-programs";
  let started: LinuxPrograms | null = null;
  /** The apps that are programs of their own: the package's own run here. */
  const registered = new Set<string>();
  const others = bindSeam("bindRemoteAppsHost", () =>
    bindRemoteAppsHost(
      linuxRemoteApps({
        bus,
        place: (app) =>
          !registered.has(app)
            ? "here"
            : started?.entry(app)?.id.startsWith("computer.yore.")
              ? "elsewhere"
              : "program",
        async start(app, told) {
          if (!started) throw new Error("The programs are not known yet");
          await started.start(app, {}, told);
        },
      }),
    ),
  );
  const unbind = bindSeam("bindFileOpenersHost", () =>
    bindFileOpenersHost({
      openers: (file) => started?.openers(file) ?? [],
      kindOf: (file) => started?.kindOf(file) ?? null,
      async runScript(path, files) {
        if (!started) throw new Error("The programs are not known yet");
        await started.runScript(path, files);
      },
    }),
  );
  const chooser = provideOpenWithChooser(() =>
    import("../../file-manager/open-with-dialog.ts").then((module) => module.openWithDialog),
  );
  const uninstaller = bindSeam("bindAppInstallerHost", () =>
    bindAppInstallerHost(
      linuxAppInstaller({
        folders,
        picture: async (icon) => {
          const asset = iconAsset(icon.replace(/^px-/, ""));
          return asset?.endsWith(".svg")
            ? readFile(join(dirname(process.execPath), "assets", asset), "utf8")
            : null;
        },
        categories: menuCategories,
        taken: (name) => findExecutable(name, process.env["PATH"] ?? "/usr/bin") !== null,
        shipped: () =>
          [...(started?.all() ?? [])].flatMap(([appId, { name, comment, extra }]) =>
            extra["X-Yore-Project"]
              ? [
                  {
                    id: appId,
                    appId,
                    path: extra["X-Yore-Project"],
                    label: name,
                    icon: extra["X-Yore-Icon"] ?? "px-wrench",
                    description: comment ?? "",
                    source: "",
                    onDesktop: false,
                  },
                ]
              : [],
          ),
      }),
    ),
  );
  const unregister = registerAppProvider({
    id,
    start() {
      const programs = startLinuxPrograms({
        dataFolders: [folders.data, ...folders.dataDirs],
        configFolders: [folders.config, ...folders.configDirs],
        neighbors: neighborsFolder(folders),
        locale: process.env["LC_ALL"] ?? process.env["LANG"] ?? "",
        environment: () => childEnvironment(process.env),
        activationToken: () => bus().then(requestActivationToken, () => ""),
        // What the package itself carries runs here: it is no program to start.
        register: (each, manifest) => {
          if (propertyAt(APPS, each)) return;
          registerProvidedApp(each, manifest, id);
          registered.add(each);
        },
        unregister: (each) => {
          if (registered.delete(each)) unregisterProvidedApp(each, id);
        },
      });
      started = programs;
      known(programs);
      return () => {
        started = null;
        known(null);
        programs.dispose();
      };
    },
  });
  return () => {
    unregister();
    uninstaller();
    chooser();
    unbind();
    others();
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
  readonly folders: XdgFolders;
  /** Told of the system's programs once they are read, and of null after. */
  readonly programs: (programs: LinuxPrograms | null) => void;
  /** Told how large a menu may be, whenever that is another. */
  readonly popupRoom: Parameters<typeof followPopupRoom>[1];
}): () => Promise<void> {
  const sound = openLinuxSound({ follow: false });
  // Opened by the first that needs it: most apps never do.
  let systemBus: Promise<DBusConnection> | null = null;
  const system = () => (systemBus ??= connectDBus(systemBusAddress()));
  const network = lazyNetwork(system);
  const bluetooth = lazyBluetooth(system);
  const inputDevices = openInputDevices();
  // It asks for nothing before something follows it.
  const printing = openCups({ bus: system });
  // Opened by the first service that keeps a record, not by every app.
  let storage: ReturnType<typeof createNativeServiceStorage> | null = null;
  let peers: typeof RTCPeerConnection | null = null;
  const peerConnection = () => (peers ??= nativePeerConnectionClass(options.rtc));
  let session: Promise<DBusConnection> | null = null;
  // Whoever has a window opens it, and may hold a file of a drive.
  const sessionBus = () =>
    (session ??= openBus().then((bus) => {
      hearDrivesLeave(bus);
      return bus;
    }));
  const drives = openDrives({ bus: system, session: sessionBus, uid: userInfo().uid });
  const yoreNet = linuxYoreNetService(
    sessionBus,
    yoreNetAway({
      session: sessionBus,
      system,
      uid: userInfo().uid,
      kept: {
        get: () => storageHost().local.get(KEPT_FOR_AWAY) === "1",
        set(on) {
          if (on) storageHost().local.set(KEPT_FOR_AWAY, "1");
          else storageHost().local.delete(KEPT_FOR_AWAY);
        },
      },
    }),
  );
  const servers = linuxFileServers({
    bus: sessionBus,
    systemBus: system,
    config: options.folders.config,
  });
  const textIndex = linuxTextIndex({
    bus: sessionBus,
    config: options.folders.config,
    home: options.folders.home,
  });
  const notices = busNotices(sessionBus, options.app);
  const releases: (() => void | Promise<void>)[] = [
    useComputerCalendar(),
    useComputerFormats(),
    setNotifyWorkerTransport(notices),
    showStatusIcons(sessionBusAddress, options.app.id),
    async () => {
      // One said while the app quits.
      await lastWait(notices.told(), "the last notifications");
      for (const opened of [session, systemBus])
        opened?.then(
          (bus) => {
            bus.close();
          },
          () => {},
        );
    },
    otherPrograms(options.folders, sessionBus, options.programs),
    groupWindows(sessionBus),
    followPopupRoom(sessionBus, options.popupRoom),
    bindSeam("bindComputerNameHost", () => bindComputerNameHost(linuxComputerName(system))),
    bindSeam("bindDriveHost", () => bindDriveHost(drives)),
    announceDrives(drives),
    () => {
      drives.dispose();
    },
    bindSeam("bindFileServersHost", () => bindFileServersHost(servers)),
    announceServers(servers),
    () => {
      servers.dispose();
    },
    bindSeam("bindTextIndexHost", () => bindTextIndexHost(textIndex)),
    () => {
      textIndex.dispose();
    },
    bindSeam("bindSystemNetworkHost", () => bindSystemNetworkHost(network)),
    () => {
      network.dispose();
    },
    bindSeam("bindBluetoothHost", () => bindBluetoothHost(bluetooth)),
    () => {
      bluetooth.dispose();
    },
    bindSeam("bindPrintingHost", () => bindPrintingHost(printing)),
    () => {
      printing.dispose();
    },
    bindSeam("bindInputDevicesHost", () => bindInputDevicesHost(inputDevices)),
    () => {
      inputDevices.dispose();
    },
    bindSeam("bindYoreNetServiceHost", () => bindYoreNetServiceHost(yoreNet)),
    () => {
      yoreNet.dispose();
    },
    bindSeam("bindNetworkHost", () => bindNetworkHost(linuxNetwork(peerConnection))),
    bindSeam("bindPeerConnectionProvider", () => bindPeerConnectionProvider(peerConnection)),
    bindSeam("bindServiceStorageHost", () =>
      bindServiceStorageHost({
        transaction(...args) {
          privateFolder(options.records);
          return (storage ??= createNativeServiceStorage(options.records)).transaction(...args);
        },
      }),
    ),
    () => {
      void storage?.dispose();
    },
    bindSeam("bindScreenLockHost", () =>
      bindScreenLockHost({
        lock() {
          sessionBus()
            .then((bus) => askDesktop(bus, "Lock"))
            .catch((error: unknown) => {
              console.warn("[lock] the desktop was not asked:", String(error));
            });
        },
      }),
    ),
    bindSeam("bindPrivateContentHost", () =>
      bindPrivateContentHost(linuxPrivateContent(sessionBus)),
    ),
    bindSeam("bindInactiveWindowHost", () =>
      bindInactiveWindowHost(linuxInactiveWindows(sessionBus)),
    ),
    bindSeam("bindPermissionQuestionHost", () =>
      bindPermissionQuestionHost(linuxPermissionQuestions(sessionBus)),
    ),
    bindSeam("bindPtyHost", () => bindPtyHost(linuxPtyHost)),
    bindSeam("bindDesktopEffectsHost", () =>
      bindDesktopEffectsHost(() =>
        (process.env["XDG_CURRENT_DESKTOP"] ?? "").split(":").includes("Yore"),
      ),
    ),
    bindSeam("bindSocketHost", () => bindSocketHost(linuxSocketHost)),
    bindSeam("bindGamepadHost", () => bindGamepadHost(nativeGamepadHost)),
    clearNativeGamepads,
    bindSeam("bindProcessHost", () => bindProcessHost(linuxProcessHost(process.getuid?.() ?? 0))),
    bindSeam("bindSystemSoundHost", () => bindSystemSoundHost(sound)),
    sound.subscribe(restoreAudioPreferences),
    () => {
      sound.dispose();
    },
  ];
  return async () => {
    // (All at once, but for what is waited for.)
    await Promise.all(releases.reverse().map((release) => release()));
  };
}

/** The Run key, where nothing in this program had a use for it. */
async function askToRun(): Promise<void> {
  try {
    const bus = await connectDBus(sessionBusAddress());
    await askDesktop(bus, "Run").finally(() => {
      bus.close();
    });
  } catch {
    // Another desktop has keys of its own.
  }
}

export function linuxAppRoot(
  folders: XdgFolders,
  uid: number,
  shared: Pick<StandaloneRoot, "attach" | "pictures"> = {},
  /** What other programs know it by, where that is not the app's id. */
  program?: string,
  /** Started only for a script to ask it something. */
  told = false,
): PackagedAppRoot {
  const own = linuxYoreFolders(folders);
  let running: { readonly id: string; readonly program: string } | null = null;
  let programs: LinuxPrograms | null = null;
  let popupRoom: PopupRoom | null = null;
  const pictures = neighborPictures();
  const trash = createXdgTrash({
    home: join(folders.data, "Trash"),
    uid,
    volumes: mountedVolumes,
  });
  return {
    platformName: "linux-app",
    appData: own.appData,
    settings: own.settings,
    closed: linuxClosedFolders(folders),
    bind: (app) => {
      running = { id: app.id, program: program ?? app.id };
      const release = bindLinuxAppSeams({
        app: { ...app, id: running.program },
        folders,
        records: own.records,
        rtc: join(dirname(process.execPath), "libyore-rtc.so"),
        programs: (known) => {
          programs = known;
        },
        popupRoom: (room) => {
          popupRoom = room;
        },
      });
      return async () => {
        const released = release();
        pictures.close();
        await released;
      };
    },
    present: {
      platformName: "linux-app",
      isApple: false,
      menuBar: false,
      osFrameGestures: true,
      seeThroughPopups: true,
      popupRoom: () => popupRoom,
      inputWakes: true,
      print: printFrom,
      // A window the desktop shows nowhere is suspended (`isSuspended`), but
      // an app here never counts as hidden, so it stays in touch.
      visibility: { hidden: () => false, onChange: () => () => {} },
      filePanels: () => {
        providePickerBrowseView(() =>
          import("../../file-manager/file-browse-view.ts").then(
            (module) => module.createPickerBrowseView,
          ),
        );
        return {
          ...yoreFilePanelHost,
          trash: (path, at) => (at === undefined ? trash.trash(path) : trash.trash(at, path)),
        };
      },
      // Not xdg-open: it would start the browser with this app's environment,
      // and no leave to come to the front.
      async openWeb(url) {
        if (!programs) throw new Error("The programs are not known yet");
        await programs.openAddress(url);
      },
      files: {
        folders: linuxNamedFolders(folders),
        neighbors: () => mountedNeighbors(folders),
        neighborPicture: pictures.get,
        yoreFolders: [join(folders.data, "yore"), own.settings],
        folderKind: (path) => folderKind(path, linuxUserPlaces(folders)),
        isShared: (path) => isRemotePath(path, folders.home),
        trash,
        launcher: (path) =>
          launcherAt(
            path,
            [folders.data, ...folders.dataDirs],
            process.env["LANG"] ?? "",
            linuxYoreFolders(folders).appData,
          ),
        shortcut(name, url, icon) {
          const label = name.replace(/\.desktop$/, "");
          return {
            name: `${label}.desktop`,
            text: desktopLinkText({ name: label, url, ...(icon ? { icon } : {}) }),
          };
        },
      },
      ...shared,
      opensByItself: () => !told,
      started: async () => {
        // A session that starts again is the user's: it opens as usual.
        told = false;
        const unhear = onRunKey(() => {
          void askToRun();
        });
        const unanswer = running ? await answerScripts(running) : null;
        return () => {
          unhear();
          unanswer?.();
        };
      },
    },
  };
}
