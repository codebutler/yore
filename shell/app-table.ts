// The native app provider's catalog. Editable Wrench apps belong to the
// Wrap provider and are registered from their installed YAML at boot.
// Boot hands it to the registry with `installAppTable()`; the registry
// (sdk/system/apps.ts) is the service and imports nothing from apps/.
// Native apps are listed here; installed Wraps are discovered by their provider.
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

import { registerProvidedApp, type AppManifest } from "../sdk/system/apps.ts";
import { manifest as surfManifest } from "../apps/surf/manifest.ts";
import { manifest as spinManifest } from "../apps/spin/manifest.ts";
import { manifest as buzzManifest } from "../apps/buzz/manifest.ts";
import { manifest as butlerManifest } from "../apps/butler/manifest.ts";
import { manifest as wireManifest } from "../apps/wire/manifest.ts";
import { manifest as chirpManifest } from "../apps/chirp/manifest.ts";
import { manifest as beaconManifest } from "../apps/beacon/manifest.ts";
import { manifest as ampManifest } from "../apps/amp/manifest.ts";
import { manifest as camManifest } from "../apps/cam/manifest.ts";
import { manifest as grooveManifest } from "../apps/groove/manifest.ts";
import { manifest as viewerManifest } from "../apps/viewer/manifest.ts";
import { manifest as installerManifest } from "../apps/installer/manifest.ts";
import { manifest as atlasManifest } from "../apps/atlas/manifest.ts";
import { manifest as omniaManifest } from "../apps/omnia/manifest.ts";
import { manifest as stickiesManifest } from "../apps/stickies/manifest.ts";
import { manifest as textManifest } from "../apps/text/manifest.ts";
import { manifest as scribeManifest } from "../apps/scribe/manifest.ts";
import { manifest as pageManifest } from "../apps/page/manifest.ts";
import { manifest as sheetManifest } from "../apps/sheet/manifest.ts";
import { manifest as slideManifest } from "../apps/slide/manifest.ts";
import { manifest as mailManifest } from "../apps/mail/manifest.ts";
import { manifest as brushManifest } from "../apps/brush/manifest.ts";
import { manifest as burstManifest } from "../apps/burst/manifest.ts";
import { manifest as wrenchManifest } from "../apps/wrench/manifest.ts";
import { manifest as calendarManifest } from "../apps/calendar/manifest.ts";
import { manifest as tasksManifest } from "../apps/tasks/manifest.ts";
import { manifest as usageManifest } from "../apps/usage/manifest.ts";
import { manifest as cardsManifest } from "../apps/cards/manifest.ts";
import { manifest as internalsManifest } from "../apps/internals/manifest.ts";
import { manifest as terminalManifest } from "../apps/terminal/manifest.ts";
import { manifest as linuxManifest } from "../apps/linux/manifest.ts";
import { manifest as glyphsManifest } from "../apps/glyphs/manifest.ts";
import { manifest as settingsScreensaverManifest } from "../apps/settings-screensaver/manifest.ts";
import { manifest as settingsPackagesManifest } from "../apps/settings-packages/manifest.ts";
import { manifest as settingsSecurityManifest } from "../apps/settings-security/manifest.ts";
import { manifest as settingsNetworkManifest } from "../apps/settings-network/manifest.ts";
import { manifest as settingsSpeechManifest } from "../apps/settings-speech/manifest.ts";
import { manifest as settingsDisplayManifest } from "../apps/settings-display/manifest.ts";
import { manifest as settingsYoreNetManifest } from "../apps/settings-yorenet/manifest.ts";
import { manifest as settingsSyncManifest } from "../apps/settings-sync/manifest.ts";
import { manifest as filerManifest } from "../apps/filer/manifest.ts";
import { manifest as archiverManifest } from "../apps/archiver/manifest.ts";
import { manifest as retroManifest } from "../apps/retro/manifest.ts";
import { manifest as classicubeManifest } from "../apps/classicube/manifest.ts";
import { manifest as doomManifest } from "../apps/doom/manifest.ts";
import { manifest as wineManifest } from "../apps/wine/manifest.ts";
import { manifest as executorManifest } from "../apps/executor/manifest.ts";
import { manifest as dosboxManifest } from "../apps/dosbox/manifest.ts";
import { manifest as flashManifest } from "../apps/flash/manifest.ts";
import { manifest as scummvmManifest } from "../apps/scummvm/manifest.ts";
import { manifest as tic80Manifest } from "../apps/tic80/manifest.ts";
import { manifest as tuxracerManifest } from "../apps/tuxracer/manifest.ts";
import { manifest as wasm4Manifest } from "../apps/wasm4/manifest.ts";
import { manifest as machinesManifest } from "../apps/machines/manifest.ts";
import { manifest as helpManifest } from "../apps/help/manifest.ts";
import { manifest as tipsManifest } from "../apps/tips/manifest.ts";

// ── Wallpapers (ambient full-screen visual) ──────────────────────────
import { manifest as matrixManifest } from "../apps/matrix/manifest.ts";
import { manifest as hudGridManifest } from "../apps/hud-grid/manifest.ts";
import { manifest as conwayManifest } from "../apps/conway/manifest.ts";
import { manifest as snowManifest } from "../apps/snow/manifest.ts";
import { manifest as sonarManifest } from "../apps/sonar/manifest.ts";
import { manifest as mandelbrotManifest } from "../apps/mandelbrot/manifest.ts";
import { manifest as turingManifest } from "../apps/turing/manifest.ts";
import { manifest as crosshairManifest } from "../apps/crosshair/manifest.ts";

// ── Savers (screensaver pool) ────────────────────────────────────────
import { manifest as bouncingLogoManifest } from "../apps/bouncing-logo/manifest.ts";
import { manifest as starfieldManifest } from "../apps/starfield/manifest.ts";
import { manifest as pipesManifest } from "../apps/pipes/manifest.ts";
import { manifest as flyingToastersManifest } from "../apps/flying-toasters/manifest.ts";

export const APP_TABLE: Readonly<Record<string, AppManifest>> = Object.freeze({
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
  viewer: viewerManifest,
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
  brush: brushManifest,
  burst: burstManifest,
  wrench: wrenchManifest,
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
  retro: retroManifest,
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
});

/** Native files are virtual VFS entries. Register only entries the filesystem
 * actually exposes, so boot uses the same file-first sequence as Wraps. */
async function registerNativeFiles(): Promise<void> {
  const { list } = await import("../sdk/system/files.ts");
  const seen = new Set<string>();
  async function scan(path: string): Promise<void> {
    for (const entry of await list(path)) {
      if (!entry.path) continue;
      if (entry.type === "folder") {
        await scan(entry.path);
        continue;
      }
      const id = typeof entry.appId === "string" ? entry.appId : null;
      const manifest = entry.appManifest;
      if (
        !id ||
        !APP_TABLE[id] ||
        !manifest ||
        typeof manifest !== "object" ||
        entry.type === "alias" ||
        seen.has(id)
      )
        continue;
      registerProvidedApp(id, manifest as AppManifest);
      seen.add(id);
    }
  }
  await scan("/Apps");
  await scan("/System");
  const missing = Object.keys(APP_TABLE).filter((id) => !seen.has(id));
  if (missing.length) throw new Error(`Native app files missing: ${missing.join(", ")}`);
}

export const NATIVE_APP_PROVIDER = Object.freeze({
  id: "native",
  catalog: APP_TABLE,
  start: registerNativeFiles,
});
