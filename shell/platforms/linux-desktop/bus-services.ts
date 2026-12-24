// What the desktop is to the rest of the system, over D-Bus: it shows other
// programs' notifications and tray icons, and shows the network, Bluetooth, the
// battery and what prints in its own tray. Each stands alone: one that cannot start says why in the
// log, and the desktop goes on without it.
import {
  DESKTOP_BUS,
  DESKTOP_PATH,
  senderPid,
  type PopupRoom,
} from "../../../sdk/platform/native/linux/desktop-bus.ts";
import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import {
  connectDBus,
  sessionBusAddress,
  type DBusConnection,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { fileSockets } from "../../../sdk/platform/native/linux/dbus/files.ts";
import type { NamedIcons } from "./named-icons.ts";
import { hearDrivesLeave, openDrives } from "../../../sdk/platform/native/linux/drives.ts";
import { bindDriveHost, type DriveHost } from "../../../sdk/platform/drives.ts";
import { bindFileServersHost } from "../../../sdk/platform/file-servers.ts";
import { linuxFileServers } from "../../../sdk/platform/native/linux/file-servers-bus.ts";
import { fileDevices } from "../../../sdk/platform/native/linux/usb/devices.ts";
import { announceDrives, announceServers } from "../../../sdk/system/files/internal/drives.ts";
import { openEntry } from "../../../sdk/system/files/internal/file-opener.ts";
import type { PrintingHost } from "../../../sdk/platform/printing.ts";
import { stat, writeBlob } from "../../../sdk/system/files.ts";
import { sharingEnabledProp } from "../../../sdk/system/neighbors/identity.ts";
import { notify } from "../../../sdk/system/notify.ts";
import {
  followLoginSession,
  type LoginSession,
} from "../../../sdk/platform/native/linux/login-session.ts";
import { serveDesktop, type DesktopScreen, type DesktopVisits } from "./desktop-service.ts";
import { PLAY_KEYS } from "./media-keys.ts";
import { picturesAtOnce } from "./pictures.ts";
import { followPlayers, type Players } from "./players.ts";
import { showPlaying } from "./playing-tray.ts";
import { serveScreenSaver, type StayAwake } from "./stay-awake.ts";
import type { Computer } from "./computer.ts";
import type { ScreenLock } from "./lock.ts";
import { bindBluetoothHost } from "../../../sdk/platform/bluetooth.ts";
import { openKeyboardList } from "../../../sdk/platform/native/linux/bluetooth-keyboards.ts";
import { openBluez, pairedInputs } from "../../../sdk/platform/native/linux/bluez.ts";
import { openNetworkManager } from "../../../sdk/platform/native/linux/network-manager.ts";
import { holdPowerKey, type PowerKey } from "../../../sdk/platform/native/linux/power-key.ts";
import { openCups } from "../../../sdk/platform/native/linux/cups/cups.ts";
import { followCups } from "../../../sdk/platform/native/linux/cups/running.ts";
import { pipeWireReaders } from "../../../sdk/platform/native/linux/camera-graph.ts";
import { followCameraUse } from "../../../sdk/platform/native/linux/camera-use.ts";
import { signal } from "../../../sdk/std/signal.ts";
import { changeBrightness, followOnBattery } from "../../../sdk/platform/native/linux/power.ts";
import { bindSystemNetworkHost } from "../../../sdk/platform/system-network.ts";
import { bindSystemUpdatesHost } from "../../../sdk/platform/system-updates.ts";
import { linuxUpdates } from "../../../sdk/platform/native/linux/updates.ts";
import type { CanvasPixels } from "../../../sdk/gui/toolkit.ts";
import { openApp } from "../../../sdk/system/apps.ts";
import type { GlyphSpec } from "../../../sdk/system/icons.ts";
import { getMasterVolume, isMuted, setMasterVolume, setMuted } from "../../../sdk/system/audio.ts";
import { dispatchUrl } from "../../../sdk/system/urls.ts";
import { bindSeam } from "../seams.ts";
import { servePolkitAgent } from "../../../sdk/platform/native/linux/polkit.ts";
import { createTurns } from "../../../sdk/platform/native/linux/turns.ts";
import { serveKeyring, type KeyringSession } from "./keyring-session.ts";
import { permissionPrompt } from "./permission-dialog.ts";
import { noticeSettings, showsNotice } from "../../../sdk/system/notices.ts";
import { createNoticeLog } from "./notice-log.ts";
import { serveNotifications } from "./notifications.ts";
import { servePortal, type PortalOptions } from "./portal.ts";
import { serveStatusItems, themePicture } from "./status-items.ts";
import { runScreenReader, type ScreenReaderOptions } from "./screen-reader.ts";
import { showLayout, showListening, showQuiet, showWatching } from "./settings-tray.ts";
import { printPortal, type PrintPortalOptions } from "./print-portal.ts";
import { showPrinting, tellFailedPrint, tellNotPrinted } from "./print-tray.ts";
import { showBattery, showBluetooth, showNetwork } from "./status-tray.ts";
import { showUpdates } from "./updates-tray.ts";
import { showSharingIcon } from "../../tray/sharing-icon.ts";
import { showSyncIcon } from "../../tray/sync-icon.ts";
import { followRemoteDesktop } from "../linux-app/remote-desktop-service.ts";
import { followSharing } from "../linux-app/sharing-service.ts";
import { followSync } from "../linux-app/sync-service.ts";

const TRAY_PICTURE = 32;
const STEP = 0.05;

/** A user's name, from wherever this computer keeps its users. */
const userName = (uid: number) =>
  new Promise<string | null>((resolve) => {
    execFile("getent", ["passwd", String(uid)], { timeout: 5000 }, (_error, line) => {
      resolve(line.split(":")[0] || null);
    });
  });

/** Says when a drive is plugged in, and offers to open it. */
function tellDrives(drives: DriveHost): () => void {
  // Those there when the desktop starts are nothing new.
  let started = false;
  setTimeout(() => {
    started = true;
  }, 3000);
  return drives.subscribe((came) => {
    if (!started) return;
    for (const path of came) {
      const drive = drives.mounted().find((each) => each.path === path);
      if (!drive) continue;
      notify("Connected", { title: drive.label, actions: ["Open", "Eject"] }, (action) => {
        const done =
          action === "Eject"
            ? drives.eject(path)
            : stat(path).then((entry) => (entry ? openEntry(entry) : undefined));
        done.catch((error: unknown) => {
          notify(error instanceof Error ? error.message : String(error), { title: drive.label });
        });
      });
    }
  });
}

export interface BusServicesOptions {
  readonly icons: NamedIcons;
  /** A picture file as pixels, at most `size` wide. */
  decode(bytes: Uint8Array, size: number): Promise<CanvasPixels>;
  /** Lets the program answering a notice bring its window forward. */
  activationToken(): string;
  readonly focus: Parameters<typeof serveDesktop>[1];
  readonly lock: ScreenLock;
  readonly portal: Omit<PortalOptions, "stayAwake" | "keepFromSleep">;
  /** Has the user say how another program prints. */
  askPrint: PrintPortalOptions["ask"];
  /** The native library: files come over a bus through it alone. */
  readonly library: string;
  readonly screen: DesktopScreen & StayAwake & { sleeping(): void; awake(): void };
  readonly visits: DesktopVisits;
  /** The largest a menu may be on any monitor. */
  popupRoom(): PopupRoom;
  onPopupRoom(changed: () => void): () => void;
  /** This is the session's desktop: no other has its name on the bus. */
  owned(): void;
  /** Keeps those who look from another computer out of a question, which
   *  `cancel` takes away unanswered. */
  keepPrivate(cancel?: () => void): () => void;
  /** The system bus: the computer's own services. */
  readonly system: Promise<DBusConnection>;
  readonly computer: Pick<Computer, "keepFromSleep">;
  /** Whether the desktop answers the computer's power key. */
  readonly takesPowerKey: boolean;
  /** A program's name, by the id it gives the portal. */
  nameOf(app: string): string;
  /** Its icon, by that id; null for a program that is not installed. */
  iconOf(app: string): GlyphSpec | null;
  /** That of a process the desktop started; null for any other. */
  programOf(pid: number): string | null;
  /** Starts the desktop again, once the user's programs have closed. */
  restart(): void;
  /** The user's cache. */
  readonly cache: string;
  /** The user's settings. */
  readonly config: string;
  /** Where the user's programs keep their data. */
  readonly dataFolder: string;
  /** A screen reader runs on this desktop, not on the one it is a window of. */
  readonly reader: ScreenReaderOptions | null;
  readonly keyring: Pick<KeyringSession, "runtime" | "atLogin" | "checkLogin">;
  /** Resolves when what is on the screens now has been shown. */
  shown(): Promise<void>;
}

export interface BusServices {
  /** Answers a key that is the computer's and no program's (volume,
   *  brightness), by its evdev code; false for any other. */
  key(evdev: number, down: boolean): boolean;
  /** Whether the computer runs on its battery now. */
  isOnBattery(): boolean;
  /** Whether the power key is the desktop's to answer now, not logind's. */
  hasPowerKey(): boolean;
  /** The screen is locked, or no more: the login is told, and drives plugged
   *  in meanwhile are mounted. */
  lockChanged(locked: boolean): void;
  dispose(): void;
}

export function startBusServices(options: BusServicesOptions): BusServices {
  const ended = new AbortController();
  const stops: Array<() => void> = [];
  const own = (stop: () => void) => {
    if (ended.signal.aborted) stop();
    else stops.push(stop);
  };
  const open = (what: string, bus: Promise<DBusConnection>) => {
    bus.then(
      (made) => {
        own(() => {
          made.close();
        });
        made.onLost(() => {
          console.warn(`[linux-desktop] the ${what} bus is gone: its services stop`);
        });
      },
      (error: unknown) => {
        console.warn(`[linux-desktop] no ${what} bus:`, String(error));
      },
    );
    return bus;
  };
  const session = open(
    "session",
    Promise.resolve().then(() => connectDBus(sessionBusAddress())),
  );
  const system = open("system", options.system);
  const start = (
    what: string,
    bus: Promise<DBusConnection>,
    begin: (bus: DBusConnection) => Promise<() => void> | (() => void),
  ) => {
    bus
      .then(async (made) => {
        own(await begin(made));
      })
      .catch((error: unknown) => {
        if (!ended.signal.aborted) console.warn(`[linux-desktop] ${what}:`, String(error));
      });
  };

  const notices = createNoticeLog();
  start("desktop", session, async (bus) => {
    const stop = await serveDesktop(bus, options.focus, options.screen, {
      notices,
      visits: options.visits,
      popupRoom: () => options.popupRoom(),
      restart: () => {
        options.restart();
      },
      keepPrivate: (cancel) => options.keepPrivate(cancel),
    });
    options.owned();
    const stops = [
      options.screen.onHolders(() => {
        bus.emit(DESKTOP_PATH, DESKTOP_BUS, "ScreenHoldersChanged");
      }),
      options.onPopupRoom(() => {
        bus.emit(DESKTOP_PATH, DESKTOP_BUS, "RoomChanged");
      }),
      notices.onChange(() => {
        bus.emit(DESKTOP_PATH, DESKTOP_BUS, "NoticesChanged");
      }),
      stop,
    ];
    return () => {
      for (const each of stops) each();
    };
  });
  const atOnce = picturesAtOnce();
  const namedPicture = (program: string, name: string, size: number, folder = "") =>
    atOnce(program, async () => {
      const found = await options.icons.read(program, name, size, folder);
      return found && themePicture(found.file, found.bytes, (bytes) => options.decode(bytes, size));
    });
  start("notifications", session, (bus) =>
    serveNotifications(bus, {
      activationToken: () => options.activationToken(),
      nameOf: (program) => options.nameOf(program),
      shows: (program, urgent) => showsNotice(noticeSettings(), program, urgent),
      log: notices,
      pictures: {
        ofProgram: (entry) => options.iconOf(entry),
        named: namedPicture,
      },
    }),
  );
  /** The computer's printers, while they are followed. */
  let printers: PrintingHost | null = null;
  // What a program prints comes as an open file.
  const files = open(
    "portal's",
    Promise.resolve().then(() => connectDBus(sessionBusAddress(), fileSockets(options.library))),
  );
  start("portal", files, (bus) =>
    servePortal(bus, {
      ...options.portal,
      more: [
        ...(options.portal.more ?? []),
        (made) =>
          printPortal(made, {
            ask: options.askPrint,
            nameOf: (app) => options.nameOf(app),
            printing: () => printers,
            exists: async (path) => (await stat(path)) !== null,
            save: (path, pdf) => writeBlob(path, pdf),
            failed: tellFailedPrint,
          }),
      ],
      stayAwake: (app, why) => options.screen.hold({ who: options.nameOf(app), why }),
      keepFromSleep: (app, why) =>
        options.computer.keepFromSleep({ who: options.nameOf(app), why }),
    }),
  );
  start("screen saver", session, (bus) => serveScreenSaver(bus, options.screen));
  start("tray", session, (bus) =>
    serveStatusItems(bus, {
      icon: (name, folder, program) => namedPicture(program, name, TRAY_PICTURE, folder),
      gone: (program) => {
        options.icons.forget(program);
      },
    }),
  );
  const { reader } = options;
  if (reader) start("screen reader", session, (bus) => runScreenReader(bus, reader));
  const turns = createTurns();
  start("keyring", session, (bus) =>
    serveKeyring(bus, {
      ...options.keyring,
      data: options.dataFolder,
      turns,
      locked: () => options.lock.locked(),
      keepPrivate: (cancel) => options.keepPrivate(cancel),
      signal: ended.signal,
    }),
  );
  start("permission", system, (bus) =>
    servePolkitAgent(bus, {
      turns,
      session: process.env["XDG_SESSION_ID"] ?? "",
      uid: userInfo().uid,
      userName,
      prompt(request) {
        const prompt = permissionPrompt(request);
        const release = options.keepPrivate(() => {
          prompt.cancel();
        });
        return {
          ask: (question, secret, refused) => prompt.ask(question, secret, refused),
          close() {
            prompt.close();
            release();
          },
        };
      },
      locale: process.env["LANG"] ?? "C",
    }),
  );
  let powerKey: PowerKey | null = null;
  if (options.takesPowerKey)
    start("power key", system, (bus) => {
      const key = holdPowerKey(bus);
      powerKey = key;
      return () => {
        key.dispose();
      };
    });
  let login: LoginSession | null = null;
  /** The holds for programs that asked logind to wait with idleness. */
  let idle: (() => void)[] = [];
  const letIdle = () => {
    for (const release of idle.splice(0)) release();
  };
  start("login", system, async (bus) => {
    const made = await followLoginSession(bus, {
      id: process.env["XDG_SESSION_ID"] ?? "",
      lock: () => {
        options.lock.lock();
      },
      unlock: () => {
        options.lock.unlock();
      },
      async sleeping() {
        options.screen.sleeping();
        options.lock.lock();
        await options.shown();
      },
      awake: () => {
        options.screen.awake();
      },
      uid: userInfo().uid,
      idleHeld(by) {
        const next = by.map((each) => options.screen.hold(each));
        letIdle();
        idle = next;
      },
    });
    login = made;
    if (options.lock.locked()) made.setLocked(true);
    return () => {
      made.dispose();
      letIdle();
    };
  });
  start("network", system, (bus) => {
    const network = openNetworkManager(bus);
    const unbind = bindSeam("bindSystemNetworkHost", () => bindSystemNetworkHost(network));
    showNetwork(ended.signal, {
      choose: () => void dispatchUrl("chooser:wifi"),
      settings: () => void openApp("settings-network"),
    });
    return () => {
      unbind();
      network.dispose();
    };
  });
  start("updates", system, () => {
    const updates = linuxUpdates({
      system: () => system,
      session: () => session,
      cache: options.cache,
      daily: true,
    });
    const unbind = bindSeam("bindSystemUpdatesHost", () => bindSystemUpdatesHost(updates));
    if (!updates) return unbind;
    const hide = showUpdates(updates, () => {
      void openApp("software-update");
    });
    return () => {
      hide();
      unbind();
      updates.dispose();
    };
  });
  start("sync", session, (bus) => {
    const release = followSync(() => Promise.resolve(bus));
    const hide = showSyncIcon({ open: () => void openApp("settings-sync") });
    return () => {
      hide();
      release();
    };
  });
  start("sharing", session, (bus) => {
    // Until `yore-netd` says otherwise.
    sharingEnabledProp.set(false);
    const releases = [
      followSharing(() => Promise.resolve(bus)),
      followRemoteDesktop(() => Promise.resolve(bus)),
      // Whoever sees the desktop or has a shell has an icon of their own
      // (visitors.ts).
      showSharingIcon(),
    ];
    return () => {
      for (const release of releases.reverse()) release();
    };
  });
  start("bluetooth", system, (bus) => {
    const keyboards = openKeyboardList();
    const bluetooth = openBluez(bus, { keyboards });
    // Whoever has a keyboard from before there was a list keeps it.
    const begin = () => {
      const state = bluetooth.read();
      if (!state) return;
      began();
      try {
        // Of nothing it still leaves the login screen its copy.
        keyboards.add(keyboards.addresses() === null ? pairedInputs(state) : []);
      } catch (error) {
        console.warn("[bluetooth] the paired keyboards are not listed:", String(error));
      }
    };
    const began = bluetooth.subscribe(begin);
    begin();
    const unbind = bindSeam("bindBluetoothHost", () => bindBluetoothHost(bluetooth));
    showBluetooth(ended.signal, () => void dispatchUrl("chooser:sound"));
    return () => {
      unbind();
      bluetooth.dispose();
    };
  });
  start("printing", system, async (bus) => {
    let tell = (_runs: boolean) => {};
    let runs = false;
    const stop = await followCups(bus, (now) => {
      runs = now;
      tell(now);
    });
    const printing = openCups({
      bus: () => Promise.resolve(bus),
      onlyWhile(told) {
        tell = told;
        told(runs);
        return () => {
          tell = () => {};
        };
      },
      failed: tellNotPrinted,
    });
    showPrinting(ended.signal, printing, () => void openApp("printing"));
    printers = printing;
    return () => {
      printers = null;
      stop();
      printing.dispose();
    };
  });
  start("drives that leave", session, hearDrivesLeave);
  let mountWaiting = () => {};
  start("drives", system, (bus) => {
    const drives = openDrives({
      bus: () => Promise.resolve(bus),
      session: () => session,
      uid: userInfo().uid,
      // Nobody is there to have plugged it in: a file system can attack what
      // reads it.
      automount: () => !options.lock.locked(),
    });
    mountWaiting = () => {
      drives.mountWaiting();
    };
    const unbind = bindSeam("bindDriveHost", () => bindDriveHost(drives));
    const quiet = announceDrives(drives);
    const told = tellDrives(drives);
    return () => {
      told();
      quiet();
      unbind();
      drives.dispose();
    };
  });
  // The desktop reads nothing over the network for a picture of it.
  start("file servers", session, (bus) => {
    const servers = linuxFileServers({
      bus: () => Promise.resolve(bus),
      systemBus: () => system,
      config: options.config,
    });
    const unbind = bindSeam("bindFileServersHost", () => bindFileServersHost(servers));
    const quiet = announceServers(servers);
    // What is plugged in from here on, udev tells (yore-devices.service).
    if (fileDevices().length)
      servers.lookForDevices().catch((error: unknown) => {
        console.warn("[file-servers] what is plugged in is not known:", String(error));
      });
    return () => {
      quiet();
      unbind();
      servers.dispose();
    };
  });
  showQuiet(ended.signal);
  showLayout(ended.signal);
  showListening(ended.signal);
  const watchers = signal<readonly string[]>([]);
  showWatching(ended.signal, watchers);
  try {
    own(
      followCameraUse(
        (programs) => {
          watchers.set(programs);
        },
        (pid) => options.programOf(pid),
        {
          nameOf: (app) => options.nameOf(app),
          readers: (pid) =>
            pipeWireReaders(pid, async () =>
              senderPid(await session, "org.freedesktop.portal.Desktop"),
            ),
        },
      ),
    );
  } catch (error) {
    console.warn("[linux-desktop] who uses a camera is not known:", String(error));
  }
  let onBattery = false;
  start("battery", system, (bus) => {
    showBattery(bus, ended.signal);
    return followOnBattery(bus, (on) => {
      onBattery = on;
    });
  });

  const louder = (by: number) => {
    if (isMuted()) setMuted(false);
    setMasterVolume(Math.min(1, Math.max(0, getMasterVolume() + by)));
  };
  const brighter = (by: number) => {
    system
      .then((bus) => changeBrightness(bus, by))
      .catch((error: unknown) => {
        console.warn("[linux-desktop] brightness:", String(error));
      });
  };
  const keys = new Map<number, () => void>([
    [
      113,
      () => {
        setMuted(!isMuted());
      },
    ],
    [
      114,
      () => {
        louder(-STEP);
      },
    ],
    [
      115,
      () => {
        louder(STEP);
      },
    ],
    [
      224,
      () => {
        brighter(-STEP);
      },
    ],
    [
      225,
      () => {
        brighter(STEP);
      },
    ],
  ]);
  let players: Players | null = null;
  start("players", session, (bus) => {
    const following = followPlayers(bus);
    players = following;
    showPlaying(following, ended.signal);
    return () => {
      following.dispose();
    };
  });
  for (const [evdev, member] of PLAY_KEYS)
    keys.set(evdev, () => {
      players?.tell(member).catch((error: unknown) => {
        console.warn("[linux-desktop] the player was not asked:", String(error));
      });
    });
  return {
    isOnBattery: () => onBattery,
    hasPowerKey: () => powerKey?.held() === true,
    lockChanged(locked) {
      login?.setLocked(locked);
      if (!locked) mountWaiting();
    },
    key(evdev, down) {
      const run = keys.get(evdev);
      if (run && down) run();
      return run !== undefined;
    },
    dispose() {
      ended.abort();
      for (const stop of stops.splice(0).reverse()) stop();
    },
  };
}
