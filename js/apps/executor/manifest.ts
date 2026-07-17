// Executor — classic Mac OS (System 6/7-era) API reimplementation running
// 68k Mac apps with NO Apple ROM or system software, via the vendored
// Executor 2000 wasm build (vendor/executor/). The Wine of classic Mac OS:
// pc's third "runs another OS's programs" app, next to Wine (Win98) and
// DOSBox (DOS). Full-machine 68k emulation lives in Machines (Mini vMac) —
// this one reimplements the Toolbox instead and needs no ROM.
export const manifest = {
  label: "Executor",
  kind: "app",
  category: "legacy",
  icon: "px-apple",
  description:
    "Runs classic 68k Mac OS programs without a ROM — Executor 2000, the Wine of classic Mac OS, in WebAssembly.",
  keywords: [
    "mac",
    "macintosh",
    "classic",
    "68k",
    "system 7",
    "executor",
    "ardi",
    "toolbox",
    "quickdraw",
    "emulator",
    "apple",
  ],
  help: "js/apps/executor/help.md",
  // "Open With ▸" candidates: classic Mac software containers and disk
  // images. Default routing comes from the classic-mac VFS plugin's
  // detection (openWith) / folded records' creator — this list only
  // surfaces Executor in the submenu for manual picks.
  secondaryOpens: [{ ext: ["bin", "sit", "hqx", "img", "dsk", "hfv"] }],
  // Start-menu flyout (retired the app-wide tray icon — per-instance Executor
  // gives every Mac app its own taskbar entry): open the Browser, the
  // Compatibility DB, and the window-mode toggle.
  subItems: () => import("./index.ts").then((m) => m.executorStartMenuItems()),
  module: () => import("./index.ts"),
};
