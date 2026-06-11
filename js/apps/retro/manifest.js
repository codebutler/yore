// ROM extensions per system. The system key doubles as the EmulatorJS
// `EJS_core` value (it resolves system → core internally: nes→fceumm,
// snes→snes9x, gb→gambatte, gba→mgba). Leaf data — file-opener.js
// imports ROM_EXTS for default double-click routing, like Archiver's
// ARCHIVE_EXTS.
export const SYSTEMS = {
  nes: { label: "Nintendo (NES)", core: "fceumm", exts: ["nes", "fds", "unf", "unif"] },
  snes: { label: "Super Nintendo", core: "snes9x", exts: ["sfc", "smc"] },
  gb: { label: "Game Boy / Color", core: "gambatte", exts: ["gb", "gbc", "dmg"] },
  gba: { label: "Game Boy Advance", core: "mgba", exts: ["gba"] },
};

export const ROM_EXTS = Object.values(SYSTEMS).flatMap((s) => s.exts);

// The system a ROM filename belongs to, by extension. Null if unknown.
export function systemForFilename(name) {
  const lower = String(name || "").toLowerCase();
  for (const [id, sys] of Object.entries(SYSTEMS)) {
    if (sys.exts.some((e) => lower.endsWith("." + e))) return id;
  }
  return null;
}

export const manifest = {
  label: "Retro",
  kind: "app",
  category: "game",
  icon: "px-gamepad",
  description:
    "Multi-system retro console emulator — NES, SNES, Game Boy/Color, Game Boy Advance ROMs.",
  keywords: [
    "emulator",
    "console",
    "nes",
    "snes",
    "gameboy",
    "gba",
    "rom",
    "libretro",
    "retroarch",
    "games",
  ],
  secondaryOpens: [{ type: "file", ext: ROM_EXTS }],
  module: () => import("./index.js"),
};
