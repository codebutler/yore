// The shell's app table — every app that ships with Yore, keyed by id.
// Boot hands it to the registry with `installAppTable()`; the registry
// (sdk/system/apps.ts) is the service and imports nothing from js/apps/.
// Adding or removing an app means touching its manifest and this table.
//
// Target path after the tree reorganization: shell/app-table.ts
// (docs/superpowers/plans/2026-09-24-ts-tree-reorg.md § 4.1, seams 1 and 10).
//
// Manifests are tiny pure-data modules (no app code), so importing them at
// boot stays cheap; each app's code loads lazily through its manifest's
// `module: () => import(...)` thunk. Tests that need the manifest data
// import APP_TABLE directly.
//
// Key order is meaningful: the registry keeps it, and first-match lookups
// (file-opener's type → app) walk it in this order.

import { registerApps, registerAppProvider, type AppManifest } from "../sdk/system/apps.ts";
import { manifest as surfManifest } from "../js/apps/surf/manifest.ts";
import { manifest as spinManifest } from "../js/apps/spin/manifest.ts";
import { manifest as buzzManifest } from "../js/apps/buzz/manifest.ts";
import { manifest as butlerManifest } from "../js/apps/butler/manifest.ts";
import { manifest as wireManifest } from "../js/apps/wire/manifest.ts";
import { manifest as chirpManifest } from "../js/apps/chirp/manifest.ts";
import { manifest as beaconManifest } from "../js/apps/beacon/manifest.ts";
import { manifest as ampManifest } from "../js/apps/amp/manifest.ts";
import { manifest as camManifest } from "../js/apps/cam/manifest.ts";
import { manifest as grooveManifest } from "../js/apps/groove/manifest.ts";
import { manifest as flickManifest } from "../js/apps/flick/manifest.ts";
import { manifest as viewerManifest } from "../js/apps/viewer/manifest.ts";
import { manifest as calcManifest } from "../js/apps/calc/manifest.ts";
import { manifest as installerManifest } from "../js/apps/installer/manifest.ts";
import { manifest as atlasManifest } from "../js/apps/atlas/manifest.ts";
import { manifest as omniaManifest } from "../js/apps/omnia/manifest.ts";
import { manifest as stickiesManifest } from "../js/apps/stickies/manifest.ts";
import { manifest as textManifest } from "../js/apps/text/manifest.ts";
import { manifest as scribeManifest } from "../js/apps/scribe/manifest.ts";
import { manifest as pageManifest } from "../js/apps/page/manifest.ts";
import { manifest as sheetManifest } from "../js/apps/sheet/manifest.ts";
import { manifest as slideManifest } from "../js/apps/slide/manifest.ts";
import { manifest as mailManifest } from "../js/apps/mail/manifest.ts";
import { manifest as solitaireManifest } from "../js/apps/solitaire/manifest.ts";
import { manifest as heartsManifest } from "../js/apps/hearts/manifest.ts";
import { manifest as brushManifest } from "../js/apps/brush/manifest.ts";
import { manifest as burstManifest } from "../js/apps/burst/manifest.ts";
import { manifest as wrenchManifest } from "../js/apps/wrench/manifest.ts";
import { manifest as clockManifest } from "../js/apps/clock/manifest.ts";
import { manifest as calendarManifest } from "../js/apps/calendar/manifest.ts";
import { manifest as tasksManifest } from "../js/apps/tasks/manifest.ts";
import { manifest as usageManifest } from "../js/apps/usage/manifest.ts";
import { manifest as cardsManifest } from "../js/apps/cards/manifest.ts";
import { manifest as internalsManifest } from "../js/apps/internals/manifest.ts";
import { manifest as terminalManifest } from "../js/apps/terminal/manifest.ts";
import { manifest as linuxManifest } from "../js/apps/linux/manifest.ts";
import { manifest as glyphsManifest } from "../js/apps/glyphs/manifest.ts";
import { manifest as settingsScreensaverManifest } from "../js/apps/settings-screensaver/manifest.ts";
import { manifest as settingsPackagesManifest } from "../js/apps/settings-packages/manifest.ts";
import { manifest as settingsSecurityManifest } from "../js/apps/settings-security/manifest.ts";
import { manifest as settingsNetworkManifest } from "../js/apps/settings-network/manifest.ts";
import { manifest as settingsSpeechManifest } from "../js/apps/settings-speech/manifest.ts";
import { manifest as settingsDisplayManifest } from "../js/apps/settings-display/manifest.ts";
import { manifest as settingsYoreNetManifest } from "../js/apps/settings-yorenet/manifest.ts";
import { manifest as settingsSyncManifest } from "../js/apps/settings-sync/manifest.ts";
import { manifest as filerManifest } from "../js/apps/filer/manifest.ts";
import { manifest as archiverManifest } from "../js/apps/archiver/manifest.ts";
import { manifest as eggManifest } from "../js/apps/egg/manifest.ts";
import { manifest as reversiManifest } from "../js/apps/reversi/manifest.ts";
import { manifest as retroManifest } from "../js/apps/retro/manifest.ts";
import { manifest as tamaManifest } from "../js/apps/tama/manifest.ts";
import { manifest as pinballManifest } from "../js/apps/pinball/manifest.ts";
import { manifest as gliderManifest } from "../js/apps/glider/manifest.ts";
import { manifest as chopperManifest } from "../js/apps/chopper/manifest.ts";
import { manifest as classicubeManifest } from "../js/apps/classicube/manifest.ts";
import { manifest as doomManifest } from "../js/apps/doom/manifest.ts";
import { manifest as wineManifest } from "../js/apps/wine/manifest.ts";
import { manifest as executorManifest } from "../js/apps/executor/manifest.ts";
import { manifest as dosboxManifest } from "../js/apps/dosbox/manifest.ts";
import { manifest as flashManifest } from "../js/apps/flash/manifest.ts";
import { manifest as scummvmManifest } from "../js/apps/scummvm/manifest.ts";
import { manifest as tic80Manifest } from "../js/apps/tic80/manifest.ts";
import { manifest as tuxracerManifest } from "../js/apps/tuxracer/manifest.ts";
import { manifest as wasm4Manifest } from "../js/apps/wasm4/manifest.ts";
import { manifest as machinesManifest } from "../js/apps/machines/manifest.ts";
import { manifest as helpManifest } from "../js/apps/help/manifest.ts";
import { manifest as tipsManifest } from "../js/apps/tips/manifest.ts";

// ── Games (wallpaper twin + windowed twin live in the same dir) ──────
import {
  wallpaperManifest as snakeManifest,
  appManifest as snakeAppManifest,
} from "../js/apps/snake/manifest.ts";
import {
  wallpaperManifest as arkanoidManifest,
  appManifest as arkanoidAppManifest,
} from "../js/apps/arkanoid/manifest.ts";
import {
  wallpaperManifest as chompManifest,
  appManifest as chompAppManifest,
} from "../js/apps/chomp/manifest.ts";
import {
  wallpaperManifest as invadersManifest,
  appManifest as invadersAppManifest,
} from "../js/apps/invaders/manifest.ts";
import {
  wallpaperManifest as minesManifest,
  appManifest as minesAppManifest,
} from "../js/apps/mines/manifest.ts";
import {
  wallpaperManifest as wallsManifest,
  appManifest as wallsAppManifest,
} from "../js/apps/walls/manifest.ts";
import { appManifest as tetrisAppManifest } from "../js/apps/tetris/manifest.ts";
import { appManifest as asteroidsAppManifest } from "../js/apps/asteroids/manifest.ts";
import { manifest as teapotManifest } from "../js/apps/teapot/manifest.ts";

// ── Wallpapers (ambient full-screen visual) ──────────────────────────
import { manifest as matrixManifest } from "../js/apps/matrix/manifest.ts";
import { manifest as hudGridManifest } from "../js/apps/hud-grid/manifest.ts";
import { manifest as conwayManifest } from "../js/apps/conway/manifest.ts";
import { manifest as snowManifest } from "../js/apps/snow/manifest.ts";
import { manifest as sonarManifest } from "../js/apps/sonar/manifest.ts";
import { manifest as mandelbrotManifest } from "../js/apps/mandelbrot/manifest.ts";
import { manifest as turingManifest } from "../js/apps/turing/manifest.ts";
import { manifest as crosshairManifest } from "../js/apps/crosshair/manifest.ts";

// ── Savers (screensaver pool) ────────────────────────────────────────
import { manifest as bouncingLogoManifest } from "../js/apps/bouncing-logo/manifest.ts";
import { manifest as starfieldManifest } from "../js/apps/starfield/manifest.ts";
import { manifest as pipesManifest } from "../js/apps/pipes/manifest.ts";
import { manifest as flyingToastersManifest } from "../js/apps/flying-toasters/manifest.ts";

export const APP_TABLE: Readonly<Record<string, AppManifest>> = {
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

/** Registers the shipped apps and the runtime app providers (Wren
 *  droplets and made apps, which live in /Home/Library/Scripts/Droplets).
 *  Called once, first thing in boot. */
export function installAppTable(): void {
  registerApps(APP_TABLE);
  registerAppProvider(() =>
    import("../sdk/wren/droplets.ts").then(({ restoreDroplets }) => restoreDroplets()),
  );
}
