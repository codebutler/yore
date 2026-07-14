// Wine Demos — a catalog browser for the wine-assembly demo programs
// (Notepad, Solitaire, SkiFree, Pinball, screensavers, DirectX samples, …).
// Downloads each program's exe + DLLs + data files from the upstream demo
// site (proxied through the pc preview Worker for CORS/CORP under COEP) into
// /Home/Programs/Wine Demos/, then launches it via the Wine app's openExe
// intent. Catalog is generated: scripts/build-wine-demos-catalog.mjs.
export const manifest = {
  label: "Wine Demos",
  kind: "app",
  category: "game",
  icon: "px-wine",
  description:
    "Download and run classic Windows 98 demo programs (games, accessories, screensavers) in Wine.",
  keywords: ["windows", "win98", "demos", "games", "solitaire", "skifree", "pinball", "wine"],
  help: "js/apps/wine-demos/help.md",
  module: () => import("./index.ts"),
};
