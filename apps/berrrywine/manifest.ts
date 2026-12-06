import { CREDITS } from "../../sdk/system/apps/credits.ts";

// Berrrywine — runs Windows 98 (Win32 PE) executables via the vendored
// berrry-wine interpreter (vendor/berrry-wine/, MIT). One app: a catalog
// window that browses ~110 programs (games, accessories, screensavers,
// DirectX samples) and downloads+runs them, plus an "Open…" for a local .exe,
// plus the default opener for .exe/.scr/.hlp. openFile sniffs the PE header and
// hands DOS-only MZ programs to DOSBox (which keeps .com/.bat), so
// double-clicking any exe does the right thing; `.hlp` boots the vendored
// Microsoft winhlp32.exe under berrry-wine. Guest windows render with their
// own Win98 frames (native/CSD) by default.
export const manifest = {
  label: "Berrrywine",
  kind: "app",
  category: "legacy",
  icon: "px-wine",
  description:
    "Runs Windows 98 programs (.exe) and classic WinHelp files (.hlp) — browse & download classic demos or open your own; an x86 PE interpreter in WebAssembly (berrry-wine).",
  credits: [CREDITS.berrryWine, CREDITS.wineFonts, CREDITS.webaudioTinysynth],
  keywords: [
    "windows",
    "win98",
    "exe",
    "hlp",
    "winhelp",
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
  openExts: ["exe", "scr", "hlp"],
  help: "apps/berrrywine/help.md",
  module: () => import("./index.ts"),
};
