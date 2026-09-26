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
//                          See sdk/system/urls.js for dispatcher + parsing.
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
//                 see sdk/system/files/internal/file-handlers.js. Distinct from `opens`, which
//                 drives the default double-click handler.
//   creates     — list of { label, type, defaultName, defaultRecord }
//                 entries for the desktop "New" submenu.
//   scheme      — string (or array via `schemes`) of URL-scheme names
//                 this app additionally claims (e.g. snake-app claims
//                 'snake' to take the short name from its wallpaper
//                 twin). Every app already implicitly claims its id as
//                 a scheme, so most manifests don't need to declare this.
//                 Resolved by sdk/system/urls.js → mod.openUrl() if the
//                 app exports one, otherwise the dispatcher just
//                 launches the app.
//   fileIcon    — file-glyph override (otherwise composed from icon).
//   help        — relative path to a markdown help page for this app
//                 (e.g. 'apps/calc/help.md'). The Help app lists every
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
//   proxy       — optional yore6 / guest-IPv6 gateway binding: eager
//                 { identity, listen[], dns? } plus a lazy module thunk
//                 exporting handleConnection (and optional listDnsNames).
//                 Discovered by sdk/system/vnet/internal/proxy/; must load without create().

import type { AppManifest } from "./app-registry-types.ts";
import { manifest as surfManifest } from "../../../../apps/surf/manifest.ts";
import { manifest as spinManifest } from "../../../../apps/spin/manifest.ts";
import { manifest as buzzManifest } from "../../../../apps/buzz/manifest.ts";
import { manifest as butlerManifest } from "../../../../apps/butler/manifest.ts";
import { manifest as wireManifest } from "../../../../apps/wire/manifest.ts";
import { manifest as chirpManifest } from "../../../../apps/chirp/manifest.ts";
import { manifest as beaconManifest } from "../../../../apps/beacon/manifest.ts";
import { manifest as ampManifest } from "../../../../apps/amp/manifest.ts";
import { manifest as camManifest } from "../../../../apps/cam/manifest.ts";
import { manifest as grooveManifest } from "../../../../apps/groove/manifest.ts";
import { manifest as flickManifest } from "../../../../apps/flick/manifest.ts";
import { manifest as viewerManifest } from "../../../../apps/viewer/manifest.ts";
import { manifest as calcManifest } from "../../../../apps/calc/manifest.ts";
import { manifest as installerManifest } from "../../../../apps/installer/manifest.ts";
import { manifest as atlasManifest } from "../../../../apps/atlas/manifest.ts";
import { manifest as omniaManifest } from "../../../../apps/omnia/manifest.ts";
import { manifest as stickiesManifest } from "../../../../apps/stickies/manifest.ts";
import { manifest as textManifest } from "../../../../apps/text/manifest.ts";
import { manifest as scribeManifest } from "../../../../apps/scribe/manifest.ts";
import { manifest as pageManifest } from "../../../../apps/page/manifest.ts";
import { manifest as sheetManifest } from "../../../../apps/sheet/manifest.ts";
import { manifest as slideManifest } from "../../../../apps/slide/manifest.ts";
import { manifest as mailManifest } from "../../../../apps/mail/manifest.ts";
import { manifest as solitaireManifest } from "../../../../apps/solitaire/manifest.ts";
import { manifest as heartsManifest } from "../../../../apps/hearts/manifest.ts";
import { manifest as brushManifest } from "../../../../apps/brush/manifest.ts";
import { manifest as burstManifest } from "../../../../apps/burst/manifest.ts";
import { manifest as clockManifest } from "../../../../apps/clock/manifest.ts";
import { manifest as calendarManifest } from "../../../../apps/calendar/manifest.ts";
import { manifest as tasksManifest } from "../../../../apps/tasks/manifest.ts";
import { manifest as usageManifest } from "../../../../apps/usage/manifest.ts";
import { manifest as cardsManifest } from "../../../../apps/cards/manifest.ts";
import { manifest as internalsManifest } from "../../../../apps/internals/manifest.ts";
import { manifest as terminalManifest } from "../../../../apps/terminal/manifest.ts";
import { manifest as linuxManifest } from "../../../../apps/linux/manifest.ts";
import { manifest as glyphsManifest } from "../../../../apps/glyphs/manifest.ts";
import { manifest as settingsScreensaverManifest } from "../../../../apps/settings-screensaver/manifest.ts";
import { manifest as settingsPackagesManifest } from "../../../../apps/settings-packages/manifest.ts";
import { manifest as settingsSecurityManifest } from "../../../../apps/settings-security/manifest.ts";
import { manifest as settingsNetworkManifest } from "../../../../apps/settings-network/manifest.ts";
import { manifest as settingsSpeechManifest } from "../../../../apps/settings-speech/manifest.ts";
import { manifest as settingsDisplayManifest } from "../../../../apps/settings-display/manifest.ts";
import { manifest as settingsYoreNetManifest } from "../../../../apps/settings-yorenet/manifest.ts";
import { manifest as settingsSyncManifest } from "../../../../apps/settings-sync/manifest.ts";
import { manifest as filerManifest } from "../../../../apps/filer/manifest.ts";
import { manifest as archiverManifest } from "../../../../apps/archiver/manifest.ts";
import { manifest as eggManifest } from "../../../../apps/egg/manifest.ts";
import { manifest as reversiManifest } from "../../../../apps/reversi/manifest.ts";
import { manifest as retroManifest } from "../../../../apps/retro/manifest.ts";
import { manifest as tamaManifest } from "../../../../apps/tama/manifest.ts";
import { manifest as pinballManifest } from "../../../../apps/pinball/manifest.ts";
import { manifest as gliderManifest } from "../../../../apps/glider/manifest.ts";
import { manifest as chopperManifest } from "../../../../apps/chopper/manifest.ts";
import { manifest as classicubeManifest } from "../../../../apps/classicube/manifest.ts";
import { manifest as doomManifest } from "../../../../apps/doom/manifest.ts";
import { manifest as wineManifest } from "../../../../apps/wine/manifest.ts";
import { manifest as executorManifest } from "../../../../apps/executor/manifest.ts";
import { manifest as dosboxManifest } from "../../../../apps/dosbox/manifest.ts";
import { manifest as flashManifest } from "../../../../apps/flash/manifest.ts";
import { manifest as scummvmManifest } from "../../../../apps/scummvm/manifest.ts";
import { manifest as tic80Manifest } from "../../../../apps/tic80/manifest.ts";
import { manifest as tuxracerManifest } from "../../../../apps/tuxracer/manifest.ts";
import { manifest as wasm4Manifest } from "../../../../apps/wasm4/manifest.ts";
import { manifest as machinesManifest } from "../../../../apps/machines/manifest.ts";
import { manifest as helpManifest } from "../../../../apps/help/manifest.ts";
import { manifest as tipsManifest } from "../../../../apps/tips/manifest.ts";

// ── Games (wallpaper twin + windowed twin live in the same dir) ──────
import {
  wallpaperManifest as snakeManifest,
  appManifest as snakeAppManifest,
} from "../../../../apps/snake/manifest.ts";
import {
  wallpaperManifest as arkanoidManifest,
  appManifest as arkanoidAppManifest,
} from "../../../../apps/arkanoid/manifest.ts";
import {
  wallpaperManifest as chompManifest,
  appManifest as chompAppManifest,
} from "../../../../apps/chomp/manifest.ts";
import {
  wallpaperManifest as invadersManifest,
  appManifest as invadersAppManifest,
} from "../../../../apps/invaders/manifest.ts";
import {
  wallpaperManifest as minesManifest,
  appManifest as minesAppManifest,
} from "../../../../apps/mines/manifest.ts";
import {
  wallpaperManifest as wallsManifest,
  appManifest as wallsAppManifest,
} from "../../../../apps/walls/manifest.ts";
import { appManifest as tetrisAppManifest } from "../../../../apps/tetris/manifest.ts";
import { appManifest as asteroidsAppManifest } from "../../../../apps/asteroids/manifest.ts";
import { manifest as teapotManifest } from "../../../../apps/teapot/manifest.ts";

// ── Wallpapers (ambient full-screen visual) ──────────────────────────
import { manifest as matrixManifest } from "../../../../apps/matrix/manifest.ts";
import { manifest as conwayManifest } from "../../../../apps/conway/manifest.ts";
import { manifest as snowManifest } from "../../../../apps/snow/manifest.ts";
import { manifest as sonarManifest } from "../../../../apps/sonar/manifest.ts";
import { manifest as mandelbrotManifest } from "../../../../apps/mandelbrot/manifest.ts";
import { manifest as turingManifest } from "../../../../apps/turing/manifest.ts";
import { manifest as crosshairManifest } from "../../../../apps/crosshair/manifest.ts";

// ── Savers (screensaver pool) ────────────────────────────────────────
import { manifest as bouncingLogoManifest } from "../../../../apps/bouncing-logo/manifest.ts";
import { manifest as starfieldManifest } from "../../../../apps/starfield/manifest.ts";
import { manifest as pipesManifest } from "../../../../apps/pipes/manifest.ts";
import { manifest as flyingToastersManifest } from "../../../../apps/flying-toasters/manifest.ts";

export const APPS: Readonly<Record<string, AppManifest>> = Object.freeze({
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
});
