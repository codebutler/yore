// Roster of everything launchable — every Start menu entry, every
// desktop alias, every wallpaper. Each app's metadata lives in its own
// `./apps/<id>/manifest.js`; this file just collects them into APPS.
// Adding/removing an app means touching its manifest, not this file.
//
// Manifests are tiny pure-data modules (no app code), so importing
// them at boot stays cheap. The actual app code is still lazy via the
// `module: () => import(...)` thunk inside each manifest — modules
// cache after first load so subsequent launches are a synchronous
// toggle.
//
// Four kinds:
//   app       — opens a window. Toggle show/hide.
//   game      — interactive full-screen takeover (Snake, Mines, etc.).
//   wallpaper — ambient full-screen visual (Matrix, Conway, etc.).
//   saver     — screensaver pool entry.
//
// Mutual exclusion spans game + wallpaper + saver — only one full-screen
// visual can run at a time (they all share the grid canvas).
//
// Standardized app surface (every app module exports the same names):
//   Windowed (kind: 'app'):
//     show(opts?)        — open the window (or new instance for filer/notes)
//     hide()             — close the window
//     isVisible()        — returns boolean
//   Visual (kind: 'game' | 'wallpaper' | 'saver'):
//     start(...args)     — begin the takeover
//     stop()             — end the takeover
//     isActive()         — returns boolean
//   Optional:
//     openFile(entry)    — file-handler hook (paired with `opens: [...]`)
//     openUrl(url, p)    — URL-handler hook (paired with `scheme: '...'`).
//                          Called for cold launch AND while already
//                          running; the app shows/focuses its own window.
//                          See js/url-schemes.js for dispatcher + parsing.
//     onQuit()           — lifecycle hook the registry calls during
//                          quitApp(id) / killApp(id) / maybeQuit(id) to
//                          flush side effects the registry can't see:
//                          close peer connections, stop audio, release
//                          caches, null out cached refs. The registry
//                          owns window / tray / timer / listener teardown
//                          via sweepRecord — apps do NOT need to close
//                          their own windows here. Don't call onQuit
//                          directly from app code (it bypasses the sweep
//                          and the close-flow prompts); go through
//                          quitApp(id) (graceful, prompt-aware) or
//                          killApp(id) (forceful).
//
// Manifest fields (see any apps/<id>/manifest.js for a concrete example):
//   label       — Start menu / window title display name.
//   formerLabels — previous `label` values after a rename. Canonical
//                 `appPath()` stays on the current label; static VFS
//                 still stats the old `.app` path as an unlisted alias
//                 so existing Quick Launch / desktop pins keep working.
//   kind        — 'app' | 'game' | 'wallpaper' | 'saver'.
//   category    — VFS listing folder (defaults to `kind`). Used by
//                 appsByCategory + appPath. 'shell' opts out of /Apps.
//   icon        — Pixelarticon class hint (e.g. 'px-user'). Falls back to
//                 a generic mini-window glyph in the renderer.
//   description — one-line human summary of what the app is for. Surfaced
//                 to Butler's list_apps tool so the LLM can pick an app
//                 from a fuzzy user request.
//   keywords    — array of search synonyms (e.g. ['browser', 'web'] for
//                 surf). Used alongside `label` + `description` by Butler
//                 so "open the browser" can resolve to id 'surf'.
//   module      — thunk returning a dynamic import of the app's entry
//                 file. Stays unloaded until the app is launched.
//   opens       — list of VFS entry type codes this app handles. Looked
//                 up by file-opener.js when no creator overrides it.
//   openMimes   — list of mime types this app is the default opener for
//                 (type 'file' entries; e.g. viewer claims
//                 'application/pdf'). Scanned by file-opener.js; beats
//                 openExts because a mime is asserted by the producer.
//   openExts    — list of filename extensions (no dot, matched on the
//                 lowercased name end, so 'gz' covers '.tar.gz') this
//                 app is the default opener for (type 'file' entries;
//                 e.g. retro's ROM_EXTS, dosbox's exe/com/bat,
//                 tic80's tic). Registration order wins on overlap.
//   secondaryOpens — list of matchers for files this app CAN open but
//                 isn't the default for. Surfaced in the "Open With ▸"
//                 context-menu submenu (never auto-routed). Each matcher
//                 is a type code string ("music"), or an object with a
//                 `type` and/or `ext` ({ type: 'file', ext: ['zip'] }) —
//                 see js/file-handlers.js. Distinct from `opens`, which
//                 drives the default double-click handler.
//   creates     — list of { label, type, defaultName, defaultRecord }
//                 entries for the desktop "New" submenu.
//   scheme      — string (or array via `schemes`) of URL-scheme names
//                 this app additionally claims (e.g. snake-app claims
//                 'snake' to take the short name from its wallpaper
//                 twin). Every app already implicitly claims its id as
//                 a scheme, so most manifests don't need to declare this.
//                 Resolved by js/url-schemes.js → mod.openUrl() if the
//                 app exports one, otherwise the dispatcher just
//                 launches the app.
//   fileIcon    — file-glyph override (otherwise composed from icon).
//   help        — relative path to a markdown help page for this app
//                 (e.g. 'js/apps/calc/help.md'). The Help app lists every
//                 app that declares one under its "Applications" section
//                 and renders the file; other apps can deep-link to it via
//                 loadAppModule('help').then(m => m.show({ app: '<id>' })).
//   packages    — list of disc-package ids (issue #288) this app needs,
//                 each a string (required) or { id, optional } (a
//                 selectable optional component). Lets the Setup wizard
//                 offer an NSIS-style "Choose Components" page and the
//                 Add/Remove control panel group discs under their app.
//                 Read via appPackages(id); reverse lookup is
//                 ownerOfPackage(pkgId). Apps still call ensureDisc /
//                 installApp to actually install.
//   verbs       — cross-app scripting dictionary (the verb SCHEMA). See
//                 docs/cross-app-scripting.md §7.
//   scripting   — optional thunk returning a dynamic import of a module
//                 that exports the verb HANDLERS. The dispatcher loads it
//                 lazily on the first `tell` and resolves a verb there
//                 before falling back to the create() instance — so a
//                 verb's implementation can live out of the instance
//                 (calc's press/display/clear), while intent methods that
//                 double as verbs (Mail.openCompose) stay on the instance.
//   objectModel — optional thunk resolving to the app's scripting object
//                 model as documentation data (ObjectModelClass[], see
//                 js/scripting/object-model-doc.ts): the classes the app's
//                 own Wren programs are written against. Help renders it
//                 under Wren ▸ "<Label> Object Model" without importing the
//                 app (Wrench: forms, controls, events, Printer, …).
//   contextItems — optional function returning extra right-click verbs
//                 for the app itself ({ label, icon?, action }[]). Every
//                 place that shows the app — its Start-menu row, its /Apps
//                 entry, a shortcut to it — appends them after its own
//                 items, without loading the app. Read via
//                 appContextItems(id). A made app's "Open in Wrench"
//                 (js/scripting/droplets.ts) is one.
//   proxy       — optional yore6 / guest-IPv6 gateway binding: eager
//                 { identity, listen[], dns? } plus a lazy module thunk
//                 exporting handleConnection (and optional listDnsNames).
//                 Discovered by js/vnet/proxy/; must load without create().

// ── Registry types ───────────────────────────────────────────────────
// The standardized app-instance surface documented above. Every member
// is optional because windowed apps carry show/hide/isVisible while
// visuals carry start/stop/isActive; method syntax keeps the checks
// bivariant so each app's concrete signatures (typed opts objects,
// specific entry shapes) stay assignable.
export interface AppInstance {
  show?(...args: unknown[]): unknown;
  hide?(): void;
  isVisible?(): boolean;
  start?(...args: unknown[]): unknown;
  stop?(): void;
  isActive?(): boolean;
  openFile?(entry: unknown): unknown;
  openUrl?(url: string | URL, params?: unknown): unknown;
  onQuit?(): void;
  // Dev-loop hot rebuild seam (js/gui-app.ts toolkitApp): lets
  // replaceAppModuleForDevelopment rebuild a window's content in place instead
  // of quitting and relaunching the app. Absent on every other instance shape.
  development?: {
    readonly instance: object;
    owns(win: Window): boolean;
    release(win: Window): void;
    adopt(win: Window): Promise<void>;
  };
  // Published cross-app intent methods — the launch-handoff seam (CLAUDE.md
  // "Launching/handing off to another app"): a target app exposes a named
  // method that another app reaches via `loadAppModule("<id>")`, never an
  // `import()`. Optional here because only the owning app implements each.
  openIm?(...args: unknown[]): unknown;
  openCompose?(...args: unknown[]): unknown;
  openConsole?(...args: unknown[]): unknown;
  openWith?(...args: unknown[]): unknown;
  // File-action plugin hook — runs a context-menu verb the app declared
  // in its manifest `fileActions` (see js/file-actions.js). `ctx` carries
  // the VFS entry the menu was opened on. Optional; only contributing
  // apps implement it (e.g. Archiver's "Extract").
  runFileAction?(id: string, ctx: { entry: unknown }): unknown;
}

// What a manifest's `module:` thunk resolves to: either a `create()`
// factory module (modern) or a legacy module exporting the instance
// surface directly at the top level.
export interface AppModule extends AppInstance {
  create?(): AppInstance;
}

// One `creates:` entry (desktop "New" submenu). `create` is an optional
// full override (stickies) — bivariant method syntax so an app's typed
// signature assigns; callers invoke it via file-creator.js.
export interface AppCreateSpec {
  label: string;
  type?: string;
  defaultName?: string;
  defaultRecord?: Record<string, unknown>;
  create?(parentPath: string, extras: Record<string, unknown>): Promise<string>;
  icon?: string | null;
}

export interface CreatableFile extends AppCreateSpec {
  readonly appId: string;
  readonly icon: string | null;
}

// One registry entry — the manifest fields documented in the header
// comment above. Extra app-specific fields (scriptClass, events, …)
// ride along untyped via the index signature.
export interface AppManifest {
  label: string;
  /** Previous labels after a rename; old `.app` paths still stat. */
  formerLabels?: string[];
  kind: string;
  category?: string;
  icon?: string;
  fileIcon?: string;
  description?: string;
  keywords?: string[];
  module: () => Promise<AppModule>;
  opens?: string[];
  openMimes?: string[];
  openExts?: string[];
  secondaryOpens?: (string | { type?: string; ext?: string[] })[];
  // Context-menu verbs this app contributes for matching files — pure
  // data the shell offers without loading the app (see js/file-actions.js
  // + FileActionSpec in js/file-handlers.js). Executed lazily via the
  // app's runFileAction hook.
  fileActions?: FileActionSpec[];
  creates?: AppCreateSpec[];
  scheme?: string;
  schemes?: string[];
  trayIds?: string[];
  help?: string;
  packages?: (string | { id: string; optional?: boolean })[];
  verbs?: Record<string, unknown>;
  events?: Record<string, unknown>;
  scripting?: () => Promise<unknown>;
  objectModel?: () => Promise<readonly ObjectModelClass[]>;
  scriptClass?: string;
  /**
   * Guest IPv6 / yore6 gateway binding — eager ports/DNS + lazy module thunk
   * (same seam as scripting:). See js/vnet/proxy/ and the yore6 plan.
   */
  proxy?: ProxyManifest;
  contextItems?: () => readonly AppContextItem[];
  _dynamic?: boolean;
}

/** One extra right-click verb an app declares for itself (manifest
 *  `contextItems`). `icon` is a pixelarticon name without the `px-`. */
export interface AppContextItem {
  readonly label: string;
  readonly icon?: string;
  readonly action: () => void | Promise<void>;
}

/** The right-click verbs app `id` declares for itself; none for an unknown id. */
export function appContextItems(id: string | null | undefined): readonly AppContextItem[] {
  return (id ? APPS[id]?.contextItems?.() : undefined) ?? [];
}

// ── Lazy app windows ─────────────────────────────────────────────────
import type { FileActionSpec } from "./file-handlers.ts";
import type { ProxyManifest } from "./vnet/proxy/types.ts";
import type { ObjectModelClass } from "./scripting/object-model-doc.ts";
import { manifest as surfManifest } from "./apps/surf/manifest.ts";
import { manifest as spinManifest } from "./apps/spin/manifest.ts";
import { manifest as buzzManifest } from "./apps/buzz/manifest.ts";
import { manifest as butlerManifest } from "./apps/butler/manifest.ts";
import { manifest as wireManifest } from "./apps/wire/manifest.ts";
import { manifest as chirpManifest } from "./apps/chirp/manifest.ts";
import { manifest as beaconManifest } from "./apps/beacon/manifest.ts";
import { manifest as ampManifest } from "./apps/amp/manifest.ts";
import { manifest as camManifest } from "./apps/cam/manifest.ts";
import { manifest as grooveManifest } from "./apps/groove/manifest.ts";
import { manifest as flickManifest } from "./apps/flick/manifest.ts";
import { manifest as viewerManifest } from "./apps/viewer/manifest.ts";
import { manifest as calcManifest } from "./apps/calc/manifest.ts";
import { manifest as installerManifest } from "./apps/installer/manifest.ts";
import { manifest as atlasManifest } from "./apps/atlas/manifest.ts";
import { manifest as omniaManifest } from "./apps/omnia/manifest.ts";
import { manifest as stickiesManifest } from "./apps/stickies/manifest.ts";
import { manifest as textManifest } from "./apps/text/manifest.ts";
import { manifest as scribeManifest } from "./apps/scribe/manifest.ts";
import { manifest as pageManifest } from "./apps/page/manifest.ts";
import { manifest as sheetManifest } from "./apps/sheet/manifest.ts";
import { manifest as slideManifest } from "./apps/slide/manifest.ts";
import { manifest as mailManifest } from "./apps/mail/manifest.ts";
import { manifest as solitaireManifest } from "./apps/solitaire/manifest.ts";
import { manifest as heartsManifest } from "./apps/hearts/manifest.ts";
import { manifest as brushManifest } from "./apps/brush/manifest.ts";
import { manifest as burstManifest } from "./apps/burst/manifest.ts";
import { manifest as wrenchManifest } from "./apps/wrench/manifest.ts";
import { manifest as clockManifest } from "./apps/clock/manifest.ts";
import { manifest as calendarManifest } from "./apps/calendar/manifest.ts";
import { manifest as tasksManifest } from "./apps/tasks/manifest.ts";
import { manifest as usageManifest } from "./apps/usage/manifest.ts";
import { manifest as cardsManifest } from "./apps/cards/manifest.ts";
import { manifest as internalsManifest } from "./apps/internals/manifest.ts";
import { manifest as terminalManifest } from "./apps/terminal/manifest.ts";
import { manifest as linuxManifest } from "./apps/linux/manifest.ts";
import { manifest as glyphsManifest } from "./apps/glyphs/manifest.ts";
import { manifest as settingsScreensaverManifest } from "./apps/settings-screensaver/manifest.ts";
import { manifest as settingsPackagesManifest } from "./apps/settings-packages/manifest.ts";
import { manifest as settingsSecurityManifest } from "./apps/settings-security/manifest.ts";
import { manifest as settingsNetworkManifest } from "./apps/settings-network/manifest.ts";
import { manifest as settingsSpeechManifest } from "./apps/settings-speech/manifest.ts";
import { manifest as settingsDisplayManifest } from "./apps/settings-display/manifest.ts";
import { manifest as settingsYoreNetManifest } from "./apps/settings-yorenet/manifest.ts";
import { manifest as settingsSyncManifest } from "./apps/settings-sync/manifest.ts";
import { manifest as filerManifest } from "./apps/filer/manifest.ts";
import { manifest as archiverManifest } from "./apps/archiver/manifest.ts";
import { manifest as eggManifest } from "./apps/egg/manifest.ts";
import { manifest as reversiManifest } from "./apps/reversi/manifest.ts";
import { manifest as retroManifest } from "./apps/retro/manifest.ts";
import { manifest as tamaManifest } from "./apps/tama/manifest.ts";
import { manifest as pinballManifest } from "./apps/pinball/manifest.ts";
import { manifest as gliderManifest } from "./apps/glider/manifest.ts";
import { manifest as chopperManifest } from "./apps/chopper/manifest.ts";
import { manifest as classicubeManifest } from "./apps/classicube/manifest.ts";
import { manifest as doomManifest } from "./apps/doom/manifest.ts";
import { manifest as wineManifest } from "./apps/wine/manifest.ts";
import { manifest as executorManifest } from "./apps/executor/manifest.ts";
import { manifest as dosboxManifest } from "./apps/dosbox/manifest.ts";
import { manifest as flashManifest } from "./apps/flash/manifest.ts";
import { manifest as scummvmManifest } from "./apps/scummvm/manifest.ts";
import { manifest as tic80Manifest } from "./apps/tic80/manifest.ts";
import { manifest as tuxracerManifest } from "./apps/tuxracer/manifest.ts";
import { manifest as wasm4Manifest } from "./apps/wasm4/manifest.ts";
import { manifest as machinesManifest } from "./apps/machines/manifest.ts";
import { manifest as helpManifest } from "./apps/help/manifest.ts";
import { manifest as tipsManifest } from "./apps/tips/manifest.ts";

// ── Games (wallpaper twin + windowed twin live in the same dir) ──────
import {
  wallpaperManifest as snakeManifest,
  appManifest as snakeAppManifest,
} from "./apps/snake/manifest.ts";
import {
  wallpaperManifest as arkanoidManifest,
  appManifest as arkanoidAppManifest,
} from "./apps/arkanoid/manifest.ts";
import {
  wallpaperManifest as chompManifest,
  appManifest as chompAppManifest,
} from "./apps/chomp/manifest.ts";
import {
  wallpaperManifest as invadersManifest,
  appManifest as invadersAppManifest,
} from "./apps/invaders/manifest.ts";
import {
  wallpaperManifest as minesManifest,
  appManifest as minesAppManifest,
} from "./apps/mines/manifest.ts";
import {
  wallpaperManifest as wallsManifest,
  appManifest as wallsAppManifest,
} from "./apps/walls/manifest.ts";
import { appManifest as tetrisAppManifest } from "./apps/tetris/manifest.ts";
import { appManifest as asteroidsAppManifest } from "./apps/asteroids/manifest.ts";
import { manifest as teapotManifest } from "./apps/teapot/manifest.ts";

// ── Wallpapers (ambient full-screen visual) ──────────────────────────
import { manifest as matrixManifest } from "./apps/matrix/manifest.ts";
import { manifest as hudGridManifest } from "./apps/hud-grid/manifest.ts";
import { manifest as conwayManifest } from "./apps/conway/manifest.ts";
import { manifest as snowManifest } from "./apps/snow/manifest.ts";
import { manifest as sonarManifest } from "./apps/sonar/manifest.ts";
import { manifest as mandelbrotManifest } from "./apps/mandelbrot/manifest.ts";
import { manifest as turingManifest } from "./apps/turing/manifest.ts";
import { manifest as crosshairManifest } from "./apps/crosshair/manifest.ts";

// ── Savers (screensaver pool) ────────────────────────────────────────
import { manifest as bouncingLogoManifest } from "./apps/bouncing-logo/manifest.ts";
import { manifest as starfieldManifest } from "./apps/starfield/manifest.ts";
import { manifest as pipesManifest } from "./apps/pipes/manifest.ts";
import { manifest as flyingToastersManifest } from "./apps/flying-toasters/manifest.ts";

export const APPS: Record<string, AppManifest> = {
  surf: surfManifest,
  spin: spinManifest,
  buzz: buzzManifest,
  butler: butlerManifest,
  wire: wireManifest,
  chirp: chirpManifest,
  beacon: beaconManifest,
  amp: ampManifest,
  cam: camManifest,
  groove: grooveManifest,
  flick: flickManifest,
  viewer: viewerManifest,
  calc: calcManifest,
  installer: installerManifest,
  help: helpManifest,
  tips: tipsManifest,
  atlas: atlasManifest,
  omnia: omniaManifest,
  stickies: stickiesManifest,
  text: textManifest,
  scribe: scribeManifest,
  page: pageManifest,
  sheet: sheetManifest,
  slide: slideManifest,
  mail: mailManifest,
  solitaire: solitaireManifest,
  hearts: heartsManifest,
  brush: brushManifest,
  burst: burstManifest,
  wrench: wrenchManifest,
  clock: clockManifest,
  calendar: calendarManifest,
  tasks: tasksManifest,
  usage: usageManifest,
  cards: cardsManifest,
  internals: internalsManifest,
  terminal: terminalManifest,
  linux: linuxManifest,
  glyphs: glyphsManifest,
  "settings-screensaver": settingsScreensaverManifest,
  "settings-packages": settingsPackagesManifest,
  "settings-security": settingsSecurityManifest,
  "settings-network": settingsNetworkManifest,
  "settings-speech": settingsSpeechManifest,
  "settings-display": settingsDisplayManifest,
  "settings-yorenet": settingsYoreNetManifest,
  "settings-sync": settingsSyncManifest,
  filer: filerManifest,
  archiver: archiverManifest,
  egg: eggManifest,
  reversi: reversiManifest,
  retro: retroManifest,
  tama: tamaManifest,

  // Games-as-wallpapers — interactive full-screen takeover. Same
  // launch semantics as ambient wallpapers (start/stop, mutually
  // exclusive). Each has a windowed twin below ('<name>-app') that
  // runs the same game logic inside a yore-window.
  snake: snakeManifest,
  arkanoid: arkanoidManifest,
  chomp: chompManifest,
  invaders: invadersManifest,
  mines: minesManifest,
  walls: wallsManifest,

  // Toys-as-apps — same game logic, windowed. category:'game-beta'
  // places them in /Apps/Games/Beta alongside Egg and the other
  // homegrown games (the wasm ports of real games stay in /Apps/Games).
  "snake-app": snakeAppManifest,
  "arkanoid-app": arkanoidAppManifest,
  "chomp-app": chompAppManifest,
  "invaders-app": invadersAppManifest,
  "mines-app": minesAppManifest,
  "walls-app": wallsAppManifest,
  "tetris-app": tetrisAppManifest,
  "asteroids-app": asteroidsAppManifest,
  teapot: teapotManifest,

  pinball: pinballManifest,
  glider: gliderManifest,
  chopper: chopperManifest,
  classicube: classicubeManifest,
  doom: doomManifest,
  // wine before dosbox: both could claim .exe — wine takes it by registration
  // order and content-sniffs DOS programs back over to dosbox.
  wine: wineManifest,
  executor: executorManifest,
  dosbox: dosboxManifest,
  flash: flashManifest,
  scummvm: scummvmManifest,
  tic80: tic80Manifest,
  tuxracer: tuxracerManifest,
  wasm4: wasm4Manifest,
  machines: machinesManifest,

  // Wallpapers
  matrix: matrixManifest,
  "hud-grid": hudGridManifest,
  conway: conwayManifest,
  snow: snowManifest,
  sonar: sonarManifest,
  mandelbrot: mandelbrotManifest,
  turing: turingManifest,
  crosshair: crosshairManifest,

  // Savers
  "bouncing-logo": bouncingLogoManifest,
  starfield: starfieldManifest,
  pipes: pipesManifest,
  "flying-toasters": flyingToastersManifest,
};

// ── Dynamic (synthetic) registration ─────────────────────────────────
// Runtime-generated apps — Wren droplets (js/scripting/droplets.js) —
// register here instead of shipping a manifest file. The entry shape is
// identical to a static manifest; everything downstream (openApp,
// appsByCategory → /Apps listing → Start menu, file-opener creator
// lookup, process records) works unmodified because it all reads APPS
// at call time. Callers own VFS invalidation (the registry doesn't know
// which listing paths an entry surfaces under) and must killApp(id)
// before unregistering a running app.
export function registerDynamicApp(
  id: string,
  manifest: {
    label: string;
    kind: string;
    category: string;
    icon: string;
    fileIcon: string;
    description: string;
    module: () => Promise<{
      create: () => {
        show: () => Promise<void>;
        hide: () => void;
        isVisible: () => boolean;
        openFile(entry: unknown): Promise<void>;
        onQuit: () => void;
      };
    }>;
    contextItems?: () => readonly AppContextItem[];
  },
) {
  if (!id || !manifest) throw new Error("registerDynamicApp: id and manifest required");
  if (APPS[id] && !APPS[id]._dynamic) {
    throw new Error("registerDynamicApp: id collides with a static app: " + id);
  }
  APPS[id] = { ...manifest, _dynamic: true };
  notifyProcessesChanged();
}

export function unregisterDynamicApp(id: string) {
  const entry = APPS[id];
  if (!entry || !entry._dynamic) return;
  delete APPS[id];
  notifyProcessesChanged();
}

// Full-screen-visual kinds: any of these takes over the grid canvas.
// Mutual exclusion in launchApp / startApp / currentVisualId / screensaver
// spans this whole set — they can't coexist visually.
const VISUAL_KINDS = new Set(["wallpaper", "saver", "game"]);

// ── Process records ──────────────────────────────────────────────────
//
// Every running app gets a ProcessRecord owned by this module. The record
// is the authoritative roster of resources the app holds: windows, tray
// icons, intervals, timeouts, scheduled frames,
// custom teardowns. Apps acquire resources through the `proc.*` helpers
// returned by getProc(id) so the registry can guarantee clean teardown
// on kill, even if the module's onQuit() is missing, broken, or no-ops.

import { emit as busEmit, on as busOn } from "./bus.ts";
import { WindowHandle } from "../sdk/platform/window.ts";
import type { Window } from "../sdk/gui/toolkit.ts";
import { frameStateFor, semanticWindowForHandle } from "./window-manager/semantic-window.ts";
import { scheduleFrame } from "../sdk/platform/scheduling.ts";

import { TOPIC_WINDOW_CLOSED, closeWindow, SHOW_HIDE_MS } from "./window-actions.ts";

export const TOPIC_PROCESSES_CHANGED = "yore.processes.changed";
export const TOPIC_SERVICES_CHANGED = "yore.services.changed";

class ProcessRecord {
  id: string;
  entry: AppManifest | undefined;
  module: AppModule | null;
  instance: AppInstance | null;
  windows: Set<WindowHandle>;
  // Tray registrations are value identities owned by the tray widget layer;
  // keeping DOM elements here would couple process lifetime to one renderer.
  tray: Map<object, (() => void) | null>;
  intervals: Set<number>;
  timeouts: Set<number>;
  frames: Set<() => void>;
  teardowns: Set<() => void>;
  _quitting: boolean;

  constructor(id: string, entry: AppManifest | undefined) {
    this.id = id;
    this.entry = entry;
    this.module = null; // raw module object (lazy import result)
    this.instance = null; // active app instance (module.create() result, or module itself for legacy apps)
    this.windows = new Set();
    this.tray = new Map();
    this.intervals = new Set();
    this.timeouts = new Set();
    this.frames = new Set();
    this.teardowns = new Set();
    this._quitting = false; // guards quitApp re-entrancy (see quitApp)
  }
  hasLiveWindow() {
    // A window is "live" if it's both still mounted in the DOM and not
    // marked closed. Apps that w.remove() directly (without calling
    // unregisterWindow) leave detached refs in the Set; isConnected
    // catches those instead of trusting them as alive.
    for (const w of this.windows) {
      if (w.isConnected() && !frameStateFor(w).closed) return true;
    }
    return false;
  }
  isAlive() {
    if (this.hasLiveWindow()) return true;
    if (this.tray.size) return true;
    if (this.intervals.size || this.timeouts.size) return true;
    if (this.frames.size) return true;
    if (this.teardowns.size) return true;
    if (VISUAL_KINDS.has(this.entry?.kind ?? "") && this.instance) {
      try {
        return !!this.instance.isActive?.();
      } catch {
        return false;
      }
    }
    return false;
  }
  // Should the app keep running once its last window has closed? Only an
  // EXPLICIT background presence counts — a live window, a tray icon, or an
  // active visual. Background getProc resources (timers/frame callbacks)
  // deliberately do NOT: when × closes the last window, those get released
  // by the sweep rather than pinning a window-less, trayless record alive
  // forever (the "shows as running after close" bug in issue #90). Distinct
  // from isAlive(), which answers "is it running at all?" for the Monitor.
  keepsRunning() {
    if (this.hasLiveWindow()) return true;
    if (this.tray.size) return true;
    if (VISUAL_KINDS.has(this.entry?.kind ?? "") && this.instance) {
      try {
        return !!this.instance.isActive?.();
      } catch {
        return false;
      }
    }
    return false;
  }
}

const processes = new Map<string, ProcessRecord>();
// Vite-only module overrides. Production never populates this map; in
// development an accepted app update lands here so the next factory instance
// comes from the revised native-ESM graph rather than the manifest thunk's
// browser-cached namespace.
const developmentModules = new Map<string, AppModule>();

function ensureRecord(id: string) {
  let rec = processes.get(id);
  if (!rec) {
    rec = new ProcessRecord(id, APPS[id]);
    processes.set(id, rec);
  }
  return rec;
}

function notifyProcessesChanged() {
  busEmit(TOPIC_PROCESSES_CHANGED);
}

// Per-app handle. Apps stash this at module scope and use it for every
// resource acquisition. Each helper auto-records against the owning
// record so killApp(id) can walk and tear down even when the module's
// own onQuit() is missing, broken, or no-ops.
export function getProc(id: string) {
  // Resolve the record on every call rather than capturing it once: a
  // module-level `const proc = getProc(id)` must keep working after the
  // record is swept + recreated (maybeQuit deletes the record on the last
  // window close, then the next launch builds a fresh one). ensureRecord
  // returns the live record, so resources always register against the
  // record the registry will actually tear down. Cleanup closures capture
  // the record they registered against — that's the same record, and if
  // it's already been swept the delete is a harmless no-op.
  return {
    id,
    get record() {
      return ensureRecord(id);
    },

    setInterval(fn: TimerHandler, ms: number) {
      const rec = ensureRecord(id);
      const tid = setInterval(fn, ms);
      rec.intervals.add(tid);
      return tid;
    },
    clearInterval(tid: number) {
      clearInterval(tid);
      ensureRecord(id).intervals.delete(tid);
    },

    setTimeout(fn: () => void, ms: number) {
      const rec = ensureRecord(id);
      const tid = setTimeout(() => {
        rec.timeouts.delete(tid);
        fn();
      }, ms);
      rec.timeouts.add(tid);
      return tid;
    },
    clearTimeout(tid: number) {
      clearTimeout(tid);
      ensureRecord(id).timeouts.delete(tid);
    },

    scheduleFrame(fn: (now: number) => void) {
      const rec = ensureRecord(id);
      let cancelNative = () => {};
      const cancel = () => {
        cancelNative();
        rec.frames.delete(cancel);
      };
      cancelNative = scheduleFrame((time) => {
        rec.frames.delete(cancel);
        fn(time);
      });
      rec.frames.add(cancel);
      return cancel;
    },

    registerTeardown(fn: () => void) {
      const rec = ensureRecord(id);
      rec.teardowns.add(fn);
      return () => rec.teardowns.delete(fn);
    },
  };
}

// Registry-internal hooks for window + tray auto-registration. Imported
// by app-mount.ts and the tray model (js/tray.ts), not by app code.
export function registerWindow(id: string, win: WindowHandle) {
  if (!id || !win) return;
  ensureRecord(id).windows.add(win);
  notifyProcessesChanged();
}
export function unregisterWindow(id: string, win: WindowHandle) {
  const rec = processes.get(id);
  if (!rec) return;
  rec.windows.delete(win);
  notifyProcessesChanged();
}

/** Native frame roster reserved for registry/window-manager policy. */
function systemWindowHandles(id: string): WindowHandle[] {
  const rec = processes.get(id);
  if (!rec) return [];
  const out: WindowHandle[] = [];
  for (const handle of rec.windows) {
    if (handle.isConnected() && !frameStateFor(handle).closed) out.push(handle);
  }
  return out;
}

// All live (mounted, not closed) yore-windows for an app. Covers cached
// windows (singleton: true / instanceKey: ...) AND uncached windows
// (apps that mount fresh-per-launch). Apps use this for "do something
// to every open instance" — broadcast events, flush state, etc. — and
// for the focus-existing-or-mount-new pattern when they choose not to
// rely on the cache.
export function appWindows(id: string): Window[] {
  const out: Window[] = [];
  for (const handle of systemWindowHandles(id)) {
    const semanticWindow = semanticWindowForHandle(handle);
    if (semanticWindow) out.push(semanticWindow);
  }
  return out;
}
/** True when the app has at least one open (connected, not closed) window
 *  that isn't minimized. */
export function isAppWindowVisible(id: string): boolean {
  return appWindows(id).some((w) => !w.frameState().minimized);
}

export function registerTrayIcon(trayId: string, token: object, onOwnerTeardown?: () => void) {
  const ownerId = trayOwnerFor(trayId);
  if (!ownerId || !token) return;
  ensureRecord(ownerId).tray.set(token, onOwnerTeardown ?? null);
  notifyProcessesChanged();
}
export function unregisterTrayIcon(trayId: string, token: object) {
  const ownerId = trayOwnerFor(trayId);
  const rec = ownerId && processes.get(ownerId);
  if (!rec) return;
  rec.tray.delete(token);
  notifyProcessesChanged();
}

function trayOwnerFor(trayId: string) {
  if (APPS[trayId]) return trayId;
  for (const [appId, entry] of Object.entries(APPS)) {
    if (Array.isArray(entry.trayIds) && entry.trayIds.includes(trayId)) {
      return appId;
    }
  }
  return null;
}

function moduleFor(id: string) {
  return processes.get(id)?.module || null;
}
function isLoaded(id: string) {
  return !!moduleFor(id);
}

// loadApp returns the live "app instance". For apps that export a
// `create()` factory, the registry calls create() lazily on first
// launch, caches the returned object on the process record, and
// releases it during maybeQuit so the next launch gets a fresh
// instance (with reset state).
//
// For legacy apps that export show/hide/etc directly at the module
// level, the module *is* the instance — `create` is undefined, so we
// just return the module. Both shapes flow through the same callers
// (mod.show(...), mod.isVisible(), etc.).
async function loadApp(id: string) {
  const rec = ensureRecord(id);
  if (rec.instance) return rec.instance;
  if (!rec.module) {
    const entry = APPS[id];
    if (!entry) throw new Error("Unknown app: " + id);
    rec.module = developmentModules.get(id) ?? (await entry.module());
  }
  rec.instance = typeof rec.module.create === "function" ? rec.module.create() : rec.module;
  notifyProcessesChanged();
  return rec.instance;
}

// ── Quit / Kill ──────────────────────────────────────────────────────

// Run the app's onQuit() flush (best-effort), tear down every tracked
// resource, stop a visual if applicable, and drop the record. Shared by
// killApp (forceful) and quitApp (after the close flow's prompts have
// all been confirmed).
function teardownApp(id: string) {
  const rec = processes.get(id);
  if (!rec) return;
  try {
    rec.instance?.onQuit?.();
  } catch (e) {
    console.error("[registry] onQuit threw:", id, e);
  }
  sweepRecord(rec, id);
  if (VISUAL_KINDS.has(rec.entry?.kind ?? "")) {
    try {
      rec.instance?.stop?.();
    } catch (e) {
      console.error("[registry] stop threw:", id, e);
    }
  }
  rec.instance = null;
  processes.delete(id);
  notifyProcessesChanged();
}

// Graceful, cancellable quit. Drives each of the app's window clusters
// through the real close flow (closeWindow) so per-window prompts —
// document "Delete this draft?", the dirty-cluster discard-changes
// dialog — fire and the user can cancel. The first cancelled close
// aborts the whole quit (nothing is torn down). Once every window has
// closed, teardownApp flushes onQuit() and sweeps the leftover footprint
// (tray icon, timers, listeners) and drops the record.
//
// _quitting guards re-entrancy: amp wires onClose: () => quitApp('amp'),
// so closeWindow → close policy → quitApp would loop forever otherwise.
// The inner call no-ops; the outer quit's teardownApp removes the window.
export async function quitApp(id: string) {
  const rec = processes.get(id);
  if (!rec || rec._quitting) return;
  rec._quitting = true;
  // Lead/ungrouped windows only — closeWindow handles cluster members.
  const leads = systemWindowHandles(id).filter((w) => !w.group() || w.clusterLead());
  for (const w of leads) {
    let closed = false;
    try {
      closed = await closeWindow(w);
    } catch (e) {
      console.error("[registry] quit close threw:", id, e);
    }
    if (!closed) {
      rec._quitting = false;
      return;
    } // user cancelled → abort
  }
  // All windows closed. Defer the teardown by the close-flow fade so the
  // window finishes animating out before sweepRecord yanks it from the DOM.
  // (_quitting stays true through the defer; teardownApp drops the record.)
  setTimeout(() => teardownApp(id), SHOW_HIDE_MS);
}

// Auto-quit hook: after a window closes (destroyed via × / destroyWindowGroup,
// or hidden via a tray-app's onClose), check whether the owning record still
// keeps the app running — a live window, a tray icon, or an active visual. If
// not, drop the record (and give the module one last onQuit() call).
// Triggered by the cb.window.closed bus signal window-actions emits.
//
// Apps with module-level state (a cached `mountPromise`, a cached `win`
// ref) MUST export an `onQuit()` that resets that state — otherwise the
// next launch thinks it's already mounted but finds the DOM gone.
// Apps that don't define `onQuit()` still get their yore-windows removed
// here as a safety net, so the DOM doesn't leak; the module-state
// staleness is on the app to fix.
export function maybeQuit(id: string) {
  const rec = processes.get(id);
  if (!rec) return;
  if (rec.keepsRunning()) return;
  try {
    rec.instance?.onQuit?.();
  } catch (e) {
    console.error("[registry] onQuit threw:", id, e);
  }
  sweepRecord(rec, id);
  // Release the instance so GC can reclaim it. The raw module stays
  // cached on the record (ES modules can't be unloaded) but the
  // instance — closures, refs to DOM, in-memory caches — gets dropped.
  // Next launch calls module.create() again for a fresh instance.
  rec.instance = null;
  processes.delete(id);
  notifyProcessesChanged();
}

// Tear down every tracked resource on a process record. Shared by
// maybeQuit (cooperative — runs after mod.onQuit()) and killApp
// (forceful — runs even if mod.onQuit() threw). The Sets are
// intentionally walked individually so one failing teardown doesn't
// skip the rest.
function sweepRecord(rec: ProcessRecord, id: string) {
  for (const win of rec.windows) {
    try {
      win.remove();
    } catch {}
  }
  for (const onOwnerTeardown of rec.tray.values()) {
    try {
      onOwnerTeardown?.();
    } catch {}
  }
  for (const tid of rec.intervals) {
    try {
      clearInterval(tid);
    } catch {}
  }
  for (const tid of rec.timeouts) {
    try {
      clearTimeout(tid);
    } catch {}
  }
  for (const cancel of rec.frames) {
    try {
      cancel();
    } catch (e) {
      console.error("[registry] frame cancellation threw:", id, e);
    }
  }
  for (const fn of rec.teardowns) {
    try {
      fn();
    } catch (e) {
      console.error("[registry] teardown threw:", id, e);
    }
  }
}

// Forceful shutdown — no prompts, no cancel. Best-effort onQuit() then
// tear everything down regardless of what the module did. The escape
// hatch for a wedged app (Monitor's Kill button).
export function killApp(id: string) {
  teardownApp(id);
}

// Vite's app-entry acceptance boundary calls this with the newly evaluated
// module namespace. Keep the desktop alive, but rebuild the changed app from
// its normal create() factory so all retained widgets, signals, listeners, and
// process resources cross the same teardown boundary as a real app restart.
//
// The toolkitApp seam is usable only when the instance's LIFECYCLE is still
// the toolkitApp object's own. `{ ...app, add, complete }` (Tasks — scripting
// verbs added) qualifies; `{ ...app, onQuit() { engine.teardown(); … } }` or
// a wrapped show() that claims an emulator slot (DOOM, DOSBox, TIC-80,
// ClassiCube) does not — that wrapper lifecycle is invisible to the seam, so
// such an instance takes the full quit + relaunch.
const LIFECYCLE_METHODS = ["show", "hide", "isVisible", "onQuit", "start", "stop"] as const;
function developmentSeamOf(instance: AppInstance): AppInstance["development"] | undefined {
  const seam = instance.development;
  if (!seam) return undefined;
  const base = seam.instance as AppInstance;
  if (base === instance) return seam;
  for (const method of LIFECYCLE_METHODS) if (instance[method] !== base[method]) return undefined;
  return seam;
}

// Two paths. HOT: when the running instance and the new module's instance
// both publish the toolkitApp `development` seam and the old one built every
// live window, each window's content is released and rebuilt in place — the
// frame keeps its geometry/stacking, and the record (with every store timer,
// frame, or teardown registered against it) is left alone, since the modules
// that registered them keep their identity across the update. FALLBACK:
// quit + relaunch, restoring each window's frame rect. Multi-window/document
// instances cannot yet be replayed because the registry does not retain the
// arguments that opened each window. Returning false asks the dev client to
// perform a full reload instead of silently reopening the wrong document or
// losing windows.
// How long the document rebuild path waits for the new module's mount before
// giving up on the in-place rebuild (see below).
const REBUILD_SETTLE_MS = 5000;

export async function replaceAppModuleForDevelopment(id: string, nextModule: AppModule) {
  const entry = APPS[id];
  if (!entry) return false;
  developmentModules.set(id, nextModule);

  const rec = processes.get(id);
  if (!rec?.instance) return true;
  if (typeof nextModule.create !== "function") return false;

  const windows = appWindows(id);
  const previous = rec.instance;

  // Document instance windows (Text, Page, Sheet, Brush — anything mounted
  // with `instanceKey` + `document:`): the window's instanceKey is the file's
  // inode, so the argument that opened it is recoverable. Release each
  // window's content and per-window records, quit the old module, and
  // re-open every file through the NEW module's openFile — its mount hits
  // the instanceKey cache and rebuilds into the same frame (js/gui-app.ts
  // releaseInstanceWindowForDevelopment). Any other instance-keyed window
  // (folders, notes, IM peers) has no generic open verb: full reload.
  if (windows.length > 0 && windows.every((win) => win.instanceKey() != null)) {
    if (!windows.every((win) => win.isDocument())) return false;
    const { isInstanceWindow } = await import("./gui-app.ts");
    if (!windows.every(isInstanceWindow)) return false;
    const { currentPath } = await import("./document-window.ts");
    const { stat } = await import("./vfs/index.ts");
    const { activeWindow } = await import("./window-manager/index.ts");
    const { minimizeWindow, showWindowGroup } = await import("./window-actions.ts");
    const targets: Array<{ win: Window; entry: unknown; minimized: boolean }> = [];
    for (const win of windows) {
      const path = await currentPath(win);
      const entry = path ? await stat(path).catch(() => null) : null;
      if (!entry) return false;
      targets.push({ win, entry, minimized: win.frameState().minimized });
    }
    const activeBefore = activeWindow();
    const next: AppInstance = nextModule.create();
    if (typeof next.openFile !== "function") return false;
    const { releaseInstanceWindowForDevelopment, instanceWindowRebuilt } =
      await import("./gui-app.ts");
    for (const { win } of targets) releaseInstanceWindowForDevelopment(win);
    try {
      previous.onQuit?.();
    } catch (e) {
      console.error("[registry] onQuit threw during hot rebuild:", id, e);
    }
    rec.module = nextModule;
    rec.instance = next;
    // The released frames are empty until the new module's mount rebuilds
    // them, so an openFile that throws or never reaches the mount has no
    // in-page recovery: report failure and let the dev loop reload the page.
    // The editors return show()'s promise, so this also waits for the file
    // read, the editor fill, and the per-window wiring that follow the mount.
    for (const { entry } of targets) {
      try {
        await next.openFile(entry);
      } catch (e) {
        console.error(`[hmr] ${id}: openFile threw during hot rebuild:`, e);
        return false;
      }
    }
    // Backstop for an openFile that resolves without reaching the mount: the
    // frame's own rebuild signal.
    const timeout = new Promise<"timeout">((resolve) =>
      setTimeout(() => resolve("timeout"), REBUILD_SETTLE_MS),
    );
    for (const { win } of targets) {
      const outcome = await Promise.race([instanceWindowRebuilt(win), timeout]);
      if (outcome === "timeout") {
        console.error(`[hmr] ${id}: window was not rebuilt within ${REBUILD_SETTLE_MS}ms`);
        return false;
      }
    }
    // The editors' show() raises and restores each window. Put back what the
    // user had: the window that was active before the edit is active after
    // it (with several documents open, the last openFile would otherwise
    // win), and a minimized document stays minimized. Each step waits out the
    // previous animation — the window actions refuse to act on an animating
    // frame, and a minimize whose frame state moves underneath it (the
    // activation change) abandons itself.
    const restoreMinimized = targets.filter((t) => t.minimized);
    const restoreActive = activeBefore?.isConnected() ? activeBefore : null;
    const settle = () => new Promise<void>((resolve) => setTimeout(resolve, SHOW_HIDE_MS + 20));
    if (restoreActive) {
      await settle();
      showWindowGroup(restoreActive);
    }
    if (restoreMinimized.length > 0) {
      await settle();
      for (const t of restoreMinimized) minimizeWindow(t.win);
    }
    notifyProcessesChanged();
    return true;
  }

  if (windows.length > 1 || windows.some((win) => win.instanceKey() != null)) return false;

  const previousSeam = developmentSeamOf(previous);
  let probed: AppInstance | null = null;
  if (previousSeam && windows.length === 1 && previousSeam.owns(windows[0])) {
    probed = nextModule.create();
    const nextSeam = developmentSeamOf(probed);
    if (nextSeam) {
      // Tray-resident apps: the old hooks.onQuit usually removes the tray
      // icon and the new hooks.onShow puts it back (Tasks, Wire, Egg,
      // Butler all `ensureTray` on show). If the rebuilt instance did NOT
      // restore it, the icon would be gone until the next launch — so fall
      // through to the full relaunch below, which rebuilds it.
      const trayBefore = rec.tray.size;
      previousSeam.release(windows[0]);
      rec.module = nextModule;
      rec.instance = probed;
      await nextSeam.adopt(windows[0]);
      if (rec.tray.size >= trayBefore) {
        notifyProcessesChanged();
        return true;
      }
      console.info(`[hmr] ${id}: tray icon not restored by the rebuilt instance; relaunching`);
      probed = null; // already running; teardownApp below quits it properly
    }
  }

  const wasVisible = windows.some((win) => !win.frameState().minimized);
  const frameRect = windows[0]?.frame() ?? null;
  const hadAppFootprint = windows.length > 0 || rec.tray.size > 0;
  const wasVisualActive = VISUAL_KINDS.has(entry.kind) && Boolean(rec.instance.isActive?.());

  teardownApp(id);
  if (!hadAppFootprint && !wasVisualActive) return true;

  // Window disconnect observers run after remove(). Let the old generation's
  // unregister/maybeQuit callbacks drain while no record exists; otherwise
  // one of those callbacks can mistake the new generation's just-created
  // record for the dead one and sweep the replacement window.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));

  const nextRecord = ensureRecord(id);
  nextRecord.module = nextModule;
  // A probe above already ran the factory once; reuse that instance rather
  // than paying create-time work (listeners, closure state) a second time.
  if (probed) nextRecord.instance = probed;
  const nextInstance = await loadApp(id);

  if (wasVisualActive) {
    await nextInstance.start?.();
  } else if (entry.kind === "app" && hadAppFootprint) {
    await nextInstance.show?.();
    // The relaunched window would otherwise land on the next cascade slot.
    const reopened = appWindows(id);
    if (frameRect && reopened.length === 1) reopened[0].setGeometry(frameRect);
    if (!wasVisible) nextInstance.hide?.();
  }
  return true;
}

// Cooperative stop for a visual. Visuals have no onQuit() hook and
// own no DOM/tray footprint, so the quit/maybeQuit flow doesn't
// fit. Used by launchApp's toggle and the mutual-exclusion sweep when
// another visual takes over the grid canvas. Also clears any resources
// the visual registered through proc.* so an uncooperative stop() can't
// leak.
function unloadVisual(id: string) {
  const rec = processes.get(id);
  if (!rec) return;
  try {
    if (rec.instance?.isActive?.()) rec.instance.stop?.();
  } catch (e) {
    console.error("[registry] stop threw:", id, e);
  }
  for (const cancel of rec.frames) {
    try {
      cancel();
    } catch {}
  }
  for (const tid of rec.intervals) {
    try {
      clearInterval(tid);
    } catch {}
  }
  for (const tid of rec.timeouts) {
    try {
      clearTimeout(tid);
    } catch {}
  }
  for (const fn of rec.teardowns) {
    try {
      fn();
    } catch {}
  }
  rec.instance = null;
  processes.delete(id);
  notifyProcessesChanged();
}

// Auto-quit on last-window-closed. The bus signal fires after the close
// fade completes. A destroyed window (× / destroyWindowGroup) is already
// detached by now — drop its registry ref so a kept-alive app (one with a
// tray icon) doesn't accumulate dead window references across close/reopen
// cycles. Hidden windows (minimize, or a tray app's onClose) stay
// connected and remain registered for re-show. Defer maybeQuit one tick so
// every cluster member is settled before it re-checks.
busOn<WindowHandle>(TOPIC_WINDOW_CLOSED, (win) => {
  const id = win.app();
  if (!id) return;
  if (!win.isConnected()) unregisterWindow(id, win);
  setTimeout(() => maybeQuit(id), 0);
});

// ── Process + service listings ───────────────────────────────────────

// Rows for the Monitor app's Processes tab. Sorted by label.
export function listRunningProcesses() {
  const out = [];
  for (const [id, rec] of processes) {
    if (!rec.isAlive()) continue;
    const entry = rec.entry;
    out.push({
      id,
      label: entry?.label || id,
      icon: entry?.icon || null,
      kind: entry?.kind || "app",
      isVisual: VISUAL_KINDS.has(entry?.kind ?? ""),
      windowCount: [...rec.windows].filter((w) => w.isConnected() && !frameStateFor(w).closed)
        .length,
      hasTray: rec.tray.size > 0,
    });
  }
  out.sort((a, b) => a.label.localeCompare(b.label));
  return out;
}

// ── Services ─────────────────────────────────────────────────────────
// Background subsystems with no window or tray (e.g. the net-fs lobby).
// The Monitor surfaces them in a distinct section. Each spec is
// { label, isActive(), quit() }. Listeners subscribe to
// TOPIC_SERVICES_CHANGED for live updates without polling.

const services = new Map();

export function registerService(
  id: string,
  spec: {
    label?: string;
    isActive: () => boolean;
    quit?: (() => boolean) | (() => void) | (() => Promise<unknown>);
  },
) {
  if (!id || typeof spec?.isActive !== "function") return;
  services.set(id, spec);
  notifyServicesChanged();
}

export function listActiveServices() {
  const out = [];
  for (const [id, spec] of services) {
    try {
      if (!spec.isActive()) continue;
    } catch (e) {
      console.warn("[registry] service isActive threw:", id, e);
      continue;
    }
    out.push({ id, label: spec.label || id, quit: spec.quit });
  }
  out.sort((a, b) => a.label.localeCompare(b.label));
  return out;
}

export function notifyServicesChanged() {
  busEmit(TOPIC_SERVICES_CHANGED);
}

// Public alias — file-opener.js shares this cache so opening a file via
// a creator/type lookup uses the same module instance as launching the
// app from the Start menu.
export const loadAppModule = loadApp;

// Focus-or-launch — show the app's window (or activate a visual) and
// never hide/stop it as a side-effect. Used by entrypoints whose
// semantics are "open this app", not "toggle": Start menu, Run dialog,
// Quick Launch, file-opener (double-click), taskbar right-click "Open".
// Tray icons use `toggleAppVisibility` instead (clicking a tray icon
// for an open app should hide it, since the tray entry persists).
export async function openApp(id: string, ...args: unknown[]) {
  const entry = APPS[id];
  if (!entry) throw new Error("Unknown app: " + id);
  const mod = await loadApp(id);
  if (entry.kind === "app") {
    mod.show?.(...args);
    return;
  }
  if (VISUAL_KINDS.has(entry.kind)) {
    // Already active → no-op (Start-menu "Wallpaper > X" shouldn't
    // turn off the wallpaper).
    if (mod.isActive?.()) return;
    for (const [otherId, otherEntry] of Object.entries(APPS)) {
      if (!VISUAL_KINDS.has(otherEntry.kind)) continue;
      if (otherId === id) continue;
      if (!isLoaded(otherId)) continue;
      unloadVisual(otherId);
    }
    mod.start?.(...args);
  }
}

// Toggle visibility: show ↔ hide for app windows; start ↔ stop for
// visuals (with mutual exclusion across game / wallpaper / saver).
// Args forwarded to mod.start() / mod.show(). Use for tray icon
// onClick — launchers (Start menu, Run dialog, file open, Quick
// Launch) must call openApp instead so they never accidentally close
// an already-running app.
export async function toggleAppVisibility(id: string, ...args: unknown[]) {
  const entry = APPS[id];
  if (!entry) throw new Error("Unknown app: " + id);
  const mod = await loadApp(id);
  if (entry.kind === "app") {
    if (mod.isVisible?.()) mod.hide?.();
    else mod.show?.(...args);
    return;
  }
  if (VISUAL_KINDS.has(entry.kind)) {
    if (mod.isActive?.()) {
      unloadVisual(id);
      return;
    }
    // Mutual exclusion: stop any visual that's already loaded + active.
    // Only check apps we've already loaded — unloaded ones can't be active.
    for (const [otherId, otherEntry] of Object.entries(APPS)) {
      if (!VISUAL_KINDS.has(otherEntry.kind)) continue;
      if (otherId === id) continue;
      if (!isLoaded(otherId)) continue;
      unloadVisual(otherId);
    }
    mod.start?.(...args);
    return;
  }
}

// Synchronous "is this app active right now" — used by menus to render
// checkmarks. False for any app whose instance hasn't been created yet.
export function isAppActive(id: string) {
  const inst = processes.get(id)?.instance;
  if (!inst) return false;
  const entry = APPS[id];
  if (entry?.kind === "app") return !!inst.isVisible?.();
  if (VISUAL_KINDS.has(entry?.kind ?? "")) return !!inst.isActive?.();
  return false;
}

// Non-toggling start. Stops any currently-running visual (mutual
// exclusion) before starting the requested one. Idempotent: if the
// target is already running, this is a no-op.
export async function startApp(id: string, ...args: unknown[]) {
  const entry = APPS[id];
  if (!entry) throw new Error("Unknown app: " + id);
  if (!VISUAL_KINDS.has(entry.kind)) {
    throw new Error("startApp only valid for visual kinds (game/wallpaper/saver): " + id);
  }
  const mod = await loadApp(id);
  if (mod.isActive?.()) return mod;
  for (const [otherId, otherEntry] of Object.entries(APPS)) {
    if (!VISUAL_KINDS.has(otherEntry.kind)) continue;
    if (otherId === id) continue;
    if (!isLoaded(otherId)) continue;
    unloadVisual(otherId);
  }
  mod.start?.(...args);
  return mod;
}

// Non-toggling stop. No-op if the app isn't loaded or isn't active.
export function stopApp(id: string) {
  const entry = APPS[id];
  if (!entry) return;
  if (!isLoaded(id)) return;
  if (VISUAL_KINDS.has(entry.kind)) unloadVisual(id);
}

// id of the currently-active visual (game/wallpaper/saver), or null.
// Used by the screensaver orchestrator to honour the "saver replaces
// wallpaper / game" rule.
export function currentVisualId() {
  for (const [id, entry] of Object.entries(APPS)) {
    if (!VISUAL_KINDS.has(entry.kind)) continue;
    const inst = processes.get(id)?.instance;
    if (inst && inst.isActive?.()) return id;
  }
  return null;
}

// True when a `kind: 'game'` toy is the active full-screen visual. Used
// by the desktop's arrow-key icon nav to step aside — while Snake is
// running, arrows steer the snake, not the icon selection.
export function isGameActive() {
  const id = currentVisualId();
  return id != null && APPS[id].kind === "game";
}

// All ids eligible for the screensaver pool — only `kind: 'saver'`.
// Games and wallpapers stay out of the saver rotation, but the visual
// mutual exclusion in launchApp/startApp/currentVisualId still spans
// all three because they share the grid canvas.
export function eligibleSaverIds() {
  return Object.entries(APPS)
    .filter(([, entry]) => entry.kind === "saver")
    .map(([id]) => id);
}

// ── VFS / launcher helpers ────────────────────────────────────────────

// All apps of a given kind, in declared order. Each result is
// `{ id, label, kind, category, icon }`. Used by the VFS listing mounts
// to populate /Apps, /Apps/Games, /System/Toys,
// /System/Savers.
//
// `category` defaults to `kind` but can be overridden per entry to place
// a windowed app elsewhere (e.g. Solitaire is kind:'app' for launch
// semantics but category:'game-beta' so it sits in /Apps/Games/Beta).
export function appsByKind(kind: string) {
  const out = [];
  for (const [id, entry] of Object.entries(APPS)) {
    if (entry.kind !== kind) continue;
    out.push({
      id,
      label: entry.label,
      kind: entry.kind,
      category: entry.category || entry.kind,
      icon: entry.icon,
    });
  }
  return out;
}

// All apps with a given listing-category. The /Apps and
// /Apps/Games mounts use this so entries can opt into the Games
// folder without changing their launch kind.
export function appsByCategory(category: string) {
  const out = [];
  for (const [id, entry] of Object.entries(APPS)) {
    const cat = entry.category || entry.kind;
    if (cat !== category) continue;
    out.push({
      id,
      label: entry.label,
      kind: entry.kind,
      category: cat,
      icon: entry.icon,
      formerLabels: entry.formerLabels,
    });
  }
  return out;
}

// Disc packages (issue #288) an app declares via its `packages` manifest
// field, normalized to { id, optional }. A bare string is a required
// component; { id, optional:true } is a selectable optional one. Returns
// [] for apps that declare none.
/**
 * @param {string} appId
 * @returns {{ id: string, optional: boolean }[]}
 */
export function appPackages(appId: string): { id: string; optional: boolean }[] {
  const list = APPS[appId]?.packages;
  if (!Array.isArray(list)) return [];
  return list.map((p) =>
    typeof p === "string" ? { id: p, optional: false } : { id: p.id, optional: !!p.optional },
  );
}

// Reverse lookup: which app declares `pkgId` in its manifest, or null if
// no app claims it (e.g. the standalone 'sample' test package). Used by
// the Add/Remove control panel to label each disc with its owning app.
/** @param {string} pkgId @returns {string | null} */
export function ownerOfPackage(pkgId: string): string | null {
  for (const [id, entry] of Object.entries(APPS)) {
    if (!Array.isArray(entry.packages)) continue;
    for (const p of entry.packages) {
      if ((typeof p === "string" ? p : p.id) === pkgId) return id;
    }
  }
  return null;
}

// Canonical VFS .app path for a registry id (e.g. 'notes' →
// '/Apps/Accessories/Notes.app'). Mirrors the mapping appEntry in
// vfs/entries.js uses to populate /Apps. Returns null for shells like
// Filer that don't surface under /Apps at all.
const CATEGORY_PATHS: Record<string, string> = {
  app: "/Apps/",
  accessories: "/Apps/Accessories/",
  reference: "/Apps/Reference/",
  personal: "/Apps/Personal/",
  system: "/Apps/System/",
  game: "/Apps/Games/",
  "game-beta": "/Apps/Games/Beta/",
  legacy: "/Apps/Legacy/",
  internet: "/Apps/Internet/",
  media: "/Apps/Media/",
  studio: "/Apps/Studio/",
  desk: "/Apps/Desk/",
  setting: "/System/Settings/",
};
export function appPath(id: string) {
  const entry = APPS[id];
  if (!entry) return null;
  const cat = entry.category || entry.kind;
  const base = CATEGORY_PATHS[cat];
  if (!base) return null; // 'shell' (Filer/PC), wallpaper, saver — not under /Apps
  return base + entry.label + ".app";
}

// Flat list of every `creates` entry across the registry, paired with
// the owning app id so the create-flow can stamp a creator tag onto
// the new record. Used by the desktop "New" submenu (and Filer's
// folder-empty-area menu, eventually) to populate items dynamically —
// no per-call-site hard-coding of "Folder / Note".
//
// Result shape: [{ appId, label, type, defaultName, defaultRecord,
//                  create? (optional async override), icon? }, ...]
export function creatableFiles(): CreatableFile[] {
  const out: CreatableFile[] = [];
  for (const [appId, app] of Object.entries(APPS)) {
    if (!Array.isArray(app.creates)) continue;
    for (const spec of app.creates) {
      out.push({ appId, icon: app.fileIcon || app.icon || null, ...spec });
    }
  }
  return out;
}

// File glyph for a VFS entry type, derived from the registry:
//   - If the owning app declares `fileIcon`, use it as-is (single
//     standalone glyph). Used when the file's appearance shouldn't
//     reference the launcher icon at all (folders, pages).
//   - Otherwise, compose a generic file-shape with the owning app's
//     launcher `icon` overlaid in the corner — classic Mac "doc with
//     creator badge" look.
//   - Returns a string (single class) or { base, overlay } (composed).
//     Renderers handle both shapes.
//
// Two distinct icons per app:
//   icon      — launcher glyph (Start menu, desktop alias).
//   fileIcon  — explicit file glyph (no composition). Set when the
//               composed look would be redundant or wrong.
export function iconForType(type: string | null | undefined) {
  if (!type) return null;
  for (const app of Object.values(APPS)) {
    if (!Array.isArray(app.opens) || !app.opens.includes(type)) continue;
    if (app.fileIcon) return app.fileIcon;
    if (app.icon) return { base: "px-file-text", overlay: app.icon };
    return null;
  }
  return null;
}
