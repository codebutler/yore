// Yore's desktop as a Linux session: the taskbar, the Start menu, the desktop
// folder and the window manager in one process that is also the Wayland
// compositor. No app runs in it. What the Start menu, a double click or a link
// opens is a program with a process of its own, and its windows come back as
// Wayland clients (shell/platforms/linux-desktop/clients.ts).
//
// This is a YoreOS host adapter, like the Bun and iOS desktops. Its files are
// the user's own: the first login adds what a new home has, and nothing there is
// ever replaced (shell/system-defaults.ts, `kept`). What a program does
// for itself (YoreNet, mail, the virtual network, disc packages) is not here.
import { dirname, join } from "node:path";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { networkInterfaces, userInfo } from "node:os";
import { pathToFileURL } from "node:url";
import { bindAudioHost } from "../../../sdk/platform/audio-host.ts";
import { bindAudioAssets } from "../../../sdk/platform/audio-assets.ts";
import { bindAudioTasks } from "../../../sdk/platform/audio-task.ts";
import { bindImageScalingHost } from "../../../sdk/platform/blob.ts";
import { bindCanvasImageHost } from "../../../sdk/platform/canvas.ts";
import { bindClipboardHost } from "../../../sdk/platform/clipboard.ts";
import { bindCompressionHost } from "../../../sdk/platform/compression.ts";
import { bindDisplayHost } from "../../../sdk/platform/display.ts";
import { bindFontsReady } from "../../../sdk/platform/fonts.ts";
import { bindLifecycleHost } from "../../../sdk/platform/lifecycle.ts";
import { bindAudioMedia } from "../../../sdk/platform/media.ts";
import { bindMobileHost } from "../../../sdk/platform/mobile.ts";
import { nativeAudioAssets } from "../../../sdk/platform/native/audio/assets.ts";
import { nativeAudioMedia } from "../../../sdk/platform/native/audio/media.ts";
import { bindVideoMedia } from "../../../sdk/platform/video-media.ts";
import { openApartFilm, openApartSound } from "../../../sdk/platform/native/linux/apart.ts";
import { linuxVideoMedia } from "../../../sdk/platform/native/linux/video-media.ts";
import { nativeAudioTasks } from "../../../sdk/platform/native/audio/tasks.ts";
import { createNativeCanvasImageHost } from "../../../sdk/platform/native/canvas-image-host.ts";
import { createLinuxClipboard } from "../../../shell/platforms/linux-desktop/clipboard.ts";
import { createNativeImageScaling } from "../../../sdk/platform/native/image-scaling.ts";
import type { DesktopRect } from "../../../sdk/platform/desktop-area.ts";
import {
  installScreens,
  onScreensChange,
  primaryScreen,
  screens,
} from "../../../sdk/platform/screens.ts";
import type { LinuxDisplay, LinuxScreen } from "../../../sdk/platform/native/linux/display.ts";
import { leaveLoginLook } from "../../../sdk/platform/native/linux/login-look.ts";
import { openKeyboardList } from "../../../sdk/platform/native/linux/bluetooth-keyboards.ts";
import { eisConnections } from "../../../sdk/platform/native/linux/eis.ts";
import { openLinuxKeyboard } from "../../../sdk/platform/native/linux/keyboard.ts";
import { listLayouts } from "../../../sdk/platform/native/linux/keyboard-layouts.ts";
import {
  onKeyboardInUseChange,
  onPointerSettingsChange,
  pointerSettings,
} from "../../../sdk/system/input.ts";
import { followKeyboard, ownKeyboard } from "../../../shell/platforms/linux-desktop/typing.ts";
import { createUninstaller } from "../../../shell/platforms/linux-desktop/uninstall.ts";
import { keepOutOfDumps } from "../../../sdk/platform/native/linux/core-dumps.ts";
import { privateFolder } from "../../../sdk/platform/native/private-folder.ts";
import { makeUserFolders, type XdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import {
  startWaylandServer,
  type WaylandServer,
} from "../../../sdk/platform/native/linux/wayland/server.ts";
import {
  createClientSurfaces,
  type ClientSurfaces,
} from "../../../sdk/platform/native/linux/wayland/surfaces.ts";
import { createNativeNetwork } from "../../../sdk/platform/native/network.ts";
import { createNativePixelEncoding } from "../../../sdk/platform/native/pixel-encoding.ts";
import { bindCopyRangeHost } from "../../../sdk/platform/copy-range.ts";
import { createCopyRanges } from "../../../sdk/platform/native/linux/copy-range.ts";
import { createNativeThumbnails } from "../../../sdk/platform/native/thumbnails.ts";
import { createNativePixelWorkerSurfaces } from "../../../sdk/platform/native/pixels/worker-surfaces.ts";
import { bunRealFileOperations } from "../../../sdk/platform/native/real-files.ts";
import { nativeWorkerHost } from "../../../sdk/platform/native/worker-host.ts";
import { bindNetworkHost } from "../../../sdk/platform/network-host.ts";
import { bindPdfEngine } from "../../../sdk/platform/pdf.ts";
import { createPdfiumEngine } from "../../../sdk/platform/pdfium/engine.ts";
import { bindPixelEncodingHost } from "../../../sdk/platform/pixel-encoding.ts";
import { bindPreferences } from "../../../sdk/platform/preferences.ts";
import { bindRealFileOperations } from "../../../sdk/platform/real-files.ts";
import { createWorkContext } from "../../../sdk/platform/native/work-context.ts";
import { bindCallingContext } from "../../../sdk/system/program/internal/calling.ts";
import {
  skiaControlBounds,
  skiaDesktopBackgroundAt,
} from "../../../sdk/platform/renderer/skia-desktop-queries.ts";
import { bindSessionHost, type SessionAction } from "../../../sdk/platform/session.ts";
import { bindStorageHost } from "../../../sdk/platform/storage-host.ts";
import { createUserFileVersions } from "../../../shell/platforms/user-file-versions.ts";
import { bindRealFileVersions } from "../../../sdk/system/files/internal/real-file-versions.ts";
import { streamCompressionHost } from "../../../sdk/platform/stream-compression.ts";
import { engineWasmHost } from "../../../sdk/platform/engine-wasm.ts";
import { bindThumbnailEngine } from "../../../sdk/platform/thumbnails.ts";
import { bindWasmHost } from "../../../sdk/platform/wasm.ts";
import { bindWorkerHost } from "../../../sdk/platform/worker-host.ts";
import {
  registerAppProvider,
  registerProvidedApp,
  unregisterProvidedApp,
} from "../../../sdk/system/apps.ts";
import { openLinuxSound } from "../../../sdk/platform/native/linux/sound.ts";
import { bindPrivateContentHost } from "../../../sdk/platform/private-content.ts";
import { plainText } from "../../../sdk/platform/native/linux/plain-text.ts";
import { bindScreenLockHost } from "../../../sdk/platform/screen-lock.ts";
import { checkPassword, uncounted } from "../../../sdk/platform/native/linux/pam.ts";
import {
  createPictureReader,
  readPictureFile,
} from "../../../sdk/platform/native/linux/pictures-apart.ts";
import { taskbarCovered, taskbarOverlaid } from "../../../shell/taskbar/covered.ts";
import { createScreenLock, isLockKey } from "../../../shell/platforms/linux-desktop/lock.ts";
import { openLogin } from "../../../shell/platforms/linux-desktop/own-login.ts";
import { askAboutStrangers } from "../../../shell/platforms/linux-desktop/stranger-view.ts";
import { createStrangers } from "../../../shell/platforms/linux-desktop/strangers.ts";
import { openLockScreen } from "../../../shell/platforms/linux-desktop/lock-view.ts";
import { bindFileOpenersHost } from "../../../sdk/platform/file-openers.ts";
import { neighborsFolder } from "../../../shell/platforms/linux-app/folders.ts";
import { provideOpenWithChooser } from "../../../sdk/system/files/internal/open-with-chooser.ts";
import { createNamedIcons } from "../../../shell/platforms/linux-desktop/named-icons.ts";
import { createProgramIcons } from "../../../shell/platforms/linux-desktop/program-icons.ts";
import { trackTokens } from "../../../shell/platforms/linux-desktop/desktop-service.ts";
import { processAge } from "../../../sdk/platform/native/linux/processes.ts";
import { bindComputerNameHost } from "../../../sdk/platform/computer-name.ts";
import { linuxComputerName } from "../../../sdk/platform/native/linux/computer-name.ts";
import {
  connectDBus,
  systemBusAddress,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { openRunDialog } from "../../../shell/run-dialog.ts";
import { runStartupItems } from "../../../shell/startup.ts";
import { createProgramWatch } from "../../../shell/platforms/linux-desktop/program-watch.ts";
import { startAutostart } from "../../../shell/platforms/linux-desktop/autostart.ts";
import { bindSystemSoundHost } from "../../../sdk/platform/system-sound.ts";
import { restoreAudioPreferences } from "../../../sdk/system/audio/internal/volume.ts";
import { useComputerCalendar } from "../../../sdk/std/internal/calendar.ts";
import { onHoursChange, usesTwelveHours } from "../../../sdk/system/time-format.ts";
import { tellTimeZone, useComputerFormats } from "../../../sdk/platform/native/linux/formats.ts";
import { bindFileSystem } from "../../../sdk/system/files/internal/files-binding.ts";
import { createRealFileSystem } from "../../../sdk/system/files/internal/real-file-system.ts";
import { bindIdentityPersistence } from "../../../sdk/system/identity/internal/identity-persistence.ts";
import {
  MONITOR_ROTATIONS,
  monitorChoices,
  onMonitorChoicesChange,
  publishMonitors,
  watchMonitorTrials,
  type Monitor,
} from "../../../sdk/system/monitors.ts";
import { bindStoragePersistence, nativeStoragePersistence } from "../../../sdk/system/storage.ts";
import { waylandWindowHost } from "../../../sdk/lib/linux/internal/wayland-window-host.ts";
import { composeDesktopHostServices } from "../../../shell/desktop-host-service-composition.ts";
import {
  bindDesktopWorkerFactories,
  type DesktopWorkerFactories,
} from "../../../shell/desktop-worker-factories.ts";
import { PLAIN_DESKTOP_PRESENTATION } from "../../../shell/platforms/desktop-presentation.ts";
import { linuxYoreFolders } from "../../../shell/platforms/linux-app/folders.ts";
import { linuxAppRoot } from "../../../shell/platforms/linux-app/root.ts";
import { startBusServices } from "../../../shell/platforms/linux-desktop/bus-services.ts";
import { bindDesktopApps } from "../../../shell/platforms/linux-desktop/remote-apps.ts";
import { showLogOffDialog } from "../../../shell/boot-session.ts";
import { scaleStep, stepScale } from "../../../shell/platforms/linux-desktop/scale-keys.ts";
import {
  allowControl,
  askingKey,
  mayNotAsk,
  onPermissionsChange,
  savedControl,
  setPermission,
} from "../../../sdk/system/scripting/internal/permissions.ts";
import { createGlobalShortcuts } from "../../../shell/platforms/linux-desktop/global-shortcuts.ts";
import { askForShortcuts } from "../../../shell/platforms/linux-desktop/shortcut-question.ts";
import { createKeyMonitor } from "../../../shell/platforms/linux-desktop/key-monitor.ts";
import { createScreen } from "../../../shell/platforms/linux-desktop/screen.ts";
import { computerHost, createComputer } from "../../../shell/platforms/linux-desktop/computer.ts";
import { capturePortal } from "../../../shell/platforms/linux-desktop/capture-portal.ts";
import { askWhat, askWhere } from "../../../shell/platforms/linux-desktop/capture-view.ts";
import {
  createCapture,
  type CaptureWindow,
} from "../../../shell/platforms/linux-desktop/capture.ts";
import { createPortalSessions } from "../../../shell/platforms/linux-desktop/portal-session.ts";
import {
  createRemoteInput,
  together,
} from "../../../shell/platforms/linux-desktop/remote-input.ts";
import { createProgramQuestions } from "../../../shell/platforms/linux-desktop/program-questions.ts";
import { createProgramControl } from "../../../shell/platforms/linux-desktop/remote-portal.ts";
import {
  openVisitPort,
  type VisitPort,
} from "../../../shell/platforms/linux-desktop/visit-port.ts";
import { askAboutVisit } from "../../../shell/platforms/linux-desktop/visit-question.ts";
import { visitSocket } from "../../../sdk/platform/native/linux/visit-wire.ts";
import {
  createProgramGate,
  createVisitorGate,
} from "../../../shell/platforms/linux-desktop/visitor-gate.ts";
import { screensaverActive } from "../../../sdk/system/screensaver/internal/active.ts";
import { drawsInTheDark } from "../../../shell/platforms/linux-desktop/seen.ts";
import { trayInSight } from "../../../shell/platforms/linux-desktop/tray-icon.ts";
import { createScreenPixels } from "../../../shell/platforms/linux-desktop/screen-pixels.ts";
import { openPipeWireCast } from "../../../sdk/platform/native/linux/cast.ts";
import { windowSystem } from "../../../sdk/gui/internal/window-system.ts";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import { on as busOn } from "../../../sdk/system/bus.ts";
import { beginLaunch } from "../../../sdk/system/apps/internal/launching.ts";
import { TOPIC_WINDOW_OPENED } from "../../../sdk/system/windows/internal/index.ts";
import { confirmDialog } from "../../../sdk/system/dialog.ts";
import { askToAllow } from "../../../sdk/system/dialog/internal/ask-to-allow.ts";
import {
  asksPermission,
  takeQuestionAway,
} from "../../../sdk/system/dialog/internal/permission-questions.ts";
import { notify } from "../../../sdk/system/notify.ts";
import { screenReaderOn } from "../../../sdk/system/screen-reader.ts";
import { stat } from "../../../sdk/system/files.ts";
import { closeAllTaskbarOverlays } from "../../../shell/taskbar/overlay-coordinator.ts";
import { dismissTooltip } from "../../../sdk/gui/internal/tooltips.ts";
import { closeAllMenus } from "../../../sdk/gui/internal/menu-engine.ts";
import { openEntry } from "../../../sdk/system/files/internal/file-opener.ts";
import { observeInput } from "../../../shell/platforms/observed-input.ts";
import { createVisual } from "../../../shell/platforms/linux-desktop/visuals.ts";
import { bindInputObservers, type RawInputSample } from "../../../sdk/platform/input.ts";
import type { Taken } from "../../../shell/platforms/linux-programs/wallpaper/feed.ts";
import { getObstacleRects } from "../../../sdk/system/wallpaper/internal/desktop-obstacles.ts";
import {
  activeSemanticWindow,
  listSemanticWindows,
  onWorkingAreaChange,
  reserveStrut,
  workingArea,
} from "../../../sdk/system/windows/internal/index.ts";
import { glyphForApp } from "../../../sdk/system/icons.ts";
import { pictureDecoder } from "../../../shell/platforms/linux-desktop/pictures.ts";
import { ACCENT_SWATCHES } from "../../../sdk/system/appearance/internal/accent-prefs.ts";
import { createIconTheme } from "../../../sdk/platform/native/linux/icon-theme.ts";
import {
  createLinuxClients,
  type LinuxClients,
} from "../../../shell/platforms/linux-desktop/clients.ts";
import {
  startLinuxPrograms,
  type LinuxPrograms,
} from "../../../shell/platforms/linux-desktop/programs.ts";
import { isRunning } from "../../../sdk/platform/native/linux/scopes.ts";
import { stillSaving } from "../../../sdk/platform/native/linux/still-saving.ts";
import { linuxStartMenuItems } from "../../../shell/platforms/linux-desktop/start-menu.ts";
import {
  outputDamageTotals,
  setOutputDamageDebug,
} from "../../../sdk/platform/renderer/output-damage-debug.ts";
import { presentLinuxSurface } from "../../../shell/platforms/linux-desktop/surface.ts";
import {
  openPackagedStorage,
  type PackagedAppPlatform,
} from "../../../shell/platforms/macos-app/run.ts";
import type { AssetReader } from "../../../shell/platforms/macos-app/window.ts";
import { provideStartMenuItems } from "../../../shell/taskbar/start-menu.ts";
import { createDesktopSession } from "../desktop-composition.ts";
import { nativeFaultHost } from "../faults.ts";
import {
  createSessionEnd,
  type DesktopEnd,
} from "../../../shell/platforms/linux-desktop/session-end.ts";
import { askDespite, askToLeave } from "../../../shell/platforms/linux-desktop/session-end-view.ts";
import { watchEnding } from "./ending.ts";

export interface LinuxDesktopOptions {
  readonly platform: PackagedAppPlatform;
  /** The native library, the Wayland server's. */
  readonly library: string;
  /** The folder of what the desktop reads (fonts, icons, sounds). */
  readonly resources: string;
  readonly folders: XdgFolders;
  readonly workers: DesktopWorkerFactories;
  /** The display, unless the desktop is a window of another session. */
  readonly display: LinuxDisplay | null;
  /** That window's size. */
  readonly size: { readonly width: number; readonly height: number };
}

/** Tells the user's services which display is theirs (a portal, a program the
 *  bus starts), and that the graphical session has begun. They are one set for
 *  all logins of the user, and go by the one that said so last. */
async function announceSession(display: string, x11: string | null): Promise<void> {
  const environment = {
    ...process.env,
    WAYLAND_DISPLAY: display,
    ...(x11 ? { DISPLAY: x11 } : {}),
  };
  const names = ["WAYLAND_DISPLAY", "XDG_CURRENT_DESKTOP", "XDG_SESSION_TYPE"];
  if (x11) names.push("DISPLAY");
  names.push(...Object.keys(process.env).filter((name) => /^(?:LANG|LC_[A-Z]+)$/.test(name)));
  const run = (command: string, args: readonly string[]) =>
    new Promise<void>((done) => {
      execFile(command, [...args], { env: environment }, (error) => {
        if (error) console.warn(`[linux-desktop] ${command}: ${error.message.trim()}`);
        done();
      });
    });
  await run("dbus-update-activation-environment", ["--systemd", ...names]);
  await run("systemctl", ["--user", "start", "yore-session.target"]);
}

/** Lays the screens out as the user chose, now and when they choose again
 *  (the display settings are a program of their own). */
function followMonitorChoices(display: LinuxDisplay): () => void {
  const unwatch = watchMonitorTrials(TRIAL_LIMIT_MS);
  const apply = () => {
    try {
      display.configure(monitorChoices());
    } catch (error) {
      console.error("[linux-desktop] the monitors were not laid out as chosen", error);
    }
  };
  apply();
  const unhear = onMonitorChoicesChange(apply);
  return () => {
    unhear();
    unwatch();
  };
}

/** Has the mice and touchpads behave as the user chose. */
function followPointerSettings(display: LinuxDisplay): () => void {
  let applied = "";
  const apply = () => {
    const settings = pointerSettings();
    const wanted = JSON.stringify(settings);
    if (wanted === applied) return;
    applied = wanted;
    try {
      display.setPointers(settings);
    } catch (error) {
      console.error("[linux-desktop] the pointers are not as chosen", error);
    }
  };
  apply();
  return onPointerSettingsChange(apply);
}

/** A little more than the display settings give the user to say that they see
 *  the monitors. */
const TRIAL_LIMIT_MS = 18_000;
/** The time between two pictures of a wallpaper or saver where the processor
 *  draws in place of a GPU. */
const SOFTWARE_PICTURE_MS = 50;

function asMonitors(screens: readonly LinuxScreen[]): Monitor[] {
  const list = screens.map(asMonitor);
  // Two of one model are told apart by where they are plugged in.
  return list.map((monitor) =>
    list.some((other) => other !== monitor && other.label === monitor.label)
      ? { ...monitor, label: `${monitor.label}, ${monitor.name}` }
      : monitor,
  );
}

function asMonitor(screen: LinuxScreen): Monitor {
  const { name, make, model, enabled, modes, mode, x, y, width, height, scale, rotation } = screen;
  return {
    name,
    label: [make, model].filter(Boolean).join(" ") || name,
    enabled,
    modes: modes.map((each) => ({
      width: each.width,
      height: each.height,
      refresh: each.refresh,
    })),
    mode: mode && { width: mode[0], height: mode[1], refresh: mode[2] },
    x,
    y,
    width,
    height,
    scale,
    rotation: MONITOR_ROTATIONS.find((each) => each === rotation) ?? 0,
    ...(screen.turns ? {} : { cannotTurn: true }),
  };
}

/** The signed-in user's own name, or their account's. */
function userName(): string {
  return userInfo().username;
}

/** Runs the session; how it ended. */
export async function runLinuxDesktop(options: LinuxDesktopOptions): Promise<DesktopEnd> {
  const { platform, folders } = options;
  const runtime = process.env["XDG_RUNTIME_DIR"] ?? `/run/user/${String(process.getuid?.() ?? 0)}`;
  const login = openLogin(runtime, process.env["YORE_SESSION"]);
  // A desktop started in a window of this one is not this login's.
  delete process.env["YORE_SESSION"];
  makeUserFolders(folders);
  const root = linuxAppRoot(folders, process.getuid?.() ?? 0);
  const cleanups: Array<() => void | Promise<void>> = [];
  const push = (release: () => void | Promise<void>) => {
    cleanups.push(release);
  };
  let ended: DesktopEnd = "logoff";
  /** It ends because it was told to. */
  let told = false;
  let ending = "leaving the loop";
  try {
    // The services' own (mail, chat), from before they were closed to others.
    privateFolder(linuxYoreFolders(folders).records);
    const stored = openPackagedStorage(root.appData, "desktop", platform, root.settings);
    push(() => {
      stored.dispose();
    });
    push(useComputerCalendar());
    push(bindStorageHost(stored.storage));
    push(useComputerFormats());
    push(bindStoragePersistence(nativeStoragePersistence));
    if (options.display) {
      push(followMonitorChoices(options.display));
      push(followPointerSettings(options.display));
    }
    let isLocked = () => true;
    let somebodyIsHere = () => {};
    /** Before the devices are first heard. */
    const strangers =
      options.display &&
      createStrangers({
        letIn: options.display.letIn.bind(options.display),
        list: openKeyboardList(),
        lasting: () => !isLocked(),
        proven: () => {
          somebodyIsHere();
        },
      });
    if (strangers) {
      push(() => {
        strangers.dispose();
      });
      strangers.start();
    }
    push(bindIdentityPersistence(stored.identity));
    push(bindWorkerHost(nativeWorkerHost));
    push(bindDesktopWorkerFactories(options.workers));
    push(bindWasmHost(engineWasmHost));
    push(bindCompressionHost(streamCompressionHost));

    const ops = bunRealFileOperations(platform.inodePath, {
      attributes: platform.attributes,
      renameNew: platform.renameNew ?? null,
      exchange: platform.exchange ?? null,
      within: platform.within ?? null,
      openHeld: platform.openHeld,
      blobs: platform.blobs ?? null,
      ...(platform.inodePathNeedsHold ? { inodePathNeedsHold: true } : {}),
    });
    push(bindRealFileOperations(ops));
    push(bindCallingContext(createWorkContext()));
    const files = createRealFileSystem({
      ops,
      appDataRoot: root.appData,
      closed: root.closed,
      records: stored.files,
      ...root.present?.files,
    });
    push(bindFileSystem(files));
    push(bindRealFileVersions(createUserFileVersions(root.appData)));

    const assets: AssetReader = (path) => platform.readAsset(path);
    if (platform.readAssetNow) assets.now = platform.readAssetNow.bind(platform);
    if (platform.rasterizeSvg) assets.rasterizeSvg = platform.rasterizeSvg.bind(platform);

    const sound = openLinuxSound({ follow: true });
    push(() => {
      sound.dispose();
    });
    push(bindSystemSoundHost(sound));
    push(sound.subscribe(restoreAudioPreferences));
    if (platform.audio) {
      const audio = platform.audio();
      push(() => {
        audio.dispose();
      });
      const resources = pathToFileURL(options.resources.replace(/\/*$/, "/")).href;
      const read = async (path: string) => new Uint8Array(await platform.readAsset(path));
      push(bindAudioHost(audio.output));
      // What is in a sound or a film is no concern of this process: if it
      // falls, everything on the screen goes with it.
      push(bindAudioMedia(nativeAudioMedia(audio.output, { read }, openApartSound)));
      push(bindVideoMedia(linuxVideoMedia(read, openApartFilm)));
      const tasks = nativeAudioTasks(audio.output, resources);
      push(() => tasks.dispose());
      push(bindAudioTasks(tasks.create));
      push(bindAudioAssets(nativeAudioAssets(resources)));
    }
    restoreAudioPreferences();
    push(
      bindNetworkHost(
        createNativeNetwork(() =>
          Object.values(networkInterfaces()).some((addresses) =>
            addresses?.some((address) => !address.internal),
          ),
        ),
      ),
    );
    push(bindMobileHost({ coarsePointer: () => false, initializeShell: () => false }));

    const native = platform.native();
    push(() => {
      native.dispose();
    });
    push(bindPixelEncodingHost(createNativePixelEncoding(native.kit)));
    push(bindImageScalingHost(createNativeImageScaling(native.kit)));
    push(bindCanvasImageHost(createNativeCanvasImageHost(native.kit)));
    // The desktop folder's icons show their files' content.
    const thumbnails = createNativeThumbnails(options.library, { films: openApartFilm });
    push(() => thumbnails.dispose());
    push(bindThumbnailEngine(thumbnails.engine));
    const ranges = createCopyRanges();
    push(() => ranges.dispose());
    push(bindCopyRangeHost(ranges.host));
    const pdf = createPdfiumEngine();
    push(() => pdf.dispose());
    push(bindPdfEngine(pdf.engine));

    let server: WaylandServer | null = null;
    /** Hears each turn whether what is drawn is on a screen. */
    let onSeen: ((seen: boolean) => void) | null = null;
    /** The screens are another session's. */
    let elsewhere = false;
    /** The user's services have been told of it. */
    let announced = Promise.resolve();
    let surfaces: ClientSurfaces | null = null;
    const running = () => {
      if (!server) throw new Error("The Wayland server is not running");
      return server;
    };
    push(() => {
      server?.dispose();
    });

    // Every frame that draws a part of the screen is checked against one that
    // draws all of it (scripts/e2e/linux-desktop.ts): slow, and exact.
    if (process.env["YORE_SKIA_OUTPUT_DAMAGE_VERIFY"] === "1") {
      setOutputDamageDebug({ verify: true });
      push(() => {
        const { verified, mismatches } = outputDamageTotals();
        console.log(
          `[skia-output-damage] ${String(verified)} frames checked, ${String(mismatches)} mismatches`,
        );
      });
    }

    const clipboard = createLinuxClipboard(running);
    await presentLinuxSurface({
      native,
      clipboard,
      layout: platform.layout,
      readAsset: assets,
      size: options.size,
      drawsInTheDark: () => drawsInTheDark(options.display, elsewhere),
      ownScreens: options.display !== null,
      turned(seen) {
        options.display?.showPointer();
        onSeen?.(seen);
      },
      workerSurfaces(_app, window) {
        const { geometry } = window.poll().geometry;
        // It draws clients with the window's GL context, so it starts once
        // there is one.
        server = startWaylandServer(options.library, geometry, geometry.scale);
        console.log(
          `[linux-desktop] WAYLAND_DISPLAY=${server.socket}${server.x11 ? ` DISPLAY=${server.x11}` : ""}`,
        );
        if (options.display) {
          const { socket, x11 } = server;
          const announce = () => {
            announced = announceSession(socket, x11);
          };
          announce();
          // The display of a login that ended is gone.
          push(login.onOtherLeft(announce));
        }
        const made = createClientSurfaces({
          native,
          window,
          server: running,
          rest: createNativePixelWorkerSurfaces(native.kit),
        });
        surfaces = made;
        return made.surfaces;
      },
      async startSession(surface) {
        const releases: Array<() => void | Promise<void>> = [];
        const end = new AbortController();
        const release = async () => {
          // A fault nobody asked for must not leave a still picture either.
          if (!told) watchEnding("fault", () => ending);
          const failures: unknown[] = [];
          for (const stop of releases.splice(0).reverse())
            try {
              ending = `releasing ${stop.toString().replaceAll(/\s+/g, " ").slice(0, 160)}`;
              await stop();
            } catch (error) {
              failures.push(error);
            }
          ending = "disposing the surface";
          if (failures.length)
            throw new AggregateError(failures, "Linux desktop session cleanup failed");
        };
        let clients: LinuxClients | null = null;
        let programs: LinuxPrograms | null = null;
        const systemBus = Promise.resolve().then(() => connectDBus(systemBusAddress()));
        systemBus.then(
          (bus) => {
            if (!end.signal.aborted) end.signal.addEventListener("abort", tellTimeZone(bus));
          },
          () => {
            // No system bus: nothing changes the zone.
          },
        );
        const computer = createComputer({ bus: () => systemBus, ask: askDespite });
        const sessionEnd = createSessionEnd({
          windows: () => clients?.windows() ?? [],
          // In another desktop's window, those that save are that one's.
          saving: () => (options.display ? stillSaving(runtime) : []),
          close: (id) => clients?.close(id),
          quit(pid) {
            try {
              if (pid > 1) process.kill(pid, "SIGTERM");
            } catch {
              // It just ended.
            }
          },
          isRunning,
          // In another desktop's window, that one's programs are not this one's.
          stopPrograms: () => programs?.stopAll(options.display !== null) ?? Promise.resolve(),
          ask: askToLeave,
          computer: {
            cleared: (purpose, calledOff) => computer.cleared(purpose, calledOff),
            turnOff: (purpose, despite) => computer.act(purpose, despite),
          },
          end(how) {
            login.programsEnded();
            ended = how;
            told = true;
            watchEnding(how, () => ending);
            end.abort();
          },
        });
        try {
          releases.push(bindPreferences(surface.preferences));
          if (options.display) {
            const leave = () => {
              const { colorScheme } = surface.preferences.read();
              leaveLoginLook(colorScheme === "dark" ? "dark" : "light");
            };
            leave();
            releases.push(surface.preferences.subscribe(leave));
          }
          releases.push(
            bindLifecycleHost({
              onUnhandledRejection(callback) {
                process.on("unhandledRejection", callback);
                return () => {
                  process.off("unhandledRejection", callback);
                };
              },
              onPageHide: (callback) => surface.onSuspend(callback),
              isPageHidden: () => false,
              onVisibilityChange: () => () => {},
              isOnScreen: () => surface.shownSince() !== null,
              onScreenChange: (callback) => surface.onShownChange(callback),
            }),
          );
          releases.push(
            bindFontsReady(() => surface.environment.services.fonts.ready(["ui", "mono"])),
          );
          releases.push(bindClipboardHost(clipboard.host));
          releases.push(
            bindDisplayHost({
              onWindowResize: (callback) =>
                surface.environment.services.geometry.subscribe(callback),
              controlBounds: (id) => skiaControlBounds(surface.desktop, id),
            }),
          );
          releases.push(
            bindSessionHost({
              canReset: false,
              endSession: (action: SessionAction) =>
                action === "reset"
                  ? Promise.reject(new Error("The home folder is yours: there is nothing to reset"))
                  : sessionEnd.ask(action),
              // In another desktop's window the computer is that one's.
              ...(options.display
                ? {
                    computer: computerHost(computer, sessionEnd, (message) => {
                      notify(message, { title: "Yore" });
                    }),
                  }
                : {}),
            }),
          );
          releases.push(
            bindComputerNameHost(linuxComputerName(() => connectDBus(systemBusAddress()))),
          );
          if (options.display) {
            const { display } = options;
            let seen = -1;
            let lit: readonly DesktopRect[] = [];
            releases.push(
              installScreens({
                read() {
                  if (seen === surface.revision()) return lit;
                  seen = surface.revision();
                  const connected = display.screens();
                  publishMonitors(asMonitors(connected));
                  lit = connected
                    .filter((screen) => screen.enabled)
                    .map(({ x, y, width, height }) => ({ left: x, top: y, width, height }));
                  return lit;
                },
                subscribe: (listener) => surface.onGeometry(listener),
              }),
              surface.environment.services.keyboard.push("monitor-scale", (key) => {
                const step = scaleStep(key);
                if (step) stepScale(step, surface.pointer());
                return step !== 0;
              }),
            );
          }
          releases.push(
            surface.onGeometry(() => {
              const { geometry } = surface.geometry();
              running().output(geometry, geometry.scale);
              clients?.displayChanged();
            }),
          );
          const keyboard = openLinuxKeyboard(options.library);
          const keyboards = followKeyboard({
            keyboard,
            own: ownKeyboard(process.env),
            names: listLayouts(),
          });
          releases.push(
            () => {
              keyboards.dispose();
            },
            surface.environment.services.keyboard.push("keyboard-layout", (key) =>
              keyboards.key(key),
            ),
          );
          const typing = () => surface.desktop.renderer.editingTarget() !== null;
          /** What is typed is nobody else's to hear. */
          const isSecret = () =>
            lock.locked() || surface.desktop.renderer.editingTarget()?.textEntry.secure === true;
          const keyMonitor = options.display
            ? createKeyMonitor({
                isOn: screenReaderOn,
                isSecret,
                give: (symbols) => {
                  keyboard.giveReader(symbols);
                },
              })
            : null;
          const observed = observeInput({
            background: (x, y) => skiaDesktopBackgroundAt(surface.desktop, x, y),
            inText: typing,
          });
          releases.push(bindInputObservers(observed.observers));
          let screen: ReturnType<typeof createScreen> | null = null;
          let tellLogin: ((locked: boolean) => void) | null = null;
          // One started again after a crash finds its programs running.
          const firstOfLogin = login.begin();
          const helper = join(dirname(process.execPath), "yore-pam-helper");
          const lockListeners = new Set<() => void>();
          const lock = createScreenLock({
            mark: login.lock,
            open: () => openLockScreen(surface.environment, userName(), strangers?.typing),
            check: (password, help) =>
              checkPassword(helper, password, {
                signal: AbortSignal.any([end.signal, help.signal]),
                ask: (question, secret) => help.ask(question, secret),
                say(message) {
                  help.say(message);
                },
              }),
            // In another desktop's window the computer is that one's.
            ...(options.display
              ? {
                  sleep: {
                    offered: () => computer.offered().includes("sleep"),
                    act: () => computer.sleepNow(),
                  },
                }
              : {}),
            keyboard: keyboards,
            changed: (locked) => {
              keyboards.lockChanged(locked);
              if (locked) {
                // They would lie over the desktop when it opens again.
                closeAllTaskbarOverlays(surface.environment);
                dismissTooltip(surface.environment);
                closeAllMenus(surface.environment);
              }
              // Before the first key of a password.
              if (locked) keepOutOfDumps();
              tellLogin?.(locked);
              screen?.lockChanged(locked);
              gate.changed();
              // Whoever let a keyboard in there may not have been the user.
              if (!locked) strangers?.forgetGuests();
              for (const listener of Array.from(lockListeners)) listener();
            },
          });
          isLocked = () => lock.locked();
          if (strangers) releases.push(askAboutStrangers(strangers));
          releases.push(() => {
            lock.dispose();
          });
          releases.push(
            bindScreenLockHost({
              lock: () => {
                lock.lock();
              },
              locked: () => lock.locked(),
              onLockedChange(listener) {
                lockListeners.add(listener);
                return () => {
                  lockListeners.delete(listener);
                };
              },
            }),
            surface.environment.services.keyboard.push("lock-screen", (key) => {
              if (!isLockKey(key)) return false;
              lock.lock();
              return true;
            }),
          );
          const gate = createVisitorGate({
            away: () => elsewhere || lock.locked() || screensaverActive.get(),
          });
          const programGate = createProgramGate(gate, () => screen?.isDark() ?? false);
          releases.push(
            bindPrivateContentHost({
              keep(cancel) {
                keepOutOfDumps();
                return gate.keepPrivate(cancel);
              },
            }),
          );
          const unfollowSaver = screensaverActive.on(() => {
            gate.changed();
          });
          releases.push(() => {
            unfollowSaver();
          });
          let visits: VisitPort | null = null;
          const visitor = createRemoteInput({
            gate,
            area: primaryScreen,
            wake: () => {
              surface.wake();
            },
            ended() {
              visits?.ended();
            },
          });
          releases.push(() => {
            visitor.dispose();
          });
          const icons = createIconTheme({
            dataFolders: [folders.data, ...folders.dataDirs],
            home: folders.home,
            theme: process.env["XDG_ICON_THEME"] ?? "Adwaita",
          });
          const pictures = createPictureReader();
          releases.push(() => {
            pictures.close();
          });
          const decode = pictureDecoder(pictures, platform.rasterizeSvg?.bind(platform));
          const named = createNamedIcons(icons);
          const programIcons = createProgramIcons({
            icons,
            named,
            decode,
            read: readPictureFile,
          });
          releases.push(() => {
            programIcons.dispose();
          });
          const shown = () => {
            if (!clients) throw new Error("The desktop shows no programs yet");
            return clients;
          };
          const tokens = trackTokens(() => running().activationToken());
          const watch = createProgramWatch({
            begin: beginLaunch,
            vmstat: () => readFileSync("/proc/vmstat", "utf8"),
            ending: () => sessionEnd.ending(),
            crashed(entry, why, again) {
              confirmDialog(`Open it again?\n\n${why}`, {
                title: `${entry.name} quit unexpectedly`,
                okLabel: "Reopen",
                cancelLabel: "Close",
              }).then(
                (reopen) => {
                  if (reopen) again();
                },
                (error: unknown) => {
                  console.warn("[linux-desktop] a crash could not be told:", String(error));
                },
              );
            },
          });
          const heard = busOn<Window>(TOPIC_WINDOW_OPENED, (win) => {
            const id = win.app();
            if (id) watch.opened(id);
          });
          releases.push(() => {
            heard();
            watch.dispose();
          });
          const installed = () => {
            if (!programs) throw new Error("The programs have not been read yet");
            return programs;
          };
          const environment = (): Record<string, string> => {
            const env: Record<string, string> = {};
            // The desktop's own display and name are not its programs': an SDL
            // game would call its windows the desktop's.
            const own = new Set([
              "DISPLAY",
              "SDL_VIDEODRIVER",
              "SDL_APP_ID",
              "YORE_APP",
              "UV_THREADPOOL_SIZE",
            ]);
            for (const [key, value] of Object.entries(process.env))
              if (value !== undefined && !own.has(key)) env[key] = value;
            return {
              ...env,
              WAYLAND_DISPLAY: running().socket,
              ...(running().x11 ? { DISPLAY: running().x11 ?? "" } : {}),
              XDG_SESSION_TYPE: "wayland",
              XDG_CURRENT_DESKTOP: "Yore",
            };
          };
          const uninstaller = createUninstaller({
            data: folders.data,
            environment,
            all: () => programs?.all().values() ?? [],
          });
          releases.push(
            provideStartMenuItems(() =>
              Promise.resolve(linuxStartMenuItems(installed(), folders.home)),
            ),
          );
          const session = await createDesktopSession({
            bootServices: [],
            backgroundServices: [],
            services: composeDesktopHostServices({ engine: () => null, webContent: () => null }),
            bundledWaps: [],
            // Every app is a process of its own, which binds its own.
            bindEngines: () => () => {},
            appProviders: () =>
              registerAppProvider({
                id: "linux-programs",
                start() {
                  const started = startLinuxPrograms({
                    dataFolders: [folders.data, ...folders.dataDirs],
                    configFolders: [folders.config, ...folders.configDirs],
                    neighbors: neighborsFolder(folders),
                    locale: process.env["LC_ALL"] ?? process.env["LANG"] ?? "",
                    environment,
                    watch: {
                      starting(program) {
                        programIcons.starting(program.id);
                        return watch.starting(program);
                      },
                      ended: (...ending) => {
                        watch.ended(...ending);
                      },
                    },
                    activationToken: () => tokens.make(),
                    visual: (kind, launch) =>
                      createVisual(
                        {
                          showAs: (pid, layer, screen) => shown().showAs(pid, layer, screen),
                          screens,
                          onScreensChange,
                          obstacles: getObstacleRects,
                          isSeen: () => surface.isSeen(),
                          taken: roomTaken,
                          onInput(heard: (sample: RawInputSample) => void) {
                            return observed.observers.onInput(heard);
                          },
                        },
                        kind,
                        launch,
                      ),
                    rows: (entry) => uninstaller.items(entry),
                    changed: () => {
                      if (programs) programIcons.update(programs.all());
                    },
                    register: (id, manifest) => {
                      registerProvidedApp(id, manifest, "linux-programs");
                    },
                    unregister: (id) => {
                      unregisterProvidedApp(id, "linux-programs");
                    },
                  });
                  programs = started;
                  programIcons.update(started.all());
                  const unbind = bindFileOpenersHost(started);
                  const chooser = provideOpenWithChooser(() =>
                    import("../../../shell/file-manager/open-with-dialog.ts").then(
                      (module) => module.openWithDialog,
                    ),
                  );
                  return () => {
                    chooser();
                    unbind();
                    started.dispose();
                  };
                },
              }),
            environment: surface.environment,
            vfs: files,
            platform: {
              isApple: false,
              portableLinkBase: "https://yore.computer/",
              filePanels: root.present?.filePanels(() => null) ?? never(),
              faults: nativeFaultHost(() => {
                void sessionEnd.now("fault");
              }),
              launchLink: () => null,
              // A web address goes to the program that opens them.
              openHttp: async (url) => {
                await installed().openAddress(url);
                return Object.freeze({ disposition: "delegated", target: "external-os" });
              },
              // In a window of another desktop, Alt+Tab is that one's.
              desktop: { ...PLAIN_DESKTOP_PRESENTATION, ownsAltTab: options.display !== null },
            },
            onSuspend: (callback) => surface.onSuspend(callback),
          });
          releases.push(() => session.dispose());
          // Before it boots, so before anything is shown.
          if (login.lock.wasLocked()) lock.lock();
          if (!surfaces) throw new Error("The clients' surfaces were not made");
          const made: LinuxClients = createLinuxClients({
            server: running(),
            surfaces,
            host: waylandWindowHost,
            display: () => surface.geometry().geometry,
            covers(on) {
              taskbarCovered.set(on);
            },
            overlays(on) {
              taskbarOverlaid.set(on);
            },
            copied(types) {
              clipboard.copied(types);
            },
            capture({ id, area: { x, y, width, height }, pointer, changed }) {
              const { scale } = surface.geometry().geometry;
              const area = {
                left: x / scale,
                top: y / scale,
                width: width / scale,
                height: height / scale,
              };
              capture.grab({ area, pointer, changed }, (taken) => {
                const fits = taken?.width === width && taken.height === height;
                running().captured(id, fits ? taken.data : null);
              });
            },
            screen: primaryScreen,
            free: workingArea,
            bare: () => activeSemanticWindow() === null && !typing(),
            shut: () => screen?.active() ?? lock.locked(),
            pictureMs: () => (running().software() ? SOFTWARE_PICTURE_MS : 0),
            holdPointer(hold) {
              surface.peer.relativeMouse(hold === "locked");
              options.display?.confinePointer(hold === "locked" ? null : hold);
            },
            reserve: (edge, size) => reserveStrut({ edge, size }),
            identify: (appId, pid) => installed().identify(appId, pid),
            processAge,
            starting: (app) => watch.waiting(app),
            drop: (at) => surface.drop(at),
          });
          clients = made;
          onSeen = (seen) => {
            made.seen(seen);
          };
          releases.push(
            () => {
              onSeen = null;
              made.dispose();
            },
            surface.onFrame(() => {
              made.drew();
            }),
          );
          let battery = () => false;
          let hasPowerKey = () => false;
          let askingPower = false;
          const askToShutDown = () => {
            askingPower = true;
            return showLogOffDialog("shutdown").finally(() => {
              askingPower = false;
            });
          };
          const { display } = options;
          const watched = createScreen({
            ...(display
              ? {
                  rest: {
                    darken: (dark: boolean) => {
                      display.sleep(dark);
                      // The loop may be asleep, and is to know at once.
                      surface.drawFrame();
                    },
                    isLit: () => surface.isLit(),
                    shownSince: () => surface.shownSince(),
                    isOnBattery: () => battery(),
                    doze() {
                      computer.doze().catch((error: unknown) => {
                        console.warn("[linux-desktop] it does not sleep:", String(error));
                      });
                    },
                  },
                }
              : {}),
            darkChanged: () => {
              programGate.changed();
            },
            lock,
            observed,
            ...(keyMonitor ? { readerKeys: keyMonitor } : {}),
            power(locked) {
              if (!hasPowerKey()) return;
              // Nobody can be asked over a locked screen: it sleeps, or a
              // program stands against that.
              const done = locked ? computer.doze() : askingPower ? null : askToShutDown();
              done?.catch((error: unknown) => {
                console.warn("[linux-desktop] the power key:", String(error));
              });
            },
            clients: {
              activeNow: () => {
                running().activeNow();
              },
              keepAwake: (on) => {
                running().keepAwake(on);
              },
              ask: () => made.keepsAwake(),
              freePointer: () => {
                made.freePointer();
              },
              keyTaken: (evdev, down, time) => {
                running().key(evdev, down, false, time);
              },
              letGo: () => {
                running().letGo();
              },
              lockChanged: (locked) => {
                made.lockChanged(locked);
              },
            },
          });
          screen = watched;
          releases.push(() => {
            watched.dispose();
          });
          if (lock.locked()) watched.lockChanged(true);
          const apps = bindDesktopApps({
            installed,
            token: () => tokens.make(),
            openOver(parent, app) {
              const handle = /^wayland:(.+)$/.exec(parent)?.[1];
              const id = handle ? running().exported(handle) : 0;
              return id ? made.openOver(id, app) : null;
            },
          });
          releases.push(() => {
            apps.dispose();
          });
          const captureWindow = (win: Window): CaptureWindow => ({
            root: windowSystem(win).frameId(),
            title: win.getTitle() || "Untitled",
            place: () => win.rect(),
            open: () => win.lifecycle === "mounted",
          });
          const pixels = createScreenPixels({
            kit: native.kit,
            renderer: surface.desktop.renderer,
            scale: () => surface.geometry().geometry.scale,
            onFrame: (listener) => surface.onFrame(listener),
            drawFrame: () => {
              surface.drawFrame();
            },
            watch: () => surface.watch(),
            pointer: () => surface.pointer(),
          });
          /** What `yore-netd` has a visitor's picture and input over. Without
           *  it nobody visits. */
          const beginVisits = async () => {
            const port = await openVisitPort({
              path: visitSocket(runtime),
              gate,
              remote: visitor,
              pixels,
              tray: trayInSight,
              light: () => {
                watched.light();
              },
              ask: askAboutVisit,
              clipboard,
              notify(text) {
                notify(text, { title: "YoreNet" });
              },
              area: primaryScreen,
            });
            if (end.signal.aborted) {
              port.dispose();
              return;
            }
            visits = port;
            releases.push(() => {
              port.dispose();
            });
          };
          const questions = createProgramQuestions({
            saved: {
              never: mayNotAsk,
              refuse: ({ app, name }) => setPermission(askingKey(app, name), "never"),
            },
          });
          const capture = createCapture({
            pixels,
            folder: join(folders.user.pictures, "Screenshots"),
            screens: () =>
              options.display
                ? options.display
                    .screens()
                    .filter((screen) => screen.enabled)
                    .map(({ name, make, model, x, y, width, height }) => ({
                      name,
                      label: `${make} ${model}`.trim() || name,
                      area: () => ({ left: x, top: y, width, height }),
                    }))
                : [{ name: "desktop", label: "Whole Screen", area: primaryScreen }],
            windows: () =>
              listSemanticWindows()
                .filter((win) => win.isVisible())
                .map(captureWindow),
            activeWindow() {
              const win = activeSemanticWindow();
              return win ? captureWindow(win) : null;
            },
            questions,
            locked: () => lock.locked(),
            openCast: (size, fps) =>
              openPipeWireCast(join(dirname(process.execPath), "libyore-cast.so"), size, fps),
            ask: askWhat,
            tray: trayInSight,
            askWhere: (asked) => askWhere(surface.environment, asked),
            openFile(path) {
              stat(path)
                .then((entry) => (entry ? openEntry(entry) : undefined))
                .catch((error: unknown) => {
                  console.warn("[linux-desktop] the picture did not open:", String(error));
                });
            },
          });
          releases.push(() => {
            capture.dispose();
          });
          const nameOf = (app: string) =>
            plainText(app ? installed().identify(app, 0).label : "", 80) || "Another program";
          const shortcuts = createGlobalShortcuts({
            nameOf,
            questions,
            mayAsk: () => !lock.locked(),
            isSecret,
            ask: askForShortcuts,
            keyTaken: (evdev, down, time) => {
              running().key(evdev, down, false, time);
            },
            activationToken: () => tokens.make(),
          });
          const control = createProgramControl({
            gate: programGate,
            keyboard,
            screens,
            onDevicesChange(changed) {
              const stops = [onScreensChange(changed), onKeyboardInUseChange(changed)];
              return () => {
                for (const stop of stops) stop();
              };
            },
            openEis: eisConnections(join(dirname(process.execPath), "libyore-eis.so")),
            pointer: () => surface.pointer(),
            wake: () => {
              surface.wake();
            },
            nameOf,
            visited: () => visitor.active(),
            ask: askAboutVisit,
            questions,
            saved: {
              get: savedControl,
              allow: allowControl,
              onChange: onPermissionsChange,
            },
            tray: trayInSight,
            notify(text) {
              notify(text, { title: "Use Your Desktop" });
            },
            keyTaken: (evdev, down, time) => {
              running().key(evdev, down, false, time);
            },
          });
          releases.push(() => {
            control.dispose();
          });
          const services = startBusServices({
            system: systemBus,
            computer,
            takesPowerKey: options.display !== null,
            nameOf,
            iconOf(app) {
              const { app: id, unknown } = installed().identify(app, 0);
              return unknown ? null : glyphForApp(id);
            },
            programOf(pid) {
              const { label, unknown } = installed().identify("", pid);
              return unknown ? null : label;
            },
            portal: {
              more: [
                (bus) => {
                  const sessions = createPortalSessions(bus);
                  const { interfaces, cast } = capturePortal(bus, {
                    capture,
                    sessions,
                    questions,
                    nameOf,
                    confirm: askToAllow,
                  });
                  return {
                    interfaces: [...interfaces, ...control.portal(bus, { sessions, cast })],
                    dispose() {
                      sessions.dispose();
                    },
                  };
                },
                (bus) => shortcuts.portal(bus),
              ],
              pick: (request, asker, closed) => apps.pick(request, asker, closed),
              look: () => {
                const { colorScheme, accent } = surface.preferences.read();
                const swatch = ACCENT_SWATCHES.find((each) => each.id === accent);
                return {
                  dark: colorScheme === "dark",
                  accent: swatch?.rgb ?? [0, 0, 0],
                  twelveHours: usesTwelveHours(),
                };
              },
              onLook(changed) {
                const stop = surface.preferences.subscribe(changed);
                const ended = new AbortController();
                onHoursChange(changed, { signal: ended.signal });
                return () => {
                  stop();
                  ended.abort();
                };
              },
            },
            askPrint: (request, asker, closed) => apps.askPrint(request, asker, closed),
            library: options.library,
            icons: named,
            decode,
            activationToken: () => tokens.make(),
            focus: {
              tokens,
              activationToken: () => tokens.make(),
              focusedPid: () => made.focusedPid(),
              programs: () => made.programs(),
              askingPermission: (pid) => made.askingPermission(pid),
              opensInactive: (pid, title) => {
                made.opensInactive(pid, title);
              },
              forgetCopied: (ms) => {
                clipboard.forget(ms);
              },
              group: (pid, title, place, covered) => {
                made.group(pid, title, place, covered);
              },
              raise: (pid, since) => {
                made.raise(pid, since);
              },
              run: () => {
                surface.environment.retirement.own(openRunDialog());
              },
            },
            lock,
            screen: watched,
            visits: { claim: (secret) => visits?.claim(secret) ?? false },
            popupRoom,
            onPopupRoom(changed) {
              let told = popupRoom();
              const look = () => {
                const now = popupRoom();
                if (now.width === told.width && now.height === told.height) return;
                told = now;
                changed();
              };
              const stops = [onWorkingAreaChange(look), onScreensChange(look)];
              return () => {
                for (const stop of stops) stop();
              };
            },
            owned() {
              beginVisits().catch((error: unknown) => {
                console.warn("[linux-desktop] nobody can visit:", String(error));
              });
            },
            keepPrivate: (cancel) => gate.keepPrivate(cancel),
            restart: () => {
              void sessionEnd.ask("restart");
            },
            cache: folders.cache,
            config: folders.config,
            dataFolder: folders.data,
            reader: keyMonitor && {
              keys: keyMonitor,
              ready: announced,
              failed(why) {
                const text =
                  why === "missing"
                    ? "The screen reader isn't installed. Install it in Settings ▸ Displays."
                    : `The screen reader didn't start: ${why.error}`;
                notify(text, { title: "Screen Reader" });
              },
            },
            keyring: {
              runtime,
              atLogin: firstOfLogin,
              // An old keyring's password is no failed login.
              checkLogin: (password, given) =>
                checkPassword(uncounted(helper), password, {
                  signal: AbortSignal.any([end.signal, given]),
                }),
            },
            shown: () => surface.shown(),
          });
          somebodyIsHere = () => {
            watched.here();
          };
          battery = () => services.isOnBattery();
          hasPowerKey = () => services.hasPowerKey();
          tellLogin = (locked) => {
            services.lockChanged(locked);
          };
          releases.push(() => {
            services.dispose();
          });
          const printKeys = createPrintKeys();
          const terminate = () => {
            void sessionEnd.now("logoff");
          };
          for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
            process.on(name, terminate);
            releases.push(() => {
              process.off(name, terminate);
            });
          }
          return {
            windows: session.owner.windows,
            signal: end.signal,
            start: () =>
              session.boot({
                user: userName(),
                homeSeedScope: "kept",
                signal: end.signal,
                startupItems: firstOfLogin
                  ? async (say) => {
                      await runStartupItems(say);
                      await startAutostart(
                        installed(),
                        [folders.config, ...folders.configDirs],
                        say,
                      );
                    }
                  : () => Promise.resolve(),
              }),
            pump: () => {
              made.pump();
            },
            take(event) {
              const [kind] = event.values;
              // In a window of another desktop's these say that one is in front.
              if (options.display && (kind === 10 || kind === 11)) {
                elsewhere = kind === 10;
                gate.changed();
              }
              return (
                watched.take(event) ||
                control.take(event) ||
                shortcuts.take(event) ||
                (strangers?.take(event) ?? false)
              );
            },
            visitor: together(visitor, control.visitor),
            letGo() {
              made.letGo();
              // What only watches the input forgets the press too.
              observed.event({ values: Float64Array.of(10) });
            },
            placePointer: (x, y) => {
              options.display?.placePointer(x, y);
            },
            write: (text) => {
              made.write(text);
            },
            typing: () => lock.locked(),
            asksPermission: (root) => asksPermission(root) || made.asksPermission(root),
            takeQuestionAway,
            readable: () => (lock.locked() ? lock.root() : "all"),
            flush: () => {
              made.flush();
            },
            key: (stroke, route) => {
              const { evdev, down, repeat } = stroke;
              if (services.key(evdev, down)) return;
              const picture = down && !repeat ? printKeys.key(evdev) : printKeys.release(evdev);
              if (picture) capture.print(picture);
              else made.key(stroke, route);
              keyboards.look();
            },
            press: (route) => {
              made.press(route);
            },
            release: (at, route) => {
              made.release(at, route);
            },
            moved: (at, by) => {
              made.moved(at, by);
            },
            dragPaths: (paths, x, y) => made.covers(x, y) && made.dragFiles(paths),
            dragging: () => made.dragging(),
            dispose: release,
          };
        } catch (error) {
          try {
            await release();
          } catch (cleanupError) {
            throw new AggregateError([error, cleanupError], "The Linux session failed to start");
          }
          throw error;
        }
      },
    }).catch((error: unknown) => {
      // What went wrong on its way out does not change how it ends: yore-session
      // takes a failure for a crash, and would start it again after a log off.
      if (!told) throw error;
      console.error("[linux-desktop] the session did not end cleanly:", error);
    });
    return ended;
  } finally {
    const failures: unknown[] = [];
    for (const release of cleanups.splice(0).reverse())
      try {
        await release();
      } catch (error) {
        failures.push(error);
      }
    if (failures.length) console.error("[linux-desktop] teardown failed", failures);
  }
}

/** What the taskbar leaves on every monitor: each is a program's one display. */
function popupRoom() {
  const rooms = screens().map((screen) => workingArea(screen));
  return {
    width: Math.min(...rooms.map((room) => room.width)),
    height: Math.min(...rooms.map((room) => room.height)),
  };
}

/** What the taskbar and panels take of the screen they are on, by edge. */
function roomTaken(): readonly Taken[] {
  const screen = primaryScreen();
  const free = workingArea();
  return [
    { edge: "left", size: free.left - screen.left },
    { edge: "top", size: free.top - screen.top },
    { edge: "right", size: screen.left + screen.width - free.right },
    { edge: "bottom", size: screen.top + screen.height - free.bottom },
  ].filter((each) => each.size > 0);
}

/** Print Screen: all of it, a part with Shift, the window with Alt. */
function createPrintKeys() {
  const PRINT = 99;
  const SHIFT = new Set([42, 54]);
  const ALT = new Set([56, 100]);
  const held = new Set<number>();
  return {
    key(evdev: number): "all" | "part" | "window" | null {
      held.add(evdev);
      if (evdev !== PRINT) return null;
      const with_ = (keys: ReadonlySet<number>) => [...held].some((key) => keys.has(key));
      return with_(SHIFT) ? "part" : with_(ALT) ? "window" : "all";
    },
    release(evdev: number): null {
      held.delete(evdev);
      return null;
    },
  };
}

function never(): never {
  throw new Error("The Linux root has no file panels");
}
