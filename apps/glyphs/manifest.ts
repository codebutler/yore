import { CREDITS } from "../../sdk/system/apps/credits.ts";

// Click a tile to copy its identifier (the character for Yoremoji, the filename otherwise).
export const manifest = {
  label: "Glyphs",
  kind: "app",
  category: "accessories",
  icon: "px-icons",
  description: "Browse and copy icon glyphs and emoji.",
  credits: [CREDITS.pixelarticons, CREDITS.hackerNoonIcons],
  keywords: ["icons", "glyphs", "character map", "symbols", "emoji", "pictograms"],
  help: "apps/glyphs/help.md",
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
  workerFrameMailbox: true,
};
