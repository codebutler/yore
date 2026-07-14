// Wine — runs Windows 98 (Win32 PE) executables via the vendored
// wine-assembly interpreter (vendor/wine-assembly/, MIT). Default opener for
// .exe/.scr: openFile sniffs the PE header and hands DOS-only MZ programs to
// DOSBox (which keeps .com/.bat), so double-clicking any exe does the right
// thing. One window per exe (instanceKey by inode), a Win98 desktop each.
export const manifest = {
  label: "Wine",
  kind: "app",
  category: "tool",
  icon: "px-wine",
  description:
    "Runs Windows 98 programs (.exe) — an x86 PE interpreter in WebAssembly (wine-assembly).",
  keywords: ["windows", "win98", "exe", "wine", "program", "pe", "emulator", "screensaver"],
  openExts: ["exe", "scr"],
  help: "js/apps/wine/help.md",
  module: () => import("./index.ts"),
};
