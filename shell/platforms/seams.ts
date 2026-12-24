// Every host seam, and which platform root binds it how.
//
// A seam is a `bind*` function exported from sdk/platform/ or sdk/system/.
// The bindings themselves stay in the roots (platforms/yoreos.ts,
// platforms/macos-app/) and in YoreOS's host adapters (the browser
// bootstraps and the Bun desktop); this file is the checked list of them.
// `scripts/check-platform-seams.mjs` (run by `bun run typecheck`) fails when
// a `bind*` export has no entry, when an entry names a function that is
// gone, or when an adapter's calls and the `adapters` column disagree.
// `seams.test.ts` boots each root with fakes and holds what it records to
// the `owner` column.
//
// This module is data plus a recorder: it imports no binder, so the browser
// boot graph gains nothing from it and never reaches the macOS app.

import type { PlatformName } from "./unavailable.ts";

export type Platform = PlatformName;

/**
 * How a platform provides a seam:
 * - `shared`: bound to the implementation every platform uses;
 * - `platform`: bound to this platform's own implementation;
 * - `unavailable`: this platform does not provide it. The standalone roots
 *   (the macOS app, the iOS app) bind such a seam to `unavailable()`
 *   (`unavailable.ts`) unless its entry gives an `unbound` reason; the
 *   YoreOS root stubs nothing, so a seam YoreOS does not provide stays
 *   unbound there.
 */
export type SeamOwner = "shared" | "platform" | "unavailable";
// For the macOS app, `shared`/`platform` may mean "bound when the app's code
// reaches it": an optional binding the build chooses from the app's import
// graph (macos-app/services/, scripts/native/scriptc/standalone/
// service-bindings.ts). seams.test boots the root with every one of them.

export interface SeamEntry {
  /** The `bind*` function's name. */
  readonly seam: string;
  /** The repository path of the module that exports it. */
  readonly module: string;
  readonly owner: Record<Platform, SeamOwner>;
  /**
   * Where YoreOS's host adapters bind it (the browser bootstraps, the Bun
   * desktop, a browser realization they start), when the YoreOS root itself
   * does not. A seam the root binds has none: binding it in both places
   * would throw "already bound".
   */
  readonly adapters?: readonly string[];
  /**
   * Why a standalone root (the macOS app, the iOS app) leaves an
   * `unavailable` seam unbound instead of binding it to `unavailable()`; a
   * root that provides the seam binds it. Each one is a place where a stub would change how
   * the app behaves today (PR #2463), so it waits for the plan that gives
   * the app the feature or reviews the absence.
   */
  readonly unbound?: string;
}

const BROWSER_HOST = "shell/bootstrap-host.ts";
const BROWSER_DOM_UI = "shell/bootstrap-ui.ts";
const BROWSER_SKIA_UI = "shell/bootstrap-canvas-ui.ts";
const BUN_DESKTOP = "scripts/native/desktop.ts";
const IOS_DESKTOP = "scripts/native/desktop-ios.ts";
const LINUX_DESKTOP = "scripts/native/linux/desktop.ts";

const PROBED =
  "a probe or a nullable accessor reads it, so a stub would turn a quiet absence into a throw";
const QUIET = "its unbound path does not throw; what a stub would change is not reviewed yet";
const BROWSER_ONLY = "a browser realization: it binds the browser itself, with no value to stub";

export const SEAMS = [
  // Bound by the YoreOS root (createDesktopRuntime) and by the macOS app's
  // own runtime (macos-app/runtime.ts, a native app's and a Wrench
  // package's alike). The portable link base is one of the bindings the
  // macOS session gives its runtime.
  {
    seam: "bindAppRuntime",
    module: "sdk/system/apps.ts",
    owner: { yoreos: "shared", "macos-app": "shared", "ios-app": "shared", "linux-app": "shared" },
  },
  {
    seam: "bindDesktopWindowSystem",
    module: "sdk/system/windows/internal/desktop-window-binding.ts",
    owner: { yoreos: "shared", "macos-app": "shared", "ios-app": "shared", "linux-app": "shared" },
  },
  {
    seam: "bindFilePanelHost",
    module: "sdk/platform/file-panels.ts",
    // The root binds `platform.filePanels`: the Yore picker on YoreOS, the
    // Mac's own panels (sdk/platform/native/macos/file-panels.ts) in the
    // macOS app.
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
  },
  {
    seam: "bindShareKeeping",
    module: "sdk/system/sync/internal/keeping.ts",
    // YoreOS follows its shared folders in the background (folder-sync), as
    // `yore-netd` does on Linux; no process of the other packaged apps does
    // yet, and they say so.
    owner: {
      yoreos: "shared",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
  },
  {
    seam: "bindPtyHost",
    module: "sdk/platform/pty.ts",
    // Where Yore's apps run on the user's own Linux, the Terminal runs their
    // own shell. Elsewhere it asks `ptyHostBound()` and offers Yore's.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindSocketHost",
    module: "sdk/platform/sockets.ts",
    // Elsewhere a program's sockets are on Yore's own network (the vnet).
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindProcessHost",
    module: "sdk/platform/processes.ts",
    // Elsewhere Internals lists Yore's own apps.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindRemoteAppsHost",
    module: "sdk/platform/remote-apps.ts",
    // Where each app is a program of its own. Elsewhere a script's call stays
    // in the process every app runs in.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindDriveHost",
    module: "sdk/platform/drives.ts",
    // The Linux desktop's, which mounts what is plugged in, and its apps'.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindTextIndexHost",
    module: "sdk/platform/text-index.ts",
    // yore-search's, which Filer's Find and Settings ▸ Security ask.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindFileServersHost",
    module: "sdk/platform/file-servers.ts",
    // yore-mounts', as Filer's Places and the Chooser show them.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindComputersHost",
    module: "sdk/platform/computers.ts",
    // yore-netd's, as the Chooser lists them. Elsewhere Neighbors, Surf,
    // Porthole and Terminal each look for their own.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindYoreNetServiceHost",
    module: "sdk/platform/yorenet-service.ts",
    // yore-netd's, as Settings ▸ YoreNet reads it.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindSystemNetworkHost",
    module: "sdk/platform/system-network.ts",
    // The Linux desktop's (its tray) and its apps' (the Network panel).
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindSystemUpdatesHost",
    module: "sdk/platform/system-updates.ts",
    // The Linux desktop's (its tray) and its Software Update window's.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindOptionalPackagesHost",
    module: "sdk/platform/optional-packages.ts",
    // Where an app stands on software of the system's.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindBluetoothHost",
    module: "sdk/platform/bluetooth.ts",
    // The Linux desktop's (its tray) and its apps'.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindPrintingHost",
    module: "sdk/platform/printing.ts",
    // Its apps' (the Chooser, the print queue, what prints): the desktop only
    // watches. Elsewhere the system prints with a dialog of its own.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindInputDevicesHost",
    module: "sdk/platform/input-devices.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindFileOpenersHost",
    module: "sdk/platform/file-openers.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: [LINUX_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindComputerNameHost",
    module: "sdk/platform/computer-name.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: [LINUX_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindAppInstallerHost",
    module: "sdk/platform/app-installer.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindDesktopEffectsHost",
    module: "sdk/platform/renderer/window-effects.ts",
    // Where the desktop is another process than the app whose windows it moves.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindNowPlayingHost",
    module: "sdk/platform/now-playing.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindScreenAwakeHost",
    module: "sdk/platform/screen-awake.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindPortalPermissionsHost",
    module: "sdk/platform/portal-permissions.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindSystemClockHost",
    module: "sdk/platform/system-clock.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindComputerUsersHost",
    module: "sdk/platform/computer-users.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindSystemLocaleHost",
    module: "sdk/platform/system-locale.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindBatteryHost",
    module: "sdk/platform/battery.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindNoticesHost",
    module: "sdk/platform/notices.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindScreenHoldersHost",
    module: "sdk/platform/screen-holders.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindLanguageModelHost",
    module: "sdk/platform/language-models.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-language-models.ts"],
    unbound: PROBED,
  },
  {
    seam: "bindCopyRangeHost",
    module: "sdk/platform/copy-range.ts",
    // The Linux desktop's, and its apps' that show how far a copy is
    // (linux-app/services/copy-range.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: [LINUX_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindInactiveWindowHost",
    module: "sdk/platform/inactive-windows.ts",
    // A program of its own, whose next window its desktop would give the
    // keyboard. The desktop itself gives it to none of its own.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindPermissionQuestionHost",
    module: "sdk/platform/permission-questions.ts",
    // A program of its own, on a desktop that others may use. The desktop
    // itself knows its own questions.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindPrivateContentHost",
    module: "sdk/platform/private-content.ts",
    // The Linux desktop's, which others may look at, and its apps'.
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: [LINUX_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindFolderSharingHost",
    module: "sdk/platform/folder-sharing.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindMachineHost",
    module: "sdk/platform/machine-host.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindSecretsHost",
    module: "sdk/platform/secrets.ts",
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    unbound: PROBED,
  },
  {
    seam: "bindScreenLockHost",
    module: "sdk/platform/screen-lock.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: [LINUX_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindSystemSoundHost",
    module: "sdk/platform/system-sound.ts",
    // The Linux desktop's and its apps'. Elsewhere Yore keeps a volume of its own.
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: [LINUX_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindPortableLinkBase",
    module: "sdk/platform/portable-link-base.ts",
    owner: { yoreos: "shared", "macos-app": "shared", "ios-app": "shared", "linux-app": "shared" },
  },
  {
    seam: "bindWindowMounts",
    module: "sdk/system/windows/mount.ts",
    owner: { yoreos: "shared", "macos-app": "shared", "ios-app": "shared", "linux-app": "shared" },
  },

  // Bound by both roots' own storage and files.
  {
    seam: "bindFileSystem",
    module: "sdk/system/files/internal/files-binding.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-files.ts", BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindStoragePersistence",
    module: "sdk/system/storage.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-storage.ts", BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindStorageHost",
    module: "sdk/platform/storage-host.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-storage.ts", BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },

  // YoreOS's host adapters bind these; the macOS app binds them to
  // `unavailable()`.
  {
    seam: "bindBootPresentation",
    module: "sdk/platform/boot-presentation.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_SKIA_UI, "scripts/native/desktop-composition.ts"],
  },
  {
    seam: "bindDisplayHost",
    module: "sdk/platform/display.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [
      BROWSER_SKIA_UI,
      "sdk/platform/renderer/dom/browser-display.ts",
      BUN_DESKTOP,
      IOS_DESKTOP,
      LINUX_DESKTOP,
    ],
  },
  {
    seam: "bindImageScalingHost",
    module: "sdk/platform/blob.ts",
    // The packaged app's own Skia (macos-app/session.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindMidiSynthFactory",
    module: "sdk/platform/midi-synth.ts",
    // Bound for an app whose code reaches it (macos-app/services/midi-synth.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP],
  },
  {
    seam: "bindNetworkHost",
    module: "sdk/platform/network-host.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindPixelEncodingHost",
    module: "sdk/platform/pixel-encoding.ts",
    // The packaged app's own Skia (macos-app/session.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindServiceStorageHost",
    module: "sdk/platform/service-storage-host.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-storage.ts", BUN_DESKTOP, IOS_DESKTOP],
  },
  {
    seam: "bindAlertAnnouncer",
    module: "sdk/system/dialog/internal/alert-announcer.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP],
  },
  {
    seam: "bindWebDocumentHost",
    module: "sdk/platform/web-document-host.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP],
  },

  // YoreOS's host adapters bind these; the macOS app does not provide them
  // and leaves them unbound for the reason given.
  {
    seam: "bindAudioEnvironmentHost",
    module: "sdk/platform/web-audio.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_HOST],
    unbound: PROBED,
  },
  {
    seam: "bindAudioGraphHost",
    module: "sdk/platform/audio.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_HOST],
    unbound: PROBED,
  },
  {
    seam: "bindBrowserBootPresentation",
    module: "sdk/platform/browser-desktop-bootstrap.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_HOST],
    unbound: BROWSER_ONLY,
  },
  {
    seam: "bindBrowserDisplay",
    module: "sdk/platform/renderer/dom/browser-display.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: ["sdk/platform/renderer/dom-bootstrap.ts"],
    unbound: BROWSER_ONLY,
  },
  {
    seam: "bindBrowserInput",
    module: "sdk/platform/renderer/dom/browser-input.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: ["shell/bootstrap-input.ts"],
    unbound: BROWSER_ONLY,
  },
  {
    seam: "bindCameraHost",
    module: "sdk/platform/camera.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-camera.ts", BUN_DESKTOP],
    unbound: QUIET,
  },
  {
    seam: "bindCanvasImageHost",
    module: "sdk/platform/canvas.ts",
    // The packaged app's own Skia (macos-app/session.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindClipboardHost",
    module: "sdk/platform/clipboard.ts",
    // The Mac's pasteboard, bound for an app whose code reaches the
    // clipboard (macos-app/services/clipboard.ts, chosen by the build:
    // scripts/native/scriptc/standalone/service-bindings.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindAudioAssets",
    module: "sdk/platform/audio-assets.ts",
    // Bound for an app whose code reaches it (macos-app/services/audio-assets.ts,
    // chosen by the build: scripts/native/scriptc/standalone/service-bindings.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindAudioHost",
    module: "sdk/platform/audio-host.ts",
    // Bound for an app whose code reaches it (macos-app/services/sound.ts,
    // chosen by the build: scripts/native/scriptc/standalone/service-bindings.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindAudioMedia",
    module: "sdk/platform/media.ts",
    // Bound for an app whose code reaches it (macos-app/services/audio-media.ts,
    // chosen by the build: scripts/native/scriptc/standalone/service-bindings.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindVideoMedia",
    module: "sdk/platform/video-media.ts",
    // The system's FFmpeg, for an app whose code reaches a VideoPlayer
    // (linux-app/services/video.ts) and for the Linux desktop. The browser's
    // renderers play films with the page's own media elements.
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: [LINUX_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindAudioTasks",
    module: "sdk/platform/audio-task.ts",
    // Bound for an app whose code reaches it (macos-app/services/audio-tasks.ts,
    // chosen by the build: scripts/native/scriptc/standalone/service-bindings.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindRuntimeBundles",
    module: "sdk/platform/vendors/runtime-bundle.ts",
    // Bound for an app whose code reaches it (macos-app/services/runtime-bundles.ts,
    // chosen by the build: scripts/native/scriptc/standalone/service-bindings.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP],
  },
  {
    seam: "bindSpeechAudio",
    module: "sdk/platform/speech.ts",
    // Bound for an app whose code reaches it (macos-app/services/speech.ts,
    // chosen by the build: scripts/native/scriptc/standalone/service-bindings.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP],
  },
  {
    seam: "bindCompressionHost",
    module: "sdk/platform/compression.ts",
    // An app that keeps its files' versions stores them compressed
    // (macos-app/services/file-versions.ts).
    owner: {
      yoreos: "shared",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindDesktopCapture",
    module: "sdk/platform/desktop-capture.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_DOM_UI, BROWSER_SKIA_UI, BUN_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindDesktopImageDecoder",
    module: "sdk/platform/desktop-image.ts",
    // Given to an app that views another desktop (macos-app/services/desktop-image.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_DOM_UI, BROWSER_SKIA_UI, BUN_DESKTOP],
  },
  {
    // The Bun desktop does not bind it yet: the browser came first. How Linux
    // would answer is written in the module.
    seam: "bindDesktopProbe",
    module: "sdk/platform/desktop-probe.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_DOM_UI, BROWSER_SKIA_UI],
    unbound: PROBED,
  },
  {
    seam: "bindDesktopRemoteInput",
    module: "sdk/platform/desktop-remote-input.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_DOM_UI, BROWSER_SKIA_UI, BUN_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindDevHookHost",
    module: "sdk/platform/dev-hooks.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_HOST],
    unbound: QUIET,
  },
  {
    seam: "bindDiskJournalHost",
    module: "sdk/platform/disk-journal-host.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BUN_DESKTOP, IOS_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindFileHost",
    module: "sdk/platform/files.ts",
    // Bound for an app whose code reaches it (macos-app/services/file-host.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP],
  },
  {
    seam: "bindFontsReady",
    module: "sdk/platform/fonts.ts",
    // The macOS session binds its window environment's fonts
    // (macos-app/session.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindGamepadHost",
    module: "sdk/platform/gamepads.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP],
    unbound: QUIET,
  },
  {
    seam: "bindHostDirectoryHost",
    module: "sdk/platform/host-directory.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindProfileMigrationHost",
    module: "sdk/system/profile-migration.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindIdentityPersistence",
    module: "sdk/system/identity/internal/identity-persistence.ts",
    // The macOS app binds the identity every standalone app shares
    // (macos-app/shared-store.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-identity.ts", BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindIdleSchedulerHost",
    module: "sdk/platform/scheduling.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_HOST],
    unbound: QUIET,
  },
  {
    seam: "bindDesktopObstacleHost",
    module: "sdk/platform/desktop-obstacles.ts",
    // Bound by the Linux program that runs a wallpaper outside the desktop's
    // process; everywhere else the obstacles are this process's own windows.
    owner: {
      yoreos: "unavailable",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    unbound: PROBED,
  },
  {
    seam: "bindInputObservers",
    module: "sdk/platform/input.ts",
    // The iOS app reports its touches, pointer, wheel and keys
    // (surface-input.ts) through the packaged session (macos-app/session.ts)
    // and the iOS desktop.
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "platform",
      // An app; the program that runs a wallpaper binds what the desktop tells it.
      "linux-app": "unavailable",
    },
    adapters: [
      "sdk/platform/renderer/dom/browser-input.ts",
      BUN_DESKTOP,
      IOS_DESKTOP,
      LINUX_DESKTOP,
    ],
    unbound: PROBED,
  },
  {
    seam: "bindLifecycleHost",
    module: "sdk/platform/lifecycle.ts",
    // The macOS session binds its own (macos-app/session.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindMobileHost",
    module: "sdk/platform/mobile.ts",
    // The iOS app's touch screen (ios-app/bindings.ts): a phone gets the
    // phone layout, an iPad keeps the desktop's.
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "platform",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_HOST, IOS_DESKTOP, LINUX_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindModuleWorkerBlobBoot",
    module: "sdk/platform/module-worker-boot.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: ["shell/bootstrap-workers.ts"],
    unbound: PROBED,
  },
  {
    seam: "bindModuleWorkerFactory",
    module: "sdk/platform/make-worker.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: ["shell/bootstrap-workers.ts"],
    unbound: PROBED,
  },
  {
    seam: "bindNativeNostrCache",
    module: "sdk/platform/nostr-cache-host.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BUN_DESKTOP, IOS_DESKTOP],
    unbound: QUIET,
  },
  {
    seam: "bindNeighborPrompts",
    module: "sdk/system/neighbors/internal/service.ts",
    owner: {
      yoreos: "shared",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: ["shell/neighbors/ui.ts"],
    unbound: QUIET,
  },
  {
    seam: "bindOpaqueRegionsSwitch",
    module: "sdk/platform/renderer/output-damage-debug.ts",
    // The macOS root reads the same environment switch (macos-app/bindings.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BUN_DESKTOP],
  },
  {
    seam: "bindFlushDebugSwitch",
    module: "sdk/platform/renderer/skia-flush-debug.ts",
    // The macOS root reads the same environment switch (macos-app/bindings.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BUN_DESKTOP],
  },
  {
    seam: "bindLayoutVerifySwitch",
    module: "sdk/platform/renderer/skia-layout-verify.ts",
    // The macOS root reads the same environment switch (macos-app/bindings.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BUN_DESKTOP],
  },
  {
    seam: "bindFrameProfileSwitch",
    module: "sdk/platform/native/window-host/frame-profile.ts",
    // Only the macOS app's window host pumps a native frame (macos-app/bindings.ts).
    owner: {
      yoreos: "unavailable",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
  },
  {
    seam: "bindOutputDamageSwitch",
    module: "sdk/platform/renderer/output-damage-debug.ts",
    // The macOS root reads the same environment switch (macos-app/bindings.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BUN_DESKTOP],
  },
  {
    seam: "bindPackageFileStore",
    module: "sdk/system/packages/internal/file-store.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-packages.ts"],
    unbound: PROBED,
  },
  {
    seam: "bindPageHost",
    module: "sdk/platform/lifecycle.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_HOST],
    unbound: PROBED,
  },
  {
    seam: "bindPdfEngine",
    module: "sdk/platform/pdf.ts",
    // PDFium in a worker on every host (sdk/platform/pdfium/); a packaged
    // app gets it when its code reaches the engine (macos-app/services/pdf.ts,
    // chosen by the build: scripts/native/scriptc/standalone/service-bindings.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-pdf.ts", BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindPdfExportHost",
    module: "sdk/platform/pdf-export.ts",
    // A native desktop draws the pages with the Skia renderer
    // (sdk/platform/native/pdf-export.ts), a packaged app through
    // macos-app/services/pdf-export.ts, chosen by the build.
    owner: {
      yoreos: "shared",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP],
  },
  {
    seam: "bindPeerConnectionProvider",
    module: "sdk/platform/webrtc-host.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "platform",
    },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP],
    unbound: PROBED,
  },
  {
    seam: "bindPreferences",
    module: "sdk/platform/preferences.ts",
    // The macOS app binds the appearance its windows paint with: the shared
    // settings' accent and Light/Dark over macOS's.
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-preferences.ts", BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindProgramDiscInstaller",
    module: "sdk/system/program/internal/disc-installer.ts",
    // A packaged app installs through the Setup it carries as a companion
    // (build-app.ts `companionApps`), over the real files' disc mounts.
    owner: { yoreos: "shared", "macos-app": "shared", "ios-app": "shared", "linux-app": "shared" },
    adapters: [BROWSER_HOST, BUN_DESKTOP, IOS_DESKTOP],
  },
  {
    seam: "bindRealFileVersions",
    module: "sdk/system/files/internal/real-file-versions.ts",
    // Where the user's files are the computer's own, their versions are in a
    // store beside them: an app's binding (macos-app/services/file-versions.ts),
    // or the Linux desktop's. Yore's own disk has its versions in itself.
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [LINUX_DESKTOP],
  },
  {
    seam: "bindRealFileOperations",
    module: "sdk/platform/real-files.ts",
    // The macOS root binds the Bun real file operations its files are built
    // over, and so does YoreOS as a Linux desktop. Its other hosts read files
    // through their own VFS and never bind it.
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: [LINUX_DESKTOP],
  },
  {
    seam: "bindCallingContext",
    module: "sdk/system/program/internal/calling.ts",
    // The file system asks which program opens a file. Where files are the
    // computer's own (kept-files.ts) it refuses what is hidden while nobody can
    // say; in a VFS of Yore's own the services' records are closed to a
    // stranger's program (closed-records.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-files.ts", BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
  {
    seam: "bindSerializationHost",
    module: "sdk/platform/serialization.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_HOST],
    unbound: QUIET,
  },
  {
    seam: "bindSessionHost",
    module: "sdk/platform/session.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: ["shell/browser-desktop.ts", BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
    unbound: QUIET,
  },
  {
    seam: "bindShellStateHost",
    module: "sdk/platform/shell-state.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_HOST],
    unbound: QUIET,
  },
  {
    seam: "bindSystemInfoHost",
    module: "sdk/platform/system-info.ts",
    owner: {
      yoreos: "platform",
      "macos-app": "unavailable",
      "ios-app": "unavailable",
      "linux-app": "unavailable",
    },
    adapters: [BROWSER_HOST],
    unbound: PROBED,
  },
  {
    seam: "bindThumbnailEngine",
    module: "sdk/platform/thumbnails.ts",
    // A packaged app whose code shows files' icons gets the native library's
    // (macos-app/services/thumbnails.ts, chosen by the build). The Bun desktops
    // for macOS and iOS bind none: icons there keep their glyphs.
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-thumbnails.ts", LINUX_DESKTOP],
  },
  {
    seam: "bindWasmHost",
    module: "sdk/platform/wasm.ts",
    owner: {
      yoreos: "shared",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-wasm.ts", BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
    // An app that runs scripts gets its engine's (macos-app/services/wren.ts);
    // a Wrench package's Wren worker binds its own realm's
    // (scriptc/standalone/bun-wren-worker.ts, or ScriptC's wren-worker.ts).
  },
  {
    seam: "bindWorkerHost",
    module: "sdk/platform/worker-host.ts",
    // The macOS app binds Bun's for an app whose code reaches it
    // (macos-app/services/workers.ts).
    owner: {
      yoreos: "platform",
      "macos-app": "platform",
      "ios-app": "platform",
      "linux-app": "platform",
    },
    adapters: ["shell/bootstrap-workers.ts", BUN_DESKTOP, IOS_DESKTOP, LINUX_DESKTOP],
  },
] as const satisfies readonly SeamEntry[];

export type SeamName = (typeof SEAMS)[number]["seam"];

const recorders = new Set<(seam: SeamName) => void>();

/**
 * How a root binds a seam: `bindSeam("bindAppRuntime", () =>
 * bindAppRuntime(runtime))`. It returns what the binder returns, and tells a
 * recording harness (`recordSeamBindings`) which seam was bound.
 */
export function bindSeam<T>(seam: SeamName, bind: () => T): T {
  const bound = bind();
  for (const record of recorders) record(seam);
  return bound;
}

/** Records the seams roots bind through `bindSeam` until `stop()`. */
export function recordSeamBindings() {
  const seams: SeamName[] = [];
  const record = (seam: SeamName) => {
    seams.push(seam);
  };
  recorders.add(record);
  return {
    seams: () => [...seams],
    stop() {
      recorders.delete(record);
    },
  };
}
