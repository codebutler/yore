// Wine — runs Windows 98 (Win32 PE) executables via the vendored
// wine-assembly interpreter (vendor/wine-assembly/, MIT). One app: a catalog
// window that browses ~60 demo programs (games, accessories, screensavers,
// DirectX samples) and downloads+runs them, plus an "Open…" for a local .exe,
// plus the default opener for .exe/.scr. openFile sniffs the PE header and
// hands DOS-only MZ programs to DOSBox (which keeps .com/.bat), so
// double-clicking any exe does the right thing. Guest windows render with
// their own Win98 frames (native/CSD) by default.
export const manifest = {
  label: "Wine",
  kind: "app",
  category: "legacy",
  icon: "px-wine",
  description:
    "Runs Windows 98 programs (.exe) — browse & download classic demos or open your own; an x86 PE interpreter in WebAssembly (wine-assembly).",
  keywords: [
    "windows",
    "win98",
    "exe",
    "wine",
    "program",
    "pe",
    "emulator",
    "screensaver",
    "demos",
    "games",
    "solitaire",
    "skifree",
    "pinball",
  ],
  openExts: ["exe", "scr"],
  help: "js/apps/wine/help.md",
  // Wine 11 + winepc.drv root FS for the BoxedWine engine (ensurePackageBlob).
  // Add/Remove Programs lists it under Wine; boot installs via the Setup wizard.
  packages: ["boxedwine-fs"],
  module: () => import("./index.ts"),
};
