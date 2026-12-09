import { CREDITS } from "../../sdk/system/apps/credits.ts";

// ROM extensions per system. The system key doubles as the EmulatorJS
// `EJS_core` value (it resolves system → core internally: nes→fceumm,
// snes→snes9x, gb→gambatte, gba→mgba, segaMD/segaMS/segaGG→
// genesis_plus_gx). ROM_EXTS is Retro's `openExts`; where another app
// claims the same extension first (Text's `.md`), the opener sniffs the
// content. Bundled games also carry creator "retro" from their seed.
//
// .bin is deliberately NOT claimed for Genesis — it's far too generic an
// extension to default-route every .bin file to the emulator.
export const SYSTEMS = {
  nes: { label: "Nintendo (NES)", core: "fceumm", exts: ["nes", "fds", "unf", "unif"] },
  snes: { label: "Super Nintendo", core: "snes9x", exts: ["sfc", "smc"] },
  gb: { label: "Game Boy / Color", core: "gambatte", exts: ["gb", "gbc", "dmg"] },
  gba: { label: "Game Boy Advance", core: "mgba", exts: ["gba"] },
  segaMD: { label: "Genesis / Mega Drive", core: "genesis_plus_gx", exts: ["md", "gen", "smd"] },
  segaMS: { label: "Sega Master System", core: "genesis_plus_gx", exts: ["sms"] },
  segaGG: { label: "Sega Game Gear", core: "genesis_plus_gx", exts: ["gg"] },
};

export const ROM_EXTS = Object.values(SYSTEMS).flatMap((s) => s.exts);

// The system a ROM filename belongs to, by extension. Null if unknown.
export function systemForFilename(name: string) {
  const lower = (name || "").toLowerCase();
  for (const [id, sys] of Object.entries(SYSTEMS)) {
    if (sys.exts.some((e) => lower.endsWith("." + e))) return id;
  }
  return null;
}

export const manifest = {
  label: "Retro",
  kind: "app",
  category: "legacy",
  icon: "px-gamepad",
  description:
    "Multi-system retro console emulator — NES, SNES, Game Boy/Color, Game Boy Advance, Genesis/Mega Drive, Master System, and Game Gear ROMs.",
  credits: [
    CREDITS.emulatorJs,
    CREDITS.coreFceumm,
    CREDITS.coreSnes9x,
    CREDITS.coreGambatte,
    CREDITS.coreMgba,
    CREDITS.coreGenesisPlusGx,
    CREDITS.retroHomebrewRoms,
  ],
  keywords: [
    "emulator",
    "console",
    "nes",
    "snes",
    "gameboy",
    "gba",
    "genesis",
    "megadrive",
    "sega",
    "rom",
    "libretro",
    "retroarch",
    "games",
  ],
  openExts: ROM_EXTS,
  secondaryOpens: [{ type: "file", ext: ROM_EXTS }],
  help: "apps/retro/help.md",
  module: () => import("./index.ts"),
};
