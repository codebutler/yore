import { CREDITS } from "../../sdk/system/apps/credits.ts";

// Character Map–style browser for every icon in img/icons/ (all
// four vendored sets + pc/ + dotto). Click a tile to copy the
// identifier (emoji char for dotto, filename for others).
export const manifest = {
  label: "Glyphs",
  kind: "app",
  category: "accessories",
  icon: "px-icons",
  description: "Browse and copy icon glyphs and emoji.",
  credits: [CREDITS.pixelarticons, CREDITS.hackerNoonIcons, CREDITS.dotto],
  keywords: ["icons", "glyphs", "character map", "symbols", "emoji", "pictograms"],
  help: "apps/glyphs/help.md",
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
  workerFrameMailbox: true,
};
