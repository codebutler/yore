// The first scriptc slice ships one real Wrench app. Calc is a .wap, not a
// native TypeScript manifest: keep its read-only installed-file path intact.
import type { AppManifest } from "../sdk/system/apps.ts";
import type { BundledWap } from "../sdk/system/apps/internal/app-volumes.ts";
import { parseProject } from "../sdk/wren/runtime/project-read.ts";
import { wapPresentation } from "./wap-presentation.ts";

export const NATIVE_APP_TABLE: Readonly<Record<string, AppManifest>> = {};
export const NATIVE_BUNDLED_WAPS: readonly BundledWap[] = [
  {
    path: "/Apps/Accessories/Calc.wap",
    url: new URL("../apps/calc/calc.wap", import.meta.url).href,
    icon: "px-calculator",
    present: (body) => wapPresentation(parseProject(body), "px-calculator"),
  },
];

/** Full-desktop manifests deliberately outside this measured first slice. */
export const NATIVE_EXCLUDED: Readonly<Record<string, string>> = {
  surf: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  spin: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  buzz: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  butler: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  wire: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  amp: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  cam: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  groove: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  viewer: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  installer: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  help: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  tips: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  atlas: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  omnia: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  stickies: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  text: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  scribe: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  page: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  sheet: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  slide: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  brush: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  burst: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  wrench: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  internals: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  terminal: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  linux: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  glyphs: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  "react-todo": "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  "settings-screensaver":
    "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  "settings-packages": "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  "settings-security": "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  "settings-network": "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  "settings-speech": "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  "settings-display": "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  "settings-yorenet": "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  "settings-sync": "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  filer: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  retro: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  classicube: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  doom: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  berrrywine: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  executor: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  champagne: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  dosbox: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  pumpkin: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  flash: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  scummvm: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  tic80: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  tuxracer: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  wasm4: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  machines: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  matrix: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  "hud-grid": "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  conway: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  snow: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  sonar: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  mandelbrot: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  turing: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  crosshair: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  "bouncing-logo": "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  starfield: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  pipes: "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
  "flying-toasters": "outside the desktop/Calc slice (#2266); v1 admission is a later milestone",
};
