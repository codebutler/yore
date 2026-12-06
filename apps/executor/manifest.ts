import { CREDITS } from "../../sdk/system/apps/credits.ts";

// Executor — classic Mac OS (System 6/7-era) API reimplementation running
// 68k Mac apps with NO Apple ROM or system software, via the vendored
// Executor 2000 wasm build (vendor/executor/). The Wine of classic Mac OS:
// Yore's third "runs another OS's programs" app, next to Wine (Win98) and
// DOSBox (DOS). Full-machine 68k emulation lives in Machines (Mini vMac) —
// this one reimplements the Toolbox instead and needs no ROM.
export const manifest = {
  label: "Executor",
  kind: "app",
  category: "legacy",
  icon: "px-apple-finder",
  description:
    "Runs classic 68k Mac OS programs without a ROM — Executor 2000, the Wine of classic Mac OS, in WebAssembly.",
  credits: [CREDITS.executor, CREDITS.executorApps],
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
  help: "apps/executor/help.md",
  // "Open With ▸" candidates: classic Mac software containers and disk
  // images. Default routing comes from the classic-mac VFS plugin's
  // detection (openWith) / folded records' creator — this list only
  // surfaces Executor in the submenu for manual picks.
  secondaryOpens: [{ ext: ["bin", "sit", "hqx", "img", "dsk", "hfv"] }],
  module: () => import("./index.ts"),
};
